import mongoose from "mongoose";
import { Organization, IOrganization } from "./organization.model.js";
import {
  Membership,
  MembershipRole,
  MEMBERSHIP_WRITE_ROLES,
} from "./membership.model.js";

/**
 * Resolving "which church is this request about".
 *
 * Before memberships there was one answer: `Organization.findOne({ ownerId })`.
 * A user may now belong to several churches, so the question has to be asked
 * properly. Resolution order, most explicit first:
 *
 *   1. an organization id named by the request (header or body/query);
 *   2. the user's stored active church;
 *   3. their only membership, when they have exactly one.
 *
 * Every path is checked against a membership row, so naming an id is never a
 * way to reach a church you do not belong to.
 */

/** Header a client sends to act on a specific church. */
export const ACTIVE_ORG_HEADER = "x-organization-id";

export interface ResolvedOrganization {
  organization: IOrganization;
  role: MembershipRole;
}

function readRequestedOrgId(req: any): string | null {
  const candidate =
    req?.headers?.[ACTIVE_ORG_HEADER] ??
    req?.body?.organizationId ??
    req?.query?.organizationId;
  if (typeof candidate !== "string" || !mongoose.isValidObjectId(candidate)) return null;
  return candidate;
}

/** The membership a user holds at a church, or null if they hold none. */
export async function getMembership(
  userId: mongoose.Types.ObjectId | string,
  organizationId: mongoose.Types.ObjectId | string,
): Promise<MembershipRole | null> {
  const membership = await Membership.findOne({ userId, organizationId }).lean();
  return membership ? membership.role : null;
}

/** True when the role may change the church's own settings. */
export function canWrite(role: MembershipRole | null): boolean {
  return !!role && MEMBERSHIP_WRITE_ROLES.includes(role);
}

/**
 * Backfills the membership implied by a legacy `ownerId` church.
 *
 * This change ships before the backfill script has necessarily run everywhere,
 * and a user whose only church predates memberships would otherwise be locked
 * out of their own data. Resolving such a church repairs it in passing, so the
 * script is a convenience rather than a hard prerequisite.
 */
async function adoptLegacyOwnerChurch(
  userId: mongoose.Types.ObjectId | string,
): Promise<ResolvedOrganization | null> {
  const organization = await Organization.findOne({ ownerId: userId });
  if (!organization) return null;
  await Membership.updateOne(
    { userId, organizationId: organization._id },
    { $setOnInsert: { userId, organizationId: organization._id, role: "owner" } },
    { upsert: true },
  );
  console.log(
    `[Membership] Backfilled owner membership for user ${userId} at church ${organization._id}`,
  );
  return { organization, role: "owner" };
}

/**
 * The church this request acts on, with the caller's role at it.
 * Returns null when the caller belongs to no church, or named one they do not
 * belong to — the caller decides whether that is a 400 or a 404.
 */
export async function resolveActiveOrganization(
  req: any,
): Promise<ResolvedOrganization | null> {
  const userId = req?.user?._id ?? req?.user?.id;
  if (!userId) return null;
  return resolveOrganizationForUser(
    userId,
    readRequestedOrgId(req),
    req.user?.activeOrganizationId ?? null,
  );
}

/**
 * The same resolution without an Express request, for callers that hold only a
 * user id — the audio WebSocket, which authenticates from a query-string token
 * and never builds a request object.
 *
 * `activeOrganizationId` is optional: pass it when the caller already has the
 * user document loaded, otherwise it is read here.
 */
export async function resolveOrganizationForUser(
  userId: mongoose.Types.ObjectId | string,
  requestedId: string | null = null,
  activeOrganizationId?: mongoose.Types.ObjectId | string | null,
): Promise<ResolvedOrganization | null> {
  if (!userId) return null;

  // 1. Named explicitly by the caller.
  if (requestedId) {
    const role = await getMembership(userId, requestedId);
    if (!role) return null;
    const organization = await Organization.findById(requestedId);
    return organization ? { organization, role } : null;
  }

  // 2. The user's stored active church.
  let activeId = activeOrganizationId;
  if (activeId === undefined) {
    const user = await mongoose.model('User').findById(userId).select('activeOrganizationId').lean();
    activeId = (user as any)?.activeOrganizationId ?? null;
  }
  if (activeId) {
    const role = await getMembership(userId, activeId);
    if (role) {
      const organization = await Organization.findById(activeId);
      if (organization) return { organization, role };
    }
  }

  // 3. Their only membership.
  const memberships = await Membership.find({ userId }).limit(2).lean();
  if (memberships.length === 1) {
    const organization = await Organization.findById(memberships[0].organizationId);
    if (organization) return { organization, role: memberships[0].role };
  }
  if (memberships.length > 1) {
    // Several churches and nothing to choose between them. The client must say
    // which, rather than have one picked for it.
    return null;
  }

  // 4. Nothing yet — a church from before memberships existed.
  return adoptLegacyOwnerChurch(userId);
}

/** Every church a user belongs to, each with the role they hold there. */
export async function listUserOrganizations(
  userId: mongoose.Types.ObjectId | string,
): Promise<Array<{ organization: IOrganization; role: MembershipRole }>> {
  const memberships = await Membership.find({ userId }).lean();
  if (memberships.length === 0) {
    const adopted = await adoptLegacyOwnerChurch(userId);
    return adopted ? [{ organization: adopted.organization, role: adopted.role }] : [];
  }
  const organizations = await Organization.find({
    _id: { $in: memberships.map((m) => m.organizationId) },
  });
  const roleById = new Map(
    memberships.map((m) => [String(m.organizationId), m.role as MembershipRole]),
  );
  return organizations.map((organization) => ({
    organization,
    role: roleById.get(String(organization._id)) ?? "member",
  }));
}

/** The same normalisation the duplicate audit uses, so the two agree. */
export const normalizeChurchName = (name: unknown) =>
  String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** How long after creating a church the same submission is treated as a repeat. */
const DOUBLE_SUBMIT_WINDOW_MS = 2 * 60 * 1000;

/** The minute a creation falls in. Two submits inside one bucket collide. */
const CREATION_BUCKET_MS = 60_000;

/**
 * The key two copies of one submission share.
 *
 * Exported so the rule can be tested without a database — the same reason
 * `pickOwnersAccount` is. A bucket rather than a timestamp because the key
 * has to be IDENTICAL for two requests that arrive a millisecond apart and
 * DIFFERENT for the same church created deliberately next week.
 *
 * Which leaves one seam, worth naming rather than discovering later: two
 * submissions either side of a minute boundary get different keys and the
 * index lets both through. The two-minute lookback in `createChurchOnce`
 * covers that case, and between them the only way to make a duplicate is a
 * boundary straddle in the same millisecond as a lookback miss.
 */
export function churchCreationKey(
  ownerId: mongoose.Types.ObjectId | string,
  name: unknown,
  now: number = Date.now(),
): string {
  return `${String(ownerId)}:${normalizeChurchName(name)}:${Math.floor(now / CREATION_BUCKET_MS)}`;
}

/**
 * Create a church, or hand back the one this submission already created.
 *
 * Both creation paths used a plain `Organization.create`, and a form that can
 * be submitted twice created two churches. That is not hypothetical: 32
 * duplicate groups were cleaned out of production, 15 of them created less
 * than a second apart, one pair two MILLISECONDS apart. A double-click, a
 * flaky connection retried, an impatient second tap.
 *
 * TWO LAYERS, BECAUSE ONE OF THEM CANNOT CLOSE THE RACE.
 *
 * The lookback below is the forgiving one: a repeat within two minutes gets
 * the first church back, which also covers a client retrying after a
 * timeout. But two requests in flight together both read nothing and both
 * fall through it — that is exactly how the duplicates were made, and the
 * same shape as the duplicate-account race `ensureAccountFor` had to solve
 * with a conditional write.
 *
 * So the guarantee is the unique index on `creationKey`. Both requests
 * compute the same owner + name + minute, and the database refuses the
 * second insert; we catch the duplicate-key error and return the winner's
 * church. A caller cannot tell which of its two submissions won, which is
 * the point.
 *
 * A REPEAT IS NOT AN ERROR. It answers with the existing church and
 * `deduped: true`, so the caller carries on as if its own insert had
 * succeeded: the same church, the same response, one row. Returning a 409
 * would make every double-click somebody's support ticket.
 */
export async function createChurchOnce(
  details: Record<string, unknown>,
  ownerId: mongoose.Types.ObjectId | string,
): Promise<{ organization: IOrganization; deduped: boolean }> {
  const normalized = normalizeChurchName((details as any).name);
  const creationKey = churchCreationKey(ownerId, (details as any).name);

  // Layer one: the same church, named the same way, moments ago.
  if (normalized) {
    const recent = await Organization.findOne({
      ownerId,
      name: (details as any).name,
      createdAt: { $gte: new Date(Date.now() - DOUBLE_SUBMIT_WINDOW_MS) },
    })
      .sort({ createdAt: -1 })
      // Case-insensitive, so "Hilltop Church" and "hilltop church" typed a
      // moment apart are the one church they obviously are.
      .collation({ locale: "en", strength: 2 });
    if (recent) return { organization: recent, deduped: true };
  }

  // Layer two: let the database decide the winner.
  try {
    const organization = await Organization.create({ ...details, ownerId, creationKey });
    return { organization, deduped: false };
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const winner = await Organization.findOne({ creationKey });
    // A duplicate key with nothing to find is not something to paper over:
    // it would mean the index matched a row we cannot read.
    if (!winner) throw error;
    return { organization: winner, deduped: true };
  }
}

/** Grants a user a role at a church, creating or updating the membership row. */
export async function grantMembership(
  userId: mongoose.Types.ObjectId | string,
  organizationId: mongoose.Types.ObjectId | string,
  role: MembershipRole,
): Promise<void> {
  await Membership.updateOne(
    { userId, organizationId },
    { $set: { role } },
    { upsert: true },
  );
}
