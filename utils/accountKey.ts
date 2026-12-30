/** The account a record on the device belongs to, null when signed out. */
export const accountKeyFor = (
  user?: { Id?: string | null; ServerId?: string | null } | null,
): string | null => (user?.Id ? `${user.ServerId ?? ""}:${user.Id}` : null);
