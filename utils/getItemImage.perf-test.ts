import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";

// Header resolution reaches the secure-store native module.
jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);

import { makeApi } from "@/test-utils/jellyfinApi";
import { getItemImage } from "./getItemImage";

// Every image in the app asks for its URL through getItemImage, which also
// resolves the proxy headers for it. A scrolling screen calls it for every
// card it draws; this measures a screenful of them.

// One call takes a handful of microseconds; a few hundred make a run.
const ITEMS = 600;

const item = (index: number): BaseItemDto => ({
  Id: `item-${index}`,
  Type: index % 3 === 0 ? "Movie" : "Episode",
  ImageTags: { Primary: `tag-${index}` },
  BackdropImageTags: [`backdrop-${index}`],
  ImageBlurHashes: {
    Primary: { [`tag-${index}`]: `blur-${index}` },
    Backdrop: { [`backdrop-${index}`]: `backdrop-blur-${index}` },
  },
});

test("resolving the artwork URL of a screenful of cards", async () => {
  const api = makeApi();
  const items = Array.from({ length: ITEMS }, (_, index) => item(index));
  const sample = item(0);

  // Backdrop falls back to Primary when the fixture lacks a backdrop tag.
  expect(
    getItemImage({ item: sample, api, kind: "primary", width: 400 }),
  ).toMatchObject({ uri: expect.any(String), blurhash: "blur-0" });
  expect(
    getItemImage({ item: sample, api, kind: "backdrop", width: 800 }),
  ).toMatchObject({ uri: expect.any(String), blurhash: "backdrop-blur-0" });

  await measureFunction(
    () => {
      for (const item of items) {
        getItemImage({ item, api, kind: "primary", width: 400 });
      }
      for (const item of items) {
        getItemImage({ item, api, kind: "backdrop", width: 800 });
      }
    },
    // measureRenders collects garbage after each run and measureFunction does
    // not, so a run would start on whatever heap the earlier spec files left.
    { beforeEach: () => globalThis.gc?.() },
  );
});
