import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import type { SelectedOptions } from "@/components/ItemContent";
import { SeriesPlayRow } from "./SeriesPlayRow";

type SetOptions = React.Dispatch<
  React.SetStateAction<SelectedOptions | undefined>
>;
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
let mockRecord: object | undefined;
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItemById: () => mockRecord && { userData: mockRecord },
  }),
}));
jest.mock("@/hooks/useDefaultPlaySettings", () => ({
  __esModule: true,
  default: (item?: BaseItemDto) => ({
    defaultMediaSource: item?.MediaSources?.[0],
    defaultAudioIndex: 1,
    defaultSubtitleIndex: 2,
  }),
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

  // The server's defaults can name tracks the file on the device lacks.
  test("offline, Play takes the tracks the episode was downloaded with", async () => {
    mockRecord = {
      audioStreamIndex: 5,
      subtitleStreamIndex: -1,
      isTranscoded: true,
    };
    await show([episode(1)], true);
    expect(mockDrawn.play?.selectedOptions).toMatchObject({
      audioIndex: 5,
      subtitleIndex: -1,
    });
    await show([episode(1)]);
    expect(mockDrawn.play?.selectedOptions).toMatchObject({
      audioIndex: 1,
      subtitleIndex: 2,
    });
    mockRecord = undefined;
  });

  test("a series without episodes draws nothing", async () => {
    await show([]);
    expect(mockDrawn).toEqual({});
  });

  describe("a version picked", () => {
    const versions = (index: number, UserData?: object): BaseItemDto => ({
      ...episode(index, UserData),
      MediaSources: [{ Id: `a-${index}` }, { Id: `b-${index}` }],
    });
    const row = (episodes: BaseItemDto[]) => (
      <SeriesPlayRow
        episodes={episodes}
        isOffline={false}
        colors={{ primary: "#ffffff", text: "#000000" }}
      />
    );
    const pick = (index: number) =>
      act(async () =>
        (
          mockDrawn.options as { setSelectedOptions: SetOptions }
        ).setSelectedOptions(
          (prev) => prev && { ...prev, mediaSource: { Id: `b-${index}` } },
        ),
      );
    const played = () =>
      (mockDrawn.play as { selectedOptions: SelectedOptions }).selectedOptions
        .mediaSource?.Id;

    test("stays when the same episode comes again after a playback", async () => {
      const { rerender } = await render(row([versions(1)]));
      expect(played()).toBe("a-1");
      await pick(1);
      await rerender(row([versions(1, { PlaybackPositionTicks: 10 })]));
      expect(played()).toBe("b-1");
    });

    test("goes when the episode has lost it, or is another one", async () => {
      const { rerender } = await render(row([versions(1), versions(2)]));
      await pick(1);
      await rerender(
        row([{ ...versions(1), MediaSources: [{ Id: "a-1" }] }, versions(2)]),
      );
      expect(played()).toBe("a-1");
      await rerender(row([versions(1, WATCHED), versions(2)]));
      expect(played()).toBe("a-2");
    });
  });

  test("details are offered for a file whose streams are known", async () => {
    await show([episode(1)]);
    expect(mockDrawn.options?.onShowDetails).toBeUndefined();
    await show([
      {
        ...episode(1),
        MediaSources: [{ Id: "source-1", MediaStreams: [{ Type: "Video" }] }],
      },
    ]);
    expect(mockDrawn.options?.onShowDetails).toBeInstanceOf(Function);
  });
});
