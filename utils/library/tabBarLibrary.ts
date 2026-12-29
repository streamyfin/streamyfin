import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";

/**
 * A library with a tab of its own, as the setting keeps it. More than its id:
 * the tab is drawn before the server answers, and without a connection, when
 * the music that is downloaded still plays.
 */
export type TabBarLibrary = Pick<
  BaseItemDto,
  "Id" | "Name" | "Type" | "CollectionType" | "ServerId"
>;

export const toTabBarLibrary = ({
  Id,
  Name,
  Type,
  CollectionType,
  ServerId,
}: BaseItemDto): TabBarLibrary => ({
  Id,
  Name,
  Type,
  CollectionType,
  ServerId,
});

/**
 * The library an administrator picked, which the plugin sends by its id alone.
 * Views carry their id without dashes; one written by hand may have them.
 */
export const pluginTabBarLibrary = (value: unknown): TabBarLibrary | null => {
  if (typeof value !== "string") return null;
  const id = value.trim().replaceAll("-", "").toLowerCase();
  return id ? { Id: id } : null;
};

/**
 * The library the tab shows now, or null for no tab. The setting is the
 * device's, so it can name a library of another server, or one this user does
 * not see: the server's list decides once it is known. Until then the library
 * is taken as stored, on its own server only. One an administrator picked has
 * only its id, so its tab waits for that list.
 */
export const resolveTabBarLibrary = (
  stored: TabBarLibrary | null | undefined,
  views: readonly BaseItemDto[] | null | undefined,
  serverId: string | null | undefined,
): TabBarLibrary | null => {
  if (!stored?.Id) return null;
  if (views) {
    const view = views.find(({ Id }) => Id === stored.Id);
    return view ? toTabBarLibrary(view) : null;
  }
  return serverId && stored.ServerId === serverId ? stored : null;
};
