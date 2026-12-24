import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { useAutoSubtitlesOnMute } from "./useAutoSubtitlesOnMute";

const FRENCH = 2;
const ENGLISH = 3;
const onSelect = jest.fn();

type Params = Parameters<typeof useAutoSubtitlesOnMute>[0];
/** Muted, over an English track only mpv found, which it has yet to list. */
const WAITING: Params = {
  enabled: true,
  allowStreamRestart: false,
  isMuted: true,
  tracksReady: true,
  awaitsAudioLanguage: true,
  isPipMode: false,
  itemId: "item-1",
  currentSubtitleIndex: SUBTITLES_OFF,
  pickedSubtitleIndex: SUBTITLES_OFF,
  subtitleStreams: [
    { Type: "Subtitle", Index: FRENCH, Language: "fre" },
    { Type: "Subtitle", Index: ENGLISH, Language: "eng" },
  ] as MediaStream[],
  isTranscoding: false,
  preferredLanguage: undefined,
  audioLanguage: "fre",
  onSelect,
  onPickRestored: () => {},
};
const LISTED = { awaitsAudioLanguage: false, audioLanguage: "eng" };

/** Mounts the hook; the returned function changes inputs and lets it act. */
const mount = async (initial: Partial<Params> = {}) => {
  let params = { ...WAITING, ...initial };
  const elapse = () => act(async () => jest.advanceTimersByTime(2000));
  const { rerender } = await renderHook(useAutoSubtitlesOnMute, {
    initialProps: params,
  });
  await elapse();
  return async (change: Partial<Params>) => {
    params = { ...params, ...change };
    await rerender(params);
    await elapse();
  };
};

const originalAppState = AppState.currentState;
beforeEach(() => {
  stubReactNative();
  AppState.currentState = "active";
  jest.useFakeTimers();
  onSelect.mockClear();
});
afterEach(() => {
  AppState.currentState = originalAppState;
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("a mute while the language of the audio playing is unknown", () => {
  test("picks the subtitle once the language is known", async () => {
    const update = await mount();
    expect(onSelect).not.toHaveBeenCalled();

    await update(LISTED);

    expect(onSelect.mock.calls).toEqual([[ENGLISH]]);
  });

  // The user's answer to this mute, not to the ones after it.
  test("leaves the subtitles off when the user turns them off meanwhile, until the next mute", async () => {
    const update = await mount({ currentSubtitleIndex: FRENCH });
    await update({ currentSubtitleIndex: SUBTITLES_OFF });
    await update(LISTED);
    expect(onSelect).not.toHaveBeenCalled();

    await update({ isMuted: false });
    await update({ isMuted: true });

    expect(onSelect.mock.calls).toEqual([[ENGLISH]]);
  });

  test("leaves them off when the language comes in with that choice", async () => {
    const update = await mount({ currentSubtitleIndex: FRENCH });
    await update({ ...LISTED, currentSubtitleIndex: SUBTITLES_OFF });

    expect(onSelect).not.toHaveBeenCalled();
  });
});

test("a language found while the app is inactive picks the subtitle on return", async () => {
  const update = await mount();
  await act(async () => {
    AppState.currentState = "inactive";
    emitAppState("inactive");
  });
  await update(LISTED);
  expect(onSelect).not.toHaveBeenCalled();

  await act(async () => {
    AppState.currentState = "active";
    emitAppState("active");
  });
  await update({});

  expect(onSelect.mock.calls).toEqual([[ENGLISH]]);
});

// Turning the automatic subtitle off needs no language.
test("the sound coming back turns the automatic subtitle off without waiting for the language", async () => {
  const update = await mount(LISTED);
  await update({ currentSubtitleIndex: ENGLISH });
  onSelect.mockClear();

  await update({ isMuted: false, awaitsAudioLanguage: true });

  expect(onSelect.mock.calls).toEqual([[SUBTITLES_OFF]]);
});

test("a mute interrupted by inactivity selects the burned-in subtitle only on return", async () => {
  const { result } = await renderHook(() =>
    useAutoSubtitlesOnMute({
      enabled: true,
      allowStreamRestart: true,
      isMuted: true,
      tracksReady: true,
      awaitsAudioLanguage: false,
      isPipMode: false,
      itemId: "episode",
      currentSubtitleIndex: SUBTITLES_OFF,
      pickedSubtitleIndex: SUBTITLES_OFF,
      subtitleStreams: [
        { Type: "Subtitle", Index: 3, DeliveryMethod: "Encode" },
      ],
      isTranscoding: true,
      preferredLanguage: null,
      audioLanguage: null,
      onSelect,
      onPickRestored: () => {},
    }),
  );

  await act(async () => {
    AppState.currentState = "inactive";
    emitAppState("inactive");
  });
  await act(async () => jest.runOnlyPendingTimers());
  expect(result.current.notice).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();

  await act(async () => {
    AppState.currentState = "active";
    emitAppState("active");
  });
  await act(async () => jest.runOnlyPendingTimers());
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(3);
  expect(result.current.notice).toBe("enabled");
});
