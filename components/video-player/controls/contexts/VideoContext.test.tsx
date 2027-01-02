import type { MediaStream } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import type { DownloadedSubtitle } from "@/utils/atoms/downloadedSubtitles";
import type { Track } from "../types";
import { useVideoContext, VideoProvider } from "./VideoContext";

// Jellyfin lists an external audio file ahead of the file's own tracks, and mpv
// only numbers the file's own: [TrueHD = 1, AC-3 = 2].
const mockMediaSource = {
  Id: "source-1",
  MediaStreams: [
    {
      Type: "Audio",
      Index: 1,
      Codec: "eac3",
      IsExternal: true,
      DisplayTitle: "External",
    },
    { Type: "Video", Index: 2, Codec: "hevc" },
    { Type: "Audio", Index: 3, Codec: "truehd", DisplayTitle: "TrueHD" },
    {
      Type: "Audio",
      Index: 4,
      Codec: "ac3",
      DisplayTitle: "AC-3",
      Language: "fra",
    },
  ] as MediaStream[],
};
const mockControls = {
  getAudioTracks: jest.fn(async () => [{ id: 1 }, { id: 2 }]),
  getSubtitleTracks: jest.fn(async () => []),
  setAudioTrack: jest.fn(),
  setSubtitleTrack: jest.fn(),
  addSubtitleFile: jest.fn(),
};
const mockRouter = { setParams: jest.fn(), replace: jest.fn() };
let mockOffline = false;
let mockDownloadedItem:
  | { userData: { isTranscoded: boolean; subtitleStreamIndex: number } }
  | undefined;

jest.mock("./PlayerContext", () => ({
  usePlayerContext: () => ({
    tracksReady: true,
    mediaSource: mockMediaSource,
    downloadedItem: mockDownloadedItem,
    item: { Id: "item-1", Type: "Episode", SeriesId: "series-1" },
  }),
  usePlayerControls: () => mockControls,
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({
    itemId: "item-1",
    audioIndex: "3",
    subtitleIndex: "-1",
    mediaSourceId: "source-1",
    bitrateValue: "",
  }),
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom({ basePath: "http://server" }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
// The real settings atom loads the screens that edit it.
const mockSavedSubtitles: DownloadedSubtitle[] = [];
jest.mock("@/utils/atoms/downloadedSubtitles", () => ({
  getSubtitlesForItem: () => mockSavedSubtitles,
}));

let audioTracks: Track[] | null = null;
let subtitleTracks: Track[] | null = null;
let subtitleDelay = 0;
const Menu = () => {
  ({ audioTracks, subtitleTracks } = useVideoContext());
  return <Text>menu</Text>;
};

const pick = async (name: string) => {
  const track = audioTracks?.find((t) => t.name === name);
  if (!track) throw new Error(`no audio row named ${name}`);
  await act(async () => track.setTrack());
};

beforeEach(async () => {
  audioTracks = null;
  subtitleDelay = 0;
  await render(
    <VideoProvider
      getSubtitleDelay={() => subtitleDelay}
      getSessionPositionTicks={() => 0}
      getIsPaused={() => false}
    >
      <Menu />
    </VideoProvider>,
  );
});

// The phone menu counted the external stream too, so TrueHD played the AC-3
// track and AC-3 asked for a track mpv does not have, which turns audio off.
test("plays the embedded track that was picked, after an external one", async () => {
  await pick("TrueHD");
  await pick("AC-3");

  expect(mockControls.setAudioTrack.mock.calls).toEqual([[1], [2]]);
});

// The pick is remembered for the series before the track changes.
test("changes the audio track when the disk is too full to remember the pick", async () => {
  fillDisk();
  try {
    await pick("AC-3");
  } finally {
    clearMmkv();
  }

  expect(mockControls.setAudioTrack).toHaveBeenLastCalledWith(2);
  expect(mockRouter.setParams).toHaveBeenLastCalledWith({ audioIndex: "4" });
});

// An external audio file never reaches mpv in a direct stream: the server has
// to mux it in, so picking it reloads the stream with that track.
test("reloads the stream with an external audio track instead of guessing one", async () => {
  await pick("External");

  expect(mockControls.setAudioTrack).not.toHaveBeenCalled();
  expect(mockRouter.replace).toHaveBeenCalledWith(
    "player/direct-player?itemId=item-1&audioIndex=1&subtitleIndex=-1&mediaSourceId=source-1&bitrateValue=&playbackPosition=0",
  );
});

// The delay picked after the menus were built still rides the reload: the same
// item keeps it, as in the native player.
test("reads the latest subtitle delay when a retained track row reloads the stream", async () => {
  subtitleDelay = -0.5;
  await pick("External");

  expect(mockRouter.replace).toHaveBeenCalledWith(
    "player/direct-player?itemId=item-1&audioIndex=1&subtitleIndex=-1&mediaSourceId=source-1&bitrateValue=&playbackPosition=0&subtitleDelay=-0.5",
  );
});

// An app update on iOS and tvOS moves the app's data to a new container: a
// subtitle saved on the TV before it keeps a path that points nowhere, while
// its file sits in today's cache.
test("names the row without subtitles in the user's language", () => {
  expect(subtitleTracks?.find(({ index }) => index === -1)?.name).toBe(
    "common.none",
  );
});

test("names an audio track the server left without a name in the user's language", async () => {
  mockMediaSource.MediaStreams.push({ Type: "Audio", Index: 9, Codec: "aac" });
  try {
    await render(
      <VideoProvider
        getSessionPositionTicks={() => 0}
        getIsPaused={() => false}
      >
        <Menu />
      </VideoProvider>,
    );
    expect(audioTracks?.at(-1)?.name).toBe("common.unknown");
  } finally {
    mockMediaSource.MediaStreams.pop();
  }
});

describe("a subtitle saved on the TV", () => {
  const MOVED = `${CACHE}/streamyfin-subtitles/item-1_fr.srt`;
  let subtitleTracks: Track[] | null = null;
  const Probe = () => {
    subtitleTracks = useVideoContext().subtitleTracks;
    return null;
  };

  afterEach(() => {
    stubReactNative();
    mockOffline = false;
    mockDownloadedItem = undefined;
    mockSavedSubtitles.length = 0;
    fakeFiles.clear();
  });

  test("is listed after the app's data moved", async () => {
    stubReactNative({ isTV: true });
    mockSavedSubtitles.push({
      id: "fr",
      itemId: "item-1",
      filePath:
        "file:///old-container/Library/Caches/streamyfin-subtitles/item-1_fr.srt",
      name: "French",
      language: "fre",
      format: "srt",
      source: "opensubtitles",
      downloadedAt: 1,
    });
    fakeFiles.add(MOVED);

    await render(
      <VideoProvider
        getSessionPositionTicks={() => 0}
        getIsPaused={() => false}
      >
        <Probe />
      </VideoProvider>,
    );

    expect(
      subtitleTracks?.filter((track) => track.isLocal).map((t) => t.localPath),
    ).toEqual([MOVED]);
  });

  test("keeps the subtitle baked into an offline transcode inert", async () => {
    stubReactNative({ isTV: true });
    mockOffline = true;
    mockDownloadedItem = {
      userData: { isTranscoded: true, subtitleStreamIndex: 5 },
    };
    const burned: MediaStream = {
      Type: "Subtitle",
      Index: 5,
      IsTextSubtitleStream: false,
      DisplayTitle: "French",
    };
    mockMediaSource.MediaStreams.push(burned);
    try {
      const select = jest.fn();
      await render(
        <VideoProvider
          getSessionPositionTicks={() => 0}
          getIsPaused={() => false}
          onTvSubtitleSelect={select}
        >
          <Probe />
        </VideoProvider>,
      );

      // The specs' `t` answers its key: the row's label is the translated one.
      expect(subtitleTracks?.map((track) => track.name)).toEqual([
        "player.menu.subtitle_burned_in",
      ]);
      await act(async () => subtitleTracks?.[0].setTrack());
      expect(select).not.toHaveBeenCalled();
      expect(mockRouter.replace).not.toHaveBeenCalled();
    } finally {
      mockMediaSource.MediaStreams.pop();
    }
  });
});
