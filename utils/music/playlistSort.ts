import type { Ionicons } from "@expo/vector-icons";
import type { ItemSortBy } from "@jellyfin/sdk/lib/generated-client/models";
import type { ComponentProps } from "react";

export type PlaylistSortOrder = "Ascending" | "Descending";

/**
 * The sorts jellyfin-web offers for playlists, and recently played. Without
 * its release date, which a playlist of the user's own does not have.
 */
export type PlaylistSortOption = Extract<
  ItemSortBy,
  | "DatePlayed"
  | "SortName"
  | "DateCreated"
  | "DateLastContentAdded"
  | "Runtime"
  | "Random"
>;

export interface PlaylistSort {
  by: PlaylistSortOption;
  order: PlaylistSortOrder;
}

interface PlaylistSortChoice {
  key: PlaylistSortOption;
  /** Translation key. */
  label: string;
  icon: ComponentProps<typeof Ionicons>["name"];
  /** The direction it starts in when picked. */
  order: PlaylistSortOrder;
}

/** In the order the sheet lists them. */
export const PLAYLIST_SORTS: readonly PlaylistSortChoice[] = [
  {
    key: "DatePlayed",
    label: "music.recently_played",
    icon: "time-outline",
    order: "Descending",
  },
  {
    key: "SortName",
    label: "music.sort.alphabetical",
    icon: "text-outline",
    order: "Ascending",
  },
  {
    key: "DateCreated",
    label: "music.sort.date_created",
    icon: "calendar-outline",
    order: "Descending",
  },
  {
    key: "DateLastContentAdded",
    label: "music.sort.recently_updated",
    icon: "create-outline",
    order: "Descending",
  },
  {
    key: "Runtime",
    label: "music.sort.length",
    icon: "hourglass-outline",
    order: "Descending",
  },
  {
    key: "Random",
    label: "music.sort.random",
    icon: "shuffle-outline",
    order: "Ascending",
  },
];

export const DEFAULT_PLAYLIST_SORT: PlaylistSort = {
  by: "DatePlayed",
  order: "Descending",
};

export const playlistSortChoice = (by: PlaylistSortOption) =>
  PLAYLIST_SORTS.find(({ key }) => key === by) ?? PLAYLIST_SORTS[0];

/** A random order has no direction to show or turn around. */
export const hasDirection = (by: PlaylistSortOption) => by !== "Random";

/**
 * What the server is asked for. Playlists that tie, like all those never
 * played, follow by name from A, whichever way the sort itself runs.
 */
export const playlistSortParams = ({
  by,
  order,
}: PlaylistSort): { sortBy: ItemSortBy[]; sortOrder: PlaylistSortOrder[] } =>
  by === "SortName" || by === "Random"
    ? { sortBy: [by], sortOrder: [order] }
    : { sortBy: [by, "SortName"], sortOrder: [order, "Ascending"] };
