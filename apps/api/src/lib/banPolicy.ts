/** When false, API does not block by `users.banned_at` (column may still be updated via admin). */
export const USER_BAN_ENFORCEMENT_ENABLED = true;

export function isUserBanned(bannedAt: Date | null | undefined): boolean {
  return USER_BAN_ENFORCEMENT_ENABLED && bannedAt != null;
}
