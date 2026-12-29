import type { CollectionType } from "@jellyfin/sdk/lib/generated-client/models";
import { latestRowShape } from "./latestRowShape";

test.each<CollectionType>(["homevideos", "musicvideos"])(
  "draws %s as landscape stills",
  (type) => {
    expect(latestRowShape(type)).toEqual({ orientation: "horizontal" });
  },
);

test.each<CollectionType>(["music", "books", "playlists"])(
  "loads %s with square placeholders",
  (type) => {
    expect(latestRowShape(type)).toEqual({ skeletonAspectRatio: 1 });
  },
);

test.each(["movies", "tvshows", "boxsets", undefined, null] as const)(
  "leaves %s on posters",
  (type) => {
    expect(latestRowShape(type)).toEqual({});
  },
);
