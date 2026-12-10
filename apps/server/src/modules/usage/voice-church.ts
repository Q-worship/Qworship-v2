/**
 * Which church a hands-free Bible session is charged to.
 *
 * The socket used to take the person's stored "active" church, which is written only when
 * they CREATE a church. Somebody who signed up (so their own free church became "active") and
 * was later invited into a paying church was therefore metered against the free one: two
 * hours a month, in a church that has thirty. And the client never says which church it is
 * working in, so there was nothing to correct it.
 *
 * So when a person belongs to several churches, the session goes to the one that can carry
 * it - the church with the most hours left - rather than to whichever they created last.
 * It is only a choice between churches they already belong to, so it cannot charge or use
 * anybody else's.
 */

/** A church the person belongs to, as far as choosing between them goes. */
export interface VoiceCandidate {
  organizationId: string;
  /** Hours left this period, or null when the church has no readable account (not metered) */
  remainingHours: number | null;
  /** The person's stored active church */
  isActive: boolean;
}

/** More than this many churches are not all weighed; the active one is always first. */
export const MAX_CANDIDATES = 20;

/**
 * The id of the church to charge, from candidates in the person's own order.
 *
 *  1. The church with the most hours left, among those that can start (hours left > 0).
 *     A tie goes to the active church, then to the first listed.
 *  2. If none can start but one has no account to measure against, that one: an attribution
 *     gap never takes a service off the air - the same trade the socket already makes.
 *  3. Otherwise everything is spent: the active church (so the refusal names the church they
 *     expect), or the first.
 *
 * Returns null for no candidates.
 */
export function pickVoiceChurch(candidates: VoiceCandidate[]): string | null {
  if (candidates.length === 0) return null;

  const canStart = candidates.filter((c) => c.remainingHours !== null && c.remainingHours > 0);
  if (canStart.length > 0) {
    let best = canStart[0];
    for (const candidate of canStart.slice(1)) {
      const more = (candidate.remainingHours as number) > (best.remainingHours as number);
      const tieButActive =
        candidate.remainingHours === best.remainingHours && candidate.isActive && !best.isActive;
      if (more || tieButActive) best = candidate;
    }
    return best.organizationId;
  }

  const unmetered = candidates.filter((c) => c.remainingHours === null);
  if (unmetered.length > 0) return (unmetered.find((c) => c.isActive) ?? unmetered[0]).organizationId;

  return (candidates.find((c) => c.isActive) ?? candidates[0]).organizationId;
}

/** The pieces that touch the database, so the choice can be tested without one. */
export interface VoiceChurchDeps<T extends { organization: { _id: unknown } }> {
  /** The one-church resolution the socket always used (named church, active church, only church) */
  resolve: (userId: string, requestedOrgId: string | null) => Promise<T | null>;
  /** Every church the person belongs to */
  churches: (userId: string) => Promise<T[]>;
  /** The stored active church, if any */
  activeOrganizationId: (userId: string) => Promise<string | null>;
  /** Hours this church has left, or null when it has no account to measure */
  remainingHours: (organizationId: string) => Promise<number | null>;
}

/**
 * The church to charge, with the same shape the socket already works with.
 *
 *  - A church named by the caller is honoured exactly as before (membership checked).
 *  - One church, or none: exactly as before.
 *  - Several: the one picked above.
 */
export async function chooseChurchForVoice<T extends { organization: { _id: unknown } }>(
  userId: string,
  requestedOrgId: string | null,
  deps: VoiceChurchDeps<T>,
): Promise<T | null> {
  if (requestedOrgId) return deps.resolve(userId, requestedOrgId);

  const churches = await deps.churches(userId);
  if (churches.length <= 1) return deps.resolve(userId, null);

  const activeId = await deps.activeOrganizationId(userId);
  const ordered = [...churches].sort(
    (a, b) =>
      Number(String(b.organization._id) === activeId) - Number(String(a.organization._id) === activeId),
  );

  const candidates: VoiceCandidate[] = await Promise.all(
    ordered.slice(0, MAX_CANDIDATES).map(async (church) => {
      const organizationId = String(church.organization._id);
      let remainingHours: number | null = null;
      try {
        remainingHours = await deps.remainingHours(organizationId);
      } catch {
        // A church we cannot read is "not measured", never a reason to refuse
      }
      return { organizationId, remainingHours, isActive: organizationId === activeId };
    }),
  );

  const chosen = pickVoiceChurch(candidates);
  return ordered.find((church) => String(church.organization._id) === chosen) ?? null;
}

/** The real dependencies. Imported on use, so the choice above stays testable on its own. */
export async function defaultVoiceChurchDeps() {
  const { resolveOrganizationForUser, listUserOrganizations } = await import(
    "../organization/organization.service.js"
  );
  const { allowanceForOrganization } = await import("./allowance.service.js");
  const mongoose = (await import("mongoose")).default;

  return {
    resolve: (userId: string, requestedOrgId: string | null) =>
      resolveOrganizationForUser(userId, requestedOrgId),
    churches: (userId: string) => listUserOrganizations(userId),
    activeOrganizationId: async (userId: string) => {
      const user = await mongoose.model("User").findById(userId).select("activeOrganizationId").lean();
      const id = (user as any)?.activeOrganizationId;
      return id ? String(id) : null;
    },
    remainingHours: async (organizationId: string) => {
      const allowance = await allowanceForOrganization(organizationId);
      if (!allowance) return null;
      // From the unrounded seconds, the figure enforcement itself compares
      return Math.max(0, allowance.allowanceHours - allowance.usedSeconds / 3600);
    },
  } satisfies VoiceChurchDeps<Awaited<ReturnType<typeof listUserOrganizations>>[number]>;
}
