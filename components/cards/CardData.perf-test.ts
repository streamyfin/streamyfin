import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";
import { makeApi } from "@/test-utils/jellyfinApi";
import { buildItemCards } from "./CardData";

// Every list screen maps its items to CardData before it renders — image
// selection, subtitles, badges, progress. This measures a library page
// through each card kind.

const ITEMS = 320;

const item = (index: number): BaseItemDto => ({
  Id: `item-${index}`,
  Type: index % 5 === 0 ? "Series" : index % 3 === 0 ? "Episode" : "Movie",
  Name: `Item ${index}`,
  SeriesName: `Series ${index}`,
  ParentIndexNumber: 1,
  IndexNumber: index,
  ProductionYear: 2000 + (index % 25),
  ImageTags: { Primary: `tag-${index}`, Thumb: `thumb-${index}` },
  ParentThumbItemId: `parent-${index}`,
  ParentThumbImageTag: `ptag-${index}`,
  UserData: {
    Key: `key-${index}`,
    Played: index % 4 !== 0,
    PlayedPercentage: index % 7,
    UnplayedItemCount: index % 9,
  },
});

test("mapping a library page of items to cards", async () => {
  const api = makeApi();
  const items = Array.from({ length: ITEMS }, (_, index) => item(index));

  await measureFunction(
    () => {
      for (const kind of ["wide", "portrait", "rowWide"] as const) {
        buildItemCards(items, { api, kind });
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
