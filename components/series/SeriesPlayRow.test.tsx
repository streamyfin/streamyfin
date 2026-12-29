import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render } from "@testing-library/react-native";
import { SeriesPlayRow } from "./SeriesPlayRow";

type Drawn = Record<string, { [prop: string]: unknown } | undefined>;
let mockDrawn: Drawn = {};
const mockStub = (name: string) => (props: object) => {
  mockDrawn[name] = { ...props };
  return null;
};
jest.mock("@/components/DownloadItem", () => ({
  DownloadPageItems: (props: object) => mockStub("download")(props),
}));
jest.mock("@/components/PlayButton", () => ({
  PlayButton: (props: object) => mockStub("play")(props),
}));
jest.mock("@/components/MediaSourceButton", () => ({
  MediaSourceButton: (props: object) => mockStub("options")(props),
}));
jest.mock("@/components/ItemTechnicalDetails", () => ({
  ItemTechnicalDetailsSheet: () => null,
}));
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: {} }),
}));
jest.mock("@/hooks/useDefaultPlaySettings", () => ({
  __esModule: true,
  default: () => ({}),
}));

const episode = (index: number, UserData?: object): BaseItemDto => ({
  Id: `e${index}`,
  Type: "Episode",
  SeasonId: "season-1",
  ParentIndexNumber: 1,
  IndexNumber: index,
  MediaSources: [{ Id: `source-${index}` }],
  UserData: UserData as BaseItemDto["UserData"],
});
const WATCHED = { Played: true };

const show = (episodes: BaseItemDto[], isOffline = false) => {
  mockDrawn = {};
  return render(
    <SeriesPlayRow
      episodes={episodes}
      isOffline={isOffline}
      colors={{ primary: "#ffffff", text: "#000000" }}
    />,
  );
};

describe("SeriesPlayRow", () => {
  test("Play, its options and the download are about the episode up next", async () => {
    const next = episode(2);
    await show([episode(1, WATCHED), next, episode(3)]);
    expect(mockDrawn.play?.item).toBe(next);
    expect(mockDrawn.play?.label).toBe("item_card.play_episode");
    expect(mockDrawn.options?.item).toBe(next);
    expect(mockDrawn.download?.choices).toEqual([
      expect.objectContaining({ kind: "episode", items: [next] }),
      expect.objectContaining({ kind: "season" }),
    ]);
  });

  test("an episode begun is resumed", async () => {
    await show([episode(1, { PlaybackPositionTicks: 10 }), episode(2)]);
    expect(mockDrawn.play?.label).toBe("item_card.resume_episode");
  });

  test("offline, only Play is left", async () => {
    await show([episode(1)], true);
    expect(mockDrawn.play).toBeDefined();
    expect(mockDrawn.download).toBeUndefined();
    expect(mockDrawn.options).toBeUndefined();
  });

  test("a series without episodes draws nothing", async () => {
    await show([]);
    expect(mockDrawn).toEqual({});
  });
});
