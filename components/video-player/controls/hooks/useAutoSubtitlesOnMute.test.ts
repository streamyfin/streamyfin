import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { useAutoSubtitlesOnMute } from "./useAutoSubtitlesOnMute";

test("a mute interrupted by inactivity selects the burned-in subtitle only on return", async () => {
  stubReactNative();
  const original = AppState.currentState;
  AppState.currentState = "active";
  jest.useFakeTimers();
  try {
    const onSelect = jest.fn();
    const { result } = await renderHook(() =>
      useAutoSubtitlesOnMute({
        enabled: true,
        allowStreamRestart: true,
        isMuted: true,
        tracksReady: true,
        isPipMode: false,
        itemId: "episode",
        currentSubtitleIndex: SUBTITLES_OFF,
        subtitleStreams: [
          { Type: "Subtitle", Index: 3, DeliveryMethod: "Encode" },
        ],
        isTranscoding: true,
        preferredLanguage: null,
        audioLanguage: null,
        onSelect,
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
  } finally {
    AppState.currentState = original;
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
