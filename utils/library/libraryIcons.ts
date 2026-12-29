import type { Ionicons } from "@expo/vector-icons";
import type {
  BaseItemDto,
  CollectionType,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { ComponentProps } from "react";
import type { SFSymbol } from "sf-symbols-typescript";

type Library = Pick<BaseItemDto, "CollectionType">;
type IconName = ComponentProps<typeof Ionicons>["name"];

const ICONS: Record<CollectionType, IconName> = {
  movies: "film",
  tvshows: "tv",
  music: "musical-notes",
  books: "book",
  homevideos: "videocam",
  boxsets: "albums",
  playlists: "list",
  folders: "folder",
  livetv: "tv",
  musicvideos: "musical-notes",
  photos: "images",
  trailers: "videocam",
  unknown: "help-circle",
};

/** The same, as the symbols iOS draws its tabs with. */
const SYMBOLS: Record<CollectionType, SFSymbol> = {
  movies: "film.fill",
  tvshows: "tv.fill",
  music: "music.note",
  books: "book.fill",
  homevideos: "video.fill",
  boxsets: "square.stack.fill",
  playlists: "music.note.list",
  folders: "folder.fill",
  livetv: "tv.fill",
  musicvideos: "music.note.tv.fill",
  photos: "photo.fill",
  trailers: "video.fill",
  unknown: "folder.fill",
};

/** A library's icon by its type; a mixed library has none and is a folder. */
export const libraryIcon = (library?: Library | null): IconName =>
  ICONS[library?.CollectionType ?? "folders"] ?? "folder";

export const librarySymbol = (library?: Library | null): SFSymbol =>
  SYMBOLS[library?.CollectionType ?? "folders"] ?? "folder.fill";
