import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { measureAsyncFunction } from "reassure";

jest.mock("expo-file-system", () =>
  jest.requireActual("@/test-utils/fileSystemModule"),
);

import { fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  clearSubtitlePrefetchCache,
  prefetchExternalSubtitles,
} from "./externalSubtitles";

// The ExoPlayer path stages every external sidecar onto disk before the
// player is presented, preferred subtitle first, each rewriting its
// DeliveryUrl to the local file. A swap keeps the earlier player's
// downloads: the next prefetch is mostly cache hits beside the files it
// still has to fetch.

const SUBTITLES = 30;

const subtitle = (index: number, language: string): MediaStream => ({
  Type: "Subtitle",
  Index: index,
  Language: language,
  Codec: "subrip",
  DisplayTitle: `${language} SRT ${index}`,
  IsExternal: true,
  DeliveryMethod: "External",
  DeliveryUrl: `/Videos/movie-1/src-1/Subtitles/${index}/0/Stream.srt`,
});

const LANGUAGES = ["eng", "fra", "deu", "spa", "por", "ita"];

const source = (id: string): MediaSourceInfo => ({
  Id: id,
  MediaStreams: [
    ...Array.from({ length: SUBTITLES }, (_, index) =>
      subtitle(index + 1, LANGUAGES[index % LANGUAGES.length]),
    ),
    {
      Type: "Subtitle",
      Index: 200,
      Codec: "subrip",
      DisplayTitle: "Embedded",
      DeliveryMethod: "Embed",
    },
  ],
});

const item: BaseItemDto = { Id: "movie-1", Type: "Movie" };

const api = makeApi();

const ITERATIONS = 6;

test("external subtitle prefetch over cached and fresh files", async () => {
  await measureAsyncFunction(
    async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        // The same source prefetched again — after the first iteration every
        // destination already exists on the fake disk, a cache hit each.
        const warm = source("src-1");
        // A new version of the same item — its filenames differ, so every
        // pass downloads it fresh.
        const fresh = source(`fresh-${i}`);
        const outcome = await prefetchExternalSubtitles({
          mediaSource: warm,
          item,
          api,
          preferredIndex: 4,
        });
        await prefetchExternalSubtitles({
          mediaSource: fresh,
          item,
          api,
          preferredIndex: 4,
        });
        if (outcome.onDisk.length === 0) throw new Error("nothing prefetched");
      }
    },
    {
      beforeEach: () => {
        clearSubtitlePrefetchCache();
        fakeFiles.clear();
        globalThis.gc?.();
      },
    },
  );
});

afterEach(() => {
  clearSubtitlePrefetchCache();
  fakeFiles.clear();
});
