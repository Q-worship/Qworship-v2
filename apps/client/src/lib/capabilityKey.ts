/**
 * The React Query key the capability answer is cached under.
 *
 * Its own module so `apiResult.ts` can invalidate it without importing
 * `billingApi.ts`. The layering only runs one way — `apiResult` is the base
 * every `lib/*Api.ts` calls — and a base importing one of its own callers is
 * a cycle, so the key lives below both of them instead.
 */
export const CAPABILITIES_KEY = ["/api/billing/capabilities"] as const;
