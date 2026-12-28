/**
 * Where the upgrade dialogs sit, which is above every surface that opens one.
 *
 * The shared dialog defaults to z-50 and the Live Console is a full-screen
 * layer at z-[100], so a locked control pressed there opened its explanation
 * BEHIND the console: nothing appeared, and Radix's modal behaviour blocked
 * the page until Escape. The project modals go up to z-[10001].
 *
 * Toasts sit above this (see ui/toast.tsx), because a checkout that fails
 * from the plan dialog reports it in one.
 */
export const UPGRADE_OVERLAY_LAYER = "z-[10010]";
export const UPGRADE_DIALOG_LAYER = "z-[10011]";
