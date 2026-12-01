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
  ImageBlurHashes: { Primary: { [`tag-${index}`]: `blur-${index}` } },
});

test("resolving the artwork URL of a screenful of cards", async () => {
  const api = makeApi();
  const items = Array.from({ length: ITEMS }, (_, index) => item(index));

  await measureFunction(
    () => {
      for (const item of items) {
        getItemImage({ item, api, variant: "Primary", width: 400 });
      }
      for (const item of items) {
        getItemImage({ item, api, variant: "Backdrop", width: 800 });
      }
    },
    // measureRenders collects garbage after each run and measureFunction does
    // not, so a run would start on whatever heap the earlier spec files left.
    { beforeEach: () => globalThis.gc?.() },
  );
});
