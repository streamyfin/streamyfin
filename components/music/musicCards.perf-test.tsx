import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getDefaultStore } from "jotai";
import { MusicAlbumCard } from "@/components/music/MusicAlbumCard";
import { MusicArtistCard } from "@/components/music/MusicArtistCard";
import { MusicPlaylistCard } from "@/components/music/MusicPlaylistCard";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { measureParentRerenders } from "@/test-utils/rerender";

// No track is downloaded in a run: the playlist's badge reads empty.
jest.mock(
  "@/providers/AudioStorage",
  () => jest.requireActual("@/test-utils/music").audioStorageModule,
);
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const album: BaseItemDto = {
  Id: "album-1",
  Name: "The Album",
  Type: "MusicAlbum",
  ProductionYear: 2020,
  ImageTags: { Primary: "tag-album-1" },
};

const artist: BaseItemDto = {
  Id: "artist-1",
  Name: "The Artist",
  Type: "MusicArtist",
  ImageTags: { Primary: "tag-artist-1" },
};

const playlist: BaseItemDto = {
  Id: "playlist-1",
  Name: "The Playlist",
  Type: "Playlist",
  ChildCount: 12,
  ImageTags: { Primary: "tag-playlist-1" },
};

beforeEach(() => {
  // The playlist's tracks, for its download badge: none here.
  api.mock.onGet(/\/Items/).reply(200, { Items: [] });
});

describe("Music cards", () => {
  test("a MusicAlbumCard re-renders when its parent updates", async () => {
    await measureParentRerenders(() => <MusicAlbumCard album={album} />);
  });

  test("a MusicArtistCard re-renders when its parent updates", async () => {
    await measureParentRerenders(() => <MusicArtistCard artist={artist} />);
  });

  test("a MusicPlaylistCard re-renders when its parent updates", async () => {
    const { Wrapper } = createPerfWrapper();
    await measureParentRerenders(
      () => <MusicPlaylistCard playlist={playlist} />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
      },
    );
  });
});
