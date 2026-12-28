import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { Platform } from "react-native";

// Where an item opens. Apart from TouchableItemRouter, which has the rest of
// the app behind it, so that the tab layout can ask too.

export const isAudiobookLibrary = (item: BaseItemDto) =>
  !Platform.isTV && "CollectionType" in item && item.CollectionType === "books";

export const itemRouter = (item: BaseItemDto, from: string) => {
  if ("CollectionType" in item && item.CollectionType === "livetv") {
    return `/(auth)/(tabs)/${from}/livetv`;
  }

  if ("CollectionType" in item && item.CollectionType === "music") {
    return `/(auth)/(tabs)/(libraries)/music/${item.Id}`;
  }

  // Audiobooks have no TV player: TV keeps the generic library.
  if (isAudiobookLibrary(item)) {
    return `/(auth)/(tabs)/(libraries)/audiobooks/${item.Id}`;
  }

  if (item.Type === "Series") {
    return `/(auth)/(tabs)/${from}/series/${item.Id}`;
  }

  if (item.Type === "Person") {
    return `/(auth)/(tabs)/${from}/persons/${item.Id}`;
  }

  if (item.Type === "Studio") {
    return `/(auth)/(tabs)/${from}/studios/${item.Id}`;
  }

  if (item.Type === "BoxSet") {
    return `/(auth)/(tabs)/${from}/collections/${item.Id}`;
  }

  if (item.Type === "UserView") {
    return `/(auth)/(tabs)/${from}/collections/${item.Id}`;
  }

  if (item.Type === "CollectionFolder") {
    return `/(auth)/(tabs)/(libraries)/${item.Id}`;
  }

  if (item.Type === "Playlist") {
    return `/(auth)/(tabs)/(libraries)/${item.Id}`;
  }

  return `/(auth)/(tabs)/${from}/items/page?id=${item.Id}`;
};

export const getItemNavigation = (item: BaseItemDto, _from: string) => {
  if ("CollectionType" in item && item.CollectionType === "livetv") {
    return {
      pathname: "/livetv" as const,
    };
  }

  if ("CollectionType" in item && item.CollectionType === "music") {
    return {
      pathname: "/music/[libraryId]" as const,
      params: { libraryId: item.Id! },
    };
  }

  if (isAudiobookLibrary(item)) {
    return {
      pathname: "/audiobooks/[libraryId]" as const,
      params: { libraryId: item.Id! },
    };
  }

  // One file of a book, which may have more: the book page finds them.
  if (item.Type === "AudioBook" && !Platform.isTV) {
    return {
      pathname: "/audiobooks/book/[bookId]" as const,
      params: { bookId: item.Id! },
    };
  }

  if (item.Type === "Series") {
    return {
      pathname: "/series/[id]" as const,
      params: { id: item.Id! },
    };
  }

  if (item.Type === "Season" && item.SeriesId) {
    return {
      pathname: "/series/[id]" as const,
      params: {
        id: item.SeriesId,
        ...(item.IndexNumber != null && {
          seasonIndex: item.IndexNumber.toString(),
        }),
      },
    };
  }

  if (item.Type === "Person") {
    return {
      pathname: "/persons/[personId]" as const,
      params: { personId: item.Id! },
    };
  }

  if (item.Type === "Studio") {
    return {
      pathname: "/studios/[studioId]" as const,
      params: { studioId: item.Id! },
    };
  }

  if (item.Type === "BoxSet" || item.Type === "UserView") {
    return {
      pathname: "/collections/[collectionId]" as const,
      params: { collectionId: item.Id! },
    };
  }

  if (item.Type === "CollectionFolder") {
    return {
      pathname: "/[libraryId]" as const,
      params: { libraryId: item.Id! },
    };
  }

  // Music types - use shared routes for proper back navigation
  if (item.Type === "MusicArtist") {
    return {
      pathname: "/music/artist/[artistId]" as const,
      params: { artistId: item.Id! },
    };
  }

  if (item.Type === "MusicAlbum") {
    return {
      pathname: "/music/album/[albumId]" as const,
      params: { albumId: item.Id! },
    };
  }

  if (item.Type === "Audio") {
    // Navigate to the album if available, otherwise to the item page
    if (item.AlbumId) {
      return {
        pathname: "/music/album/[albumId]" as const,
        params: { albumId: item.AlbumId },
      };
    }
    return {
      pathname: "/items/page" as const,
      params: { id: item.Id! },
    };
  }

  if (item.Type === "Playlist") {
    // The music playlist screen queues audio streams, so a playlist of movies
    // or episodes played as sound alone. The library page lists the entries
    // and plays them in the video player, as TV does for every playlist.
    if (Platform.isTV) {
      return {
        pathname: "/[libraryId]" as const,
        params: { libraryId: item.Id! },
      };
    }
    if (item.MediaType === "Video") {
      return {
        pathname: "/playlist/[libraryId]" as const,
        params: { libraryId: item.Id! },
      };
    }
    return {
      pathname: "/music/playlist/[playlistId]" as const,
      params: { playlistId: item.Id! },
    };
  }

  // Default case - items page
  return {
    pathname: "/items/page" as const,
    params: { id: item.Id! },
  };
};
