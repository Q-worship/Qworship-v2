import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { connectDB } from '../core/db.js';
import { Organization } from '../modules/organization/organization.model.js';
import { Membership } from '../modules/organization/membership.model.js';
import { User } from '../modules/auth/auth.model.js';
import { Song } from '../modules/songs/song.model.js';
import { Presentation } from '../modules/presentations/presentation.model.js';
import { Media } from '../modules/media/media.model.js';
import { ServiceSection } from '../modules/service-sections/service-section.model.js';
import { TranscriptionSession } from '../modules/usage/usage.model.js';

dotenv.config();

/**
 * Remove churches that are one church entered twice — and only the empty ones.
 *
 * `audit:duplicate-churches` found 32 groups of same owner + same name among
 * 1,763 churches, most created within a second of each other: a double-submit
 * during creation, not two congregations. Crucially, NO group holds content in
 * more than one copy, so there is nothing to merge and no judgement call about
 * whose songs win.
 *
 * THE RULES, AND WHY EACH ONE IS THERE
 *
 * 1. A copy is deleted only if it is empty RIGHT NOW. Emptiness is recomputed
 *    here rather than read from the audit — the audit is a report, and acting
 *    on a report is acting on the past. Anything with a song, presentation,
 *    media row, service section or transcription session is kept, whatever
 *    its name.
 * 2. A group never loses its last church. Where one copy has content that one
 *    is kept; where all are empty the OLDEST is kept, since that is the one
 *    an owner's own links and `activeOrganizationId` are most likely to point
 *    at.
 * 3. Memberships to a removed church are removed with it. An orphan
 *    membership pointing at a church that no longer loads is worse than the
 *    duplicate was: it makes a caller look like a member of several churches,
 *    which is the ambiguous case the capability resolver has to fail open on.
 * 4. `activeOrganizationId` pointing at a removed church is cleared, so the
 *    owner's next request resolves their real one instead of nothing.
 * 5. EVERYTHING IS WRITTEN TO A BACKUP FILE FIRST. Organization has no
 *    soft-delete field, so the only way back is the row itself. The file is
 *    JSON, one object per removed church with its memberships beside it, and
 *    the run stops rather than deleting if it cannot be written.
 *
 * A branch is never touched: nothing with a `parentOrganizationId` is
 * considered, because a branch sits in somebody's network and removing it
 * there is a billing action, not a tidy-up.
 *
 * Dry run (the default):  pnpm --filter @qworship/server cleanup:duplicate-churches
 * Apply:                  pnpm --filter @qworship/server cleanup:duplicate-churches --apply
 */
const norm = (name: unknown) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

async function contentOf(organizationId: any) {
  const [songs, presentations, media, sections, sessions] = await Promise.all([
    Song.countDocuments({ organizationId }),
    Presentation.countDocuments({ organizationId }),
    Media.countDocuments({ organizationId }),
    ServiceSection.countDocuments({ organizationId }),
    TranscriptionSession.countDocuments({ organizationId }),
  ]);
  return { songs, presentations, media, sections, sessions, total: songs + presentations + media + sections + sessions };
}

async function run() {
  await connectDB();
  const apply = process.argv.includes('--apply');

  const churches: any[] = await Organization.find({})
    .select('_id name ownerId accountId parentOrganizationId createdAt')
    .sort({ createdAt: 1 })
    .lean();

  const groups = new Map<string, any[]>();
  for (const church of churches) {
    if (!church.ownerId || !norm(church.name)) continue;
    if (church.parentOrganizationId) continue; // a branch is somebody's network
    const key = `${String(church.ownerId)}::${norm(church.name)}`;
    groups.set(key, [...(groups.get(key) ?? []), church]);
  }

  const doomed: { church: any; memberships: any[] }[] = [];
  let kept = 0;

  for (const group of [...groups.values()].filter((g) => g.length > 1)) {
    const withContent: any[] = [];
    const empty: any[] = [];
    for (const church of group) {
      const content = await contentOf(church._id);
      (content.total > 0 ? withContent : empty).push({ ...church, content });
    }

    // Rule 2: the group keeps one. Content wins; otherwise the oldest.
    const keep = withContent.length ? withContent[0] : empty.shift();
    kept += 1;

    if (withContent.length > 1) {
      // Not possible in today's data, and not this script's decision if it
      // ever is: two copies holding content is a merge.
      console.log(`SKIPPED "${keep.name}" (owner ${keep.ownerId}) — ${withContent.length} copies hold content. Merge by hand.`);
      continue;
    }

    for (const church of empty) {
      const memberships = await Membership.find({ organizationId: church._id }).lean();
      doomed.push({ church, memberships });
    }
  }

  console.log(`\n${churches.length} churches, ${[...groups.values()].filter((g) => g.length > 1).length} duplicate group(s).`);
  console.log(`${kept} church(es) kept, ${doomed.length} empty duplicate(s) to remove.\n`);

  for (const { church, memberships } of doomed) {
    console.log(`  - "${church.name}" ${church._id}`);
    console.log(`      created ${new Date(church.createdAt).toISOString()}  owner ${church.ownerId}  account ${church.accountId ?? '—'}`);
    console.log(`      memberships to remove with it: ${memberships.length}`);
  }

  if (doomed.length === 0) { console.log('\nNothing to do.\n'); process.exit(0); }

  if (!apply) {
    console.log('\nDry run — nothing was written. Re-run with --apply.\n');
    process.exit(0);
  }

  // Rule 5: the backup is the only way back, so it is written and verified
  // BEFORE a single document is removed.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.resolve(process.cwd(), `duplicate-churches-removed-${stamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(doomed, null, 2));
  const written = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  if (!Array.isArray(written) || written.length !== doomed.length) {
    console.error('Backup did not read back correctly. Nothing deleted.');
    process.exit(1);
  }
  console.log(`\nBacked up ${written.length} church(es) to ${backupPath}`);

  let removed = 0;
  for (const { church } of doomed) {
    try {
      // Re-check emptiness at the last moment: this run has been talking to a
      // live database and somebody may have used that church while it did.
      const content = await contentOf(church._id);
      if (content.total > 0) {
        console.log(`  SKIP "${church.name}" ${church._id} — it has content now (${JSON.stringify(content)})`);
        continue;
      }
      await Membership.deleteMany({ organizationId: church._id });
      await User.updateMany({ activeOrganizationId: church._id }, { $unset: { activeOrganizationId: 1 } });
      await Organization.deleteOne({ _id: church._id });
      removed += 1;
      console.log(`  removed "${church.name}" ${church._id}`);
    } catch (error: any) {
      console.log(`  FAILED "${church.name}" ${church._id}: ${error?.message ?? error}`);
    }
  }

  console.log(`\nRemoved ${removed} of ${doomed.length}. Backup: ${backupPath}\n`);
  process.exit(0);
}
run().catch((e) => { console.error(e); process.exit(1); });
