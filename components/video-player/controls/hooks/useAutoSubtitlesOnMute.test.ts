import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import { act, renderHook } from "@testing-library/react-native";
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
  subtitleStreams: [
    { Type: "Subtitle", Index: FRENCH, Language: "fre" },
    { Type: "Subtitle", Index: ENGLISH, Language: "eng" },
  ] as MediaStream[],
  isTranscoding: false,
  preferredLanguage: undefined,
  audioLanguage: "fre",
  onSelect,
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

beforeEach(() => {
  jest.useFakeTimers();
  onSelect.mockClear();
});
afterEach(() => {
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

// Turning the automatic subtitle off needs no language.
test("the sound coming back turns the automatic subtitle off without waiting for the language", async () => {
  const update = await mount(LISTED);
  await update({ currentSubtitleIndex: ENGLISH });
  onSelect.mockClear();

  await update({ isMuted: false, awaitsAudioLanguage: true });

  expect(onSelect.mock.calls).toEqual([[SUBTITLES_OFF]]);
});
