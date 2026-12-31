import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { SelectedOptions } from "@/components/ItemContent";
import { NO_REMOTE_TARGET } from "@/modules/mpv-player/src/cast/Cast.types";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  type CastDoubleState,
  createCastDoubleState,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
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
const mockSettings = { defaultBitrate: { key: "4 Mb/s", value: 4_000_000 } };
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: mockSettings }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(null, { Id: "user-1" }),
);
let mockRecord: object | undefined;
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItemById: () => mockRecord && { userData: mockRecord },
  }),
}));

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: jest
    .requireActual("@/test-utils/cast")
    .castDoubleModule(() => mockCast),
}));

const episode = (index: number, UserData?: object): BaseItemDto => ({
  Id: `e${index}`,
  Type: "Episode",
  SeasonId: "season-1",
  ParentIndexNumber: 1,
  IndexNumber: index,
  // Tracks of its own: those of another episode show at once.
  MediaSources: [
    {
      Id: `source-${index}`,
      DefaultAudioStreamIndex: index * 10,
      DefaultSubtitleStreamIndex: index * 10 + 1,
    },
  ],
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
    { wrapper: QueryWrapper },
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

  test("the options are those of the next episode once this one is watched", async () => {
    const { rerender } = await show([episode(1), episode(2)]);
    const options = (index: number) => ({
      bitrate: mockSettings.defaultBitrate,
      mediaSource: episode(index).MediaSources?.[0],
      audioIndex: index * 10,
      subtitleIndex: index * 10 + 1,
    });
    expect(mockDrawn.play?.selectedOptions).toEqual(options(1));

    await rerender(
      <SeriesPlayRow
        episodes={[episode(1, WATCHED), episode(2)]}
        isOffline={false}
        colors={{ primary: "#ffffff", text: "#000000" }}
      />,
    );
    expect(mockDrawn.play?.selectedOptions).toEqual(options(2));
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
      audioIndex: 10,
      subtitleIndex: 11,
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
      const { rerender } = await render(row([versions(1)]), {
        wrapper: QueryWrapper,
      });
      expect(played()).toBe("a-1");
      await pick(1);
      await rerender(row([versions(1, { PlaybackPositionTicks: 10 })]));
      expect(played()).toBe("b-1");
    });

    test("goes when the episode has lost it, or is another one", async () => {
      const { rerender } = await render(row([versions(1), versions(2)]), {
        wrapper: QueryWrapper,
      });
      await pick(1);
      await rerender(
        row([{ ...versions(1), MediaSources: [{ Id: "a-1" }] }, versions(2)]),
      );
      expect(played()).toBe("a-1");
      await rerender(row([versions(1, WATCHED), versions(2)]));
      expect(played()).toBe("a-2");
    });
  });

  // From Jellyfin 12 on, each version keeps its own resume point: B started
  // where A was left.
  test("a version picked starts at its own resume point", async () => {
    const api = makeApi();
    api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "13.0.0" });
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.mock.onGet(/\/Items\/b-1/).reply(async () => {
      await asked;
      return [
        200,
        {
          Id: "b-1",
          RunTimeTicks: 900,
          UserData: { PlaybackPositionTicks: 0 },
        },
      ];
    });
    getDefaultStore().set(apiAtom, api);
    await show([
      {
        ...episode(1, { PlaybackPositionTicks: 300 }),
        RunTimeTicks: 600,
        MediaSources: [{ Id: "e1" }, { Id: "b-1" }],
      },
    ]);
    expect(mockDrawn.play?.label).toBe("item_card.resume_episode");
    await waitFor(() => expect(api.mock.history.get).toHaveLength(1));

    await act(async () =>
      (
        mockDrawn.options as { setSelectedOptions: SetOptions }
      ).setSelectedOptions(
        (prev) => prev && { ...prev, mediaSource: { Id: "b-1" } },
      ),
    );
    await waitFor(() => expect(mockDrawn.play?.disabled).toBe(true));
    await act(async () => answer());

    await waitFor(() => expect(mockDrawn.play?.disabled).toBe(false));
    expect(mockDrawn.play?.label).toBe("item_card.play_episode");
    expect(mockDrawn.play?.item).toMatchObject({
      Id: "e1",
      RunTimeTicks: 900,
      UserData: { PlaybackPositionTicks: 0 },
    });
    await act(async () => getDefaultStore().set(apiAtom, null));
  });

  // It resumed where another version had been left.
  test("a version picked starts from the top when its state cannot be read", async () => {
    const api = makeApi();
    api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "13.0.0" });
    api.mock.onGet(/\/Items\/b-1/).reply(500);
    getDefaultStore().set(apiAtom, api);
    await show([
      {
        ...episode(1, { PlaybackPositionTicks: 300 }),
        MediaSources: [{ Id: "e1" }, { Id: "b-1" }],
      },
    ]);
    await act(async () =>
      (
        mockDrawn.options as { setSelectedOptions: SetOptions }
      ).setSelectedOptions(
        (prev) => prev && { ...prev, mediaSource: { Id: "b-1" } },
      ),
    );
    await waitFor(() => expect(api.mock.history.get).toHaveLength(2));
    await waitFor(() => expect(mockDrawn.play?.disabled).toBe(false));

    expect(mockDrawn.play?.label).toBe("item_card.play_episode");
    expect(mockDrawn.play?.item).toMatchObject({
      Id: "e1",
      UserData: { PlaybackPositionTicks: 0 },
    });
    await act(async () => getDefaultStore().set(apiAtom, null));
  });

  // Play here can open the download, whose position is the episode's; a TV plays the version chosen, from the server.
  test.each([
    ["here", NO_REMOTE_TARGET, 300],
    ["on a TV", playOnDoubleTarget(), 77],
  ])(
    "a downloaded episode played %s starts where that copy was left",
    async (_where, target, positionTicks) => {
      mockRecord = {};
      mockCast.remoteTarget = target;
      const api = makeApi();
      api.mock
        .onGet(/\/System\/Info\/Public/)
        .reply(200, { Version: "13.0.0" });
      api.mock.onGet(/\/Items\/b-1/).reply(200, {
        Id: "b-1",
        UserData: { PlaybackPositionTicks: 77 },
      });
      getDefaultStore().set(apiAtom, api);
      await show([
        {
          ...episode(1, { PlaybackPositionTicks: 300 }),
          MediaSources: [{ Id: "e1" }, { Id: "b-1" }],
        },
      ]);
      await act(async () =>
        (
          mockDrawn.options as { setSelectedOptions: SetOptions }
        ).setSelectedOptions(
          (prev) => prev && { ...prev, mediaSource: { Id: "b-1" } },
        ),
      );

      await waitFor(() =>
        expect(mockDrawn.play?.item).toMatchObject({
          UserData: { PlaybackPositionTicks: positionTicks },
        }),
      );
      await act(async () => getDefaultStore().set(apiAtom, null));
      mockRecord = undefined;
      mockCast = createCastDoubleState();
    },
  );

  test("a series with no file yet draws nothing", async () => {
    await show([{ ...episode(1), LocationType: "Virtual" }]);
    expect(mockDrawn).toEqual({});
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
