import { act, screen } from "@testing-library/react-native";
import { useState } from "react";
import type { SharedValue } from "react-native-reanimated";
import { measureRenders } from "reassure";
import { Controls } from "@/components/video-player/controls/Controls.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";
import { makeSharedValue } from "@/test-utils/reanimated";

jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  // Native animated props update outside React. The shared double schedules
  // a React render for those writes so unit tests can inspect the host props.
  useAnimatedProps: (update: () => object) => update(),
}));

jest.mock("@/components/video-player/controls/contexts/VideoContext", () => ({
  useVideoContext: () => ({ subtitleTracks: [], audioTracks: [] }),
}));
// Trickplay tiles are server images; the seek hooks only drive them.
jest.mock("@/hooks/useTrickplay", () => {
  const trickplay = {
    trickPlayUrl: null,
    calculateTrickplayUrl: () => {},
    trickplayInfo: null,
  };
  return { useTrickplay: () => trickplay };
});
// The remote's key events are native; the controls only read isSliding.
jest.mock("@/components/video-player/controls/hooks/useRemoteControl", () => {
  const remote = { isSliding: false };
  return { useRemoteControl: () => remote };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.9.0",
}));
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
// The segment endpoints stay unanswered; the skippers run on empty buckets.
jest.mock("@/utils/segments", () => ({
  ...jest.requireActual("@/utils/segments"),
  useSegments: () => ({ data: undefined }),
}));

const noop = () => {};

const item = {
  Id: "movie-1",
  Name: "Test Movie",
  Type: "Movie",
  RunTimeTicks: 7200 * JELLYFIN_TICKS_PER_SECOND, // 2 hours
  ProductionYear: 2024,
};

const mediaSource = {
  Id: "source-1",
  RunTimeTicks: 7200 * JELLYFIN_TICKS_PER_SECOND,
  Bitrate: 10_000_000,
  Container: "mkv",
  MediaStreams: [
    { Type: "Video", Codec: "hevc", Index: 0 },
    {
      Type: "Audio",
      Codec: "aac",
      Index: 1,
      IsDefault: true,
      Channels: 6,
      Language: "eng",
      DisplayTitle: "English AAC 5.1",
    },
    {
      Type: "Subtitle",
      Codec: "srt",
      Index: 2,
      Language: "eng",
      DisplayTitle: "English SRT",
    },
  ],
};

const technicalInfo = {
  videoWidth: 3840,
  videoHeight: 2160,
  videoCodec: "hevc",
  audioCodec: "aac",
  audioChannels: 6,
  audioSampleRate: 48000,
  fps: 23.976,
  videoBitrate: 8_000_000,
  audioBitrate: 192_000,
};

let testSetShowControls: ((shown: boolean) => void) | undefined;
let testToggleTechnicalInfo: (() => void) | undefined;

const TestControls = () => {
  const [showControls, setShowControls] = useState(true);
  const [showTechnicalInfo, setShowTechnicalInfo] = useState(false);
  testSetShowControls = setShowControls;
  testToggleTechnicalInfo = () => setShowTechnicalInfo((shown) => !shown);

  return (
    <Controls
      item={item as never}
      mediaSource={mediaSource as never}
      isPlaying={true}
      isBuffering={false}
      showControls={showControls}
      setShowControls={setShowControls}
      togglePlay={noop}
      play={noop}
      pause={noop}
      seek={noop}
      progress={progress}
      isSeeking={isSeeking}
      cacheProgress={cacheProgress}
      audioIndex={1}
      subtitleIndex={-1}
      showTechnicalInfo={showTechnicalInfo}
      onToggleTechnicalInfo={() => setShowTechnicalInfo((shown) => !shown)}
      getTechnicalInfo={async () => technicalInfo as never}
      playMethod='DirectPlay'
    />
  );
};

// Fresh shared values for every run, so each run starts from 0 like the first.
let progress = makeSharedValue(0) as unknown as SharedValue<number>;
let isSeeking = makeSharedValue(false) as unknown as SharedValue<boolean>;
let cacheProgress = makeSharedValue(0) as unknown as SharedValue<number>;

const resetSharedValues = () => {
  resetPerfRunState();
  progress = makeSharedValue(0) as unknown as SharedValue<number>;
  isSeeking = makeSharedValue(false) as unknown as SharedValue<boolean>;
  cacheProgress = makeSharedValue(0) as unknown as SharedValue<number>;
};

describe("TV Video Player Controls Performance", () => {
  test("progress ticks, seeking, visibility toggles, and technical-info polling", async () => {
    await measureRenders(<TestControls />, {
      wrapper: JotaiQueryWrapper,
      beforeEach: resetSharedValues,
      scenario: async () => {
        await screen.findByText("Test Movie");

        // Thirty seconds of playback progress, a tick a second.
        for (let second = 1; second <= 30; second++) {
          await act(async () => {
            progress.value = second * 1000;
          });
        }

        // A seek to the middle of the movie, as scrubbing reports it.
        await act(async () => {
          isSeeking.value = true;
          progress.value = 3_600_000;
        });
        await act(async () => {
          isSeeking.value = false;
        });

        // Thirty more seconds with the controls hidden. The time feeds are
        // gated on visibility, so these ticks must not re-render the tree.
        await act(async () => {
          testSetShowControls?.(false);
        });
        for (let second = 3601; second <= 3630; second++) {
          await act(async () => {
            progress.value = second * 1000;
          });
        }

        // The remote reshows the controls.
        await act(async () => {
          testSetShowControls?.(true);
        });

        // The technical overlay polls the player every two seconds.
        await act(async () => {
          testToggleTechnicalInfo?.();
        });
        for (let poll = 0; poll < 6; poll++) {
          await act(async () => {
            jest.advanceTimersByTime(2000);
          });
        }
        await act(async () => {
          testToggleTechnicalInfo?.();
        });
      },
    });
  });
});
