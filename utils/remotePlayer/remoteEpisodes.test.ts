import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  episodeAfter,
  episodeBefore,
  remoteEpisodeList,
  remoteNextUp,
} from "./remoteEpisodes";
import type { SeriesEpisode } from "./seriesEpisodes";

const episodes = [{ id: "e1" }, { id: "e2" }, { id: "e3" }];

describe("the episode next to the one the TV plays", () => {
  test("after is the following one, none past the last", () => {
    expect(episodeAfter(episodes, "e1")).toEqual({ id: "e2" });
    expect(episodeAfter(episodes, "e3")).toBeNull();
  });

  test("before is the previous one, none ahead of the first", () => {
    expect(episodeBefore(episodes, "e3")).toEqual({ id: "e2" });
    expect(episodeBefore(episodes, "e1")).toBeNull();
  });

  test("an item the list does not hold has no neighbour", () => {
    expect(episodeAfter(episodes, "film")).toBeNull();
    expect(episodeBefore(episodes, null)).toBeNull();
  });
});

describe("the episode images the remote screen shows", () => {
  const api = makeApi();
  const episode = (item: BaseItemDto): SeriesEpisode => ({
    id: item.Id ?? "",
    name: item.Name ?? "",
    runTimeTicks: 0,
    item,
  });
  const withImage = episode({
    Id: "e1",
    Type: "Episode",
    ImageTags: { Primary: "p" },
  });
  const withoutImage = episode({ Id: "e2", Type: "Episode" });

  test("an episode's own primary image, tagged, at the size the local player asks", () => {
    const [first] = remoteEpisodeList(api, [withImage], "e1");
    expect(first.imageUrl).toBe(
      `${api.basePath}/Items/e1/Images/Primary?fillWidth=300&quality=90&tag=p`,
    );
    expect(remoteNextUp(api, withImage)?.imageUrl).toBe(first.imageUrl);
  });

  test("an episode without an image has no URL, never an untagged one", () => {
    expect(
      remoteEpisodeList(api, [withoutImage], "e2")[0].imageUrl,
    ).toBeUndefined();
    expect(remoteNextUp(api, withoutImage)?.imageUrl).toBeUndefined();
  });
});
