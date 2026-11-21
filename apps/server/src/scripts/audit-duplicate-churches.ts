import dotenv from 'dotenv';
import { connectDB } from '../core/db.js';
import { Organization } from '../modules/organization/organization.model.js';
import { Membership } from '../modules/organization/membership.model.js';
import { Song } from '../modules/songs/song.model.js';
import { Presentation } from '../modules/presentations/presentation.model.js';
import { Media } from '../modules/media/media.model.js';
import { ServiceSection } from '../modules/service-sections/service-section.model.js';
import { TranscriptionSession } from '../modules/usage/usage.model.js';

dotenv.config();

/**
 * READ ONLY. Churches that look like one church entered twice.
 *
 * Writes nothing. `backfill:church-accounts` surfaced one owner holding two
 * churches of the same name created moments apart, which is the shape of a
 * double-submit rather than two congregations. Before anything is deleted,
 * two questions have to be answered with data: how many are there, and does
 * either copy hold anything somebody would miss.
 *
 * A GROUP IS SAME OWNER PLUS SAME NAME, compared case- and
 * whitespace-insensitively. Deliberately narrow: two churches of the same
 * name under DIFFERENT owners are two churches — "Grace Chapel" is not a
 * unique string in the world — and the same owner with "St Mary's" and "St
 * Mary's Annexe" has two real sites. Only an exact repeat under one owner is
 * suspicious on its own.
 *
 * The gap between creations is printed because it is the evidence. Seconds
 * apart is a double-submit; months apart is somebody opening a second
 * campus and naming it after the first.
 *
 * Run with: pnpm --filter @qworship/server audit:duplicate-churches
 */
const norm = (name: unknown) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

async function contentOf(organizationId: any) {
  const [songs, presentations, media, sections, sessions, members] = await Promise.all([
    Song.countDocuments({ organizationId }),
    Presentation.countDocuments({ organizationId }),
    Media.countDocuments({ organizationId }),
    ServiceSection.countDocuments({ organizationId }),
    TranscriptionSession.countDocuments({ organizationId }),
    Membership.countDocuments({ organizationId }),
  ]);
  return { songs, presentations, media, sections, sessions, members };
}

async function run() {
  await connectDB();

  const churches: any[] = await Organization.find({})
    .select('_id name ownerId accountId parentOrganizationId createdAt')
    .sort({ createdAt: 1 })
    .lean();

  const groups = new Map<string, any[]>();
  for (const church of churches) {
    if (!church.ownerId) continue; // no owner is its own problem, not this one
    const key = `${String(church.ownerId)}::${norm(church.name)}`;
    if (!norm(church.name)) continue;
    groups.set(key, [...(groups.get(key) ?? []), church]);
  }

  const duplicates = [...groups.values()].filter((g) => g.length > 1);
  console.log(`\n${churches.length} churches. ${duplicates.length} group(s) of same owner + same name.\n`);
  if (duplicates.length === 0) process.exit(0);

  let emptyCopies = 0;
  let contentfulGroups = 0;

  for (const group of duplicates.sort((a, b) => b.length - a.length)) {
    const first = group[0];
    const gapMs = new Date(group[group.length - 1].createdAt).getTime() - new Date(first.createdAt).getTime();
    const gap =
      gapMs < 1000 ? `${gapMs}ms` :
      gapMs < 60_000 ? `${(gapMs / 1000).toFixed(1)}s` :
      gapMs < 86_400_000 ? `${(gapMs / 3_600_000).toFixed(1)}h` :
      `${(gapMs / 86_400_000).toFixed(0)} days`;

    console.log(`──────────────────────────────────────────────────────────`);
    console.log(`"${first.name}"  ×${group.length}   owner ${first.ownerId}`);
    console.log(`  first to last: ${gap}`);

    let groupHasContent = false;
    for (const church of group) {
      const c = await contentOf(church._id);
      const total = c.songs + c.presentations + c.media + c.sections + c.sessions;
      if (total > 0) groupHasContent = true; else emptyCopies += 1;
      console.log(
        `  ${church._id}  ${new Date(church.createdAt).toISOString()}` +
          `  account=${church.accountId ?? '—'}${church.parentOrganizationId ? '  BRANCH' : ''}`,
      );
      console.log(
        `      songs=${c.songs} presentations=${c.presentations} media=${c.media}` +
          ` sections=${c.sections} sessions=${c.sessions} members=${c.members}` +
          `${total === 0 ? '   ← EMPTY' : ''}`,
      );
    }
    if (groupHasContent) contentfulGroups += 1;
  }

  console.log(`\n──────────────────────────────────────────────────────────`);
  console.log(`${duplicates.length} group(s); ${emptyCopies} copy/copies hold nothing at all.`);
  console.log(`${contentfulGroups} group(s) have content in at least one copy.`);
  console.log('\nNothing was written. An EMPTY copy is safe to remove; a group with');
  console.log('content in more than one copy is a merge, which is a conversation.\n');
  process.exit(0);
}
run().catch((e) => { console.error(e); process.exit(1); });
