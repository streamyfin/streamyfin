/**
 * The tab groups that carry a copy of the Seerr routes, in the order the
 * shared route array lists them. `(tv-settings)` is not one: the TV's
 * settings tab never mounts the Seerr pages, so a push against it would miss.
 */
export const SEERR_TAB_GROUPS = [
  "(home)",
  "(libraries)",
  "(search)",
  "(more)",
  "(pinned)",
  "(tv-favorites)",
  "(tv-watchlists)",
] as const;

export type SeerrTabGroup = (typeof SEERR_TAB_GROUPS)[number];

/**
 * The tab group the current route sits in, read from expo-router's segments
 * (`["(auth)", "(tabs)", "(more)", ...]`). Undefined outside the groups
 * that mount the Seerr routes: pushing there would hit a route that does not
 * exist, so the caller renders nothing rather than a dead link.
 */
export const seerrTabGroup = (
  segments: readonly string[],
): SeerrTabGroup | undefined => {
  const segment = segments[2];
  return SEERR_TAB_GROUPS.find((group) => group === segment);
};

/**
 * The tab group for a push target, falling back to `(home)` where every
 * build mounts the Seerr routes. For a page the person is already on, so an
 * unknown group must not swallow the action — only the route choice.
 */
export const seerrTabGroupOrHome = (
  segments: readonly string[],
): SeerrTabGroup => seerrTabGroup(segments) ?? "(home)";
