import { MaterialCommunityIcons, MaterialIcons } from "@expo/vector-icons";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { I18nManager, StyleSheet } from "react-native";
import {
  MINI_PLAYER_ROW_HEIGHT,
  MINI_PLAYER_SWIPE_DISTANCE,
  MINI_PLAYER_TINT_TONES,
  MINI_PLAYER_TRACK_SWIPE_DISTANCE,
  SPOKEN_PAUSE_DELAY_MS,
} from "@/constants/MiniPlayer";
import { playOnCapabilities } from "@/services/playOn/session";
import { castDoubleTarget, playOnDoubleTarget } from "@/test-utils/cast";
import { endPan, endSidePan, moveSidePan } from "@/test-utils/gestureHandler";
import {
  bookControls,
  castNativeModule,
  disconnectTv,
  loadBook,
  loadFilm,
  loadQueue,
  loadTrack,
  movePosition,
  moveTv,
  musicControls,
  players,
  playOnTv,
  playQueueAt,
  resetPlayers,
  tv,
} from "@/test-utils/miniPlayer";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { extractImageColor } from "@/utils/imageColors";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { remoteTint } from "@/utils/remotePlayer/remoteTint";
import { MiniPlayerBar } from "./MiniPlayerBar";

jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);
// The title's way out or back, which a spec ends with `endSettle()`.
const mockSettles: (() => void)[] = [];
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  withTiming: (
    to: number,
    _config: unknown,
    done?: (finished: boolean) => void,
  ) => {
    if (done) mockSettles.push(() => done(true));
    return to;
  },
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").jellyfinModule,
);
jest.mock(
  "@/providers/MusicPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").musicPlayerModule,
);
jest.mock(
  "@/providers/AudiobookPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").audiobookPlayerModule,
);
jest.mock(
  "@/services/audio/AudioSession",
  () => jest.requireActual("@/test-utils/miniPlayer").audioSessionModule,
);
jest.mock(
  "@/modules/mpv-player/src/cast/CastModule",
  () => jest.requireActual("@/test-utils/miniPlayer").castNativeModule,
);
jest.mock("@/utils/player/openPlayerScreen", () => ({
  openPlayerScreen: jest.fn(async () => "audio"),
}));
const mockClosePictureInPicture = jest.fn(async () => {});
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ closePictureInPicture: mockClosePictureInPicture }),
}));
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => "#3366CC"),
}));
let mockArtworkDraws = 0;
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => {
    mockArtworkDraws += 1;
    return null;
  },
}));

const bar = async () => {
  await render(<MiniPlayerBar />, { wrapper: QueryWrapper });
};
const button = (name: string) => screen.getByRole("button", { name });
const chapters = (...names: string[]) =>
  names.map((title, index) => ({ title, start: index * 60 }));

const endSettle = () =>
  act(async () => {
    for (const settle of mockSettles.splice(0)) settle();
  });

beforeEach(() => {
  resetPlayers();
  mockSettles.length = 0;
  mockArtworkDraws = 0;
});

// The second button of a book was reported on #2532 by CodeRabbit, the play
// button by its Android bench (A2): without a name, a screen reader reads out
// the glyph of the icon.
test.each<[string, () => void, string, string]>([
  ["a book", loadBook, "audiobooks.play", "audiobooks.skip_back_seconds"],
  ["a song", loadTrack, "music.play", "music.next_track"],
])("the buttons of %s say what they do", async (_label, load, play, second) => {
  load();
  await bar();

  expect(button(play)).toBeTruthy();
  expect(button(second)).toBeTruthy();
});

// TalkBack reads a name again when it changes under its cursor, and its voice
// pauses a book: a name that followed that pause kept the book from moving on.
test("the play button keeps its name while a voice pauses the book", async () => {
  jest.useFakeTimers();
  try {
    loadBook();
    players.isPlaying = true;
    await bar();
    const again = async (isPlaying: boolean) => {
      players.isPlaying = isPlaying;
      await screen.rerender(<MiniPlayerBar />);
    };

    await again(false);
    await act(async () => jest.advanceTimersByTime(1_400));
    expect(button("audiobooks.pause")).toBeTruthy();
    await again(true);
    expect(button("audiobooks.pause")).toBeTruthy();

    // A pause that lasts is one.
    await again(false);
    await act(async () => jest.advanceTimersByTime(SPOKEN_PAUSE_DELAY_MS));
    expect(button("audiobooks.play")).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test("the play button names a pause asked for here at once", async () => {
  loadBook();
  players.isPlaying = true;
  await bar();

  await fireEvent.press(button("audiobooks.pause"));

  expect(button("audiobooks.play")).toBeTruthy();
});

describe("what the bar says", () => {
  test("a track gives its title and its artists", async () => {
    loadTrack({ Name: "Faking it", Artists: ["Ann", "Bob"] });
    await bar();

    expect(screen.getByText("Faking it")).toBeTruthy();
    expect(screen.getByText("Ann, Bob")).toBeTruthy();
  });

  test("a book of several chapters gives the one playing", async () => {
    loadBook();
    players.chapters = chapters("Down the hole", "Pig and Pepper");
    players.chapterIndex = 1;
    await bar();

    expect(screen.getByText("Pig and Pepper")).toBeTruthy();
  });

  test("a book of one chapter gives its author", async () => {
    loadBook({ AlbumArtist: "Lewis Carroll" });
    players.chapters = chapters("Alice");
    players.chapterIndex = 0;
    await bar();

    expect(screen.getByText("Lewis Carroll")).toBeTruthy();
  });

  test("on a TV, the TV's name takes the line", async () => {
    loadTrack({ Artists: ["Ann"] });
    playOnTv();
    await bar();

    expect(screen.getByText("Living Room TV")).toBeTruthy();
    expect(screen.queryByText("Ann")).toBeNull();
  });

  // The app's Text does not follow the system's size unless told to, and the
  // row keeps its height, so it follows up to what the row holds.
  test("both lines follow the system's text size, up to the row", async () => {
    loadTrack({ Name: "Faking it", Artists: ["Ann"] });
    await bar();

    for (const text of ["Faking it", "Ann"]) {
      expect(screen.getByText(text).props).toMatchObject({
        allowFontScaling: true,
        maxFontSizeMultiplier: 1.5,
        numberOfLines: 1,
      });
    }
  });
});

test("while it loads, a ring stands for both buttons", async () => {
  loadTrack();
  players.isLoading = true;
  await bar();

  expect(screen.getByTestId("mini-player-loading")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "music.play" })).toBeNull();
  expect(screen.queryByRole("button", { name: "music.next_track" })).toBeNull();
});

describe("presses", () => {
  // iOS: a film left in its picture in picture window is still the player native presents, and refuses any other.
  test.each<[string, () => void, string]>([
    ["song", () => loadTrack({ Name: "Faking it" }), "Faking it"],
    ["film on the TV", loadFilm, "The film, Living Room TV"],
  ])(
    "a press on a %s closes the film in its window first",
    async (_shown, load, name) => {
      let gone = () => {};
      mockClosePictureInPicture.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          gone = resolve;
        }),
      );
      load();
      await bar();
      await fireEvent.press(button(name));
      expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
      expect(openPlayerScreen).not.toHaveBeenCalled();

      await act(async () => gone());
      expect(openPlayerScreen).toHaveBeenCalledTimes(1);
    },
  );

  // Two native screens at once are refused: the second press waits for the first.
  test.each<[string, () => void, string]>([
    [
      "music",
      () => loadTrack({ Name: "Faking it", Artists: ["Ann"] }),
      "Faking it, Ann",
    ],
    ["book", () => loadBook({ Album: "Dune" }), "Dune"],
    ["remoteVideo", loadFilm, "The film, Living Room TV"],
  ])(
    "two quick presses on the row open the screen of its %s once",
    async (shown, load, name) => {
      jest.mocked(openPlayerScreen).mockReturnValueOnce(new Promise(() => {}));
      load();
      await bar();
      await fireEvent.press(button(name));
      await fireEvent.press(button(name));

      expect(openPlayerScreen).toHaveBeenCalledTimes(1);
      expect(openPlayerScreen).toHaveBeenCalledWith(expect.anything(), {
        shown,
      });
    },
  );

  test("the buttons do their work and leave the player closed", async () => {
    loadTrack();
    await bar();
    await fireEvent.press(button("music.play"));
    await fireEvent.press(button("music.next_track"));

    expect(musicControls.togglePlayPause).toHaveBeenCalledTimes(1);
    expect(musicControls.next).toHaveBeenCalledTimes(1);
    expect(openPlayerScreen).not.toHaveBeenCalled();
  });
});

describe("the cross", () => {
  test.each([
    ["a book", loadBook, bookControls.stop, musicControls.stop],
    ["a song", loadTrack, musicControls.stop, bookControls.stop],
  ])("stops %s, and leaves the player closed", async (_l, load, own, other) => {
    load();
    await bar();
    // First of the row, for the eye and for a screen reader.
    expect(screen.getAllByRole("button")[0]).toBe(
      button("player.stop_and_close"),
    );
    await fireEvent.press(button("player.stop_and_close"));

    expect(own).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(openPlayerScreen).not.toHaveBeenCalled();
  });

  test("is not there while a TV plays", async () => {
    loadTrack();
    playOnTv();
    await bar();

    expect(
      screen.queryByRole("button", { name: "player.stop_and_close" }),
    ).toBeNull();
  });
});

describe("swipes", () => {
  const far = MINI_PLAYER_SWIPE_DISTANCE + 1;
  test.each([
    ["far up", "phone", -far, 0, 1, 0],
    ["a flick up", "phone", -20, -1001, 1, 0],
    ["far down", "phone", far, 0, 0, 1],
    ["a flick down", "phone", 20, 1001, 0, 1],
    ["short, either way", "phone", far - 2, 0, 0, 0],
    ["far up", "cast", -far, 0, 1, 0],
    ["far down", "cast", far, 0, 0, 0],
    ["a flick down", "cast", 20, 1001, 0, 0],
  ] as const)(
    "%s, playing on the %s",
    async (_label, output, distance, velocity, opens, stops) => {
      loadBook();
      if (output === "cast") playOnTv();
      await bar();
      await act(async () => endPan(distance, velocity));

      expect(openPlayerScreen).toHaveBeenCalledTimes(opens);
      expect(bookControls.stop).toHaveBeenCalledTimes(stops);
    },
  );
});

// The finger's own way, not the queue's: to the right is the next track.
describe("a swipe on the title", () => {
  const far = MINI_PLAYER_TRACK_SWIPE_DISTANCE + 1;
  const swipe = (distance: number, velocity = 0) =>
    act(async () => endSidePan(distance, velocity));
  const drag = (distance: number) =>
    act(async () => {
      moveSidePan(distance);
    });

  test.each([
    ["far to the right", far, 0, 1, 0],
    ["a flick to the right", 20, 1001, 1, 0],
    ["far to the left", -far, 0, 0, 1],
    ["a flick to the left", -20, -1001, 0, 1],
    ["a flick to the right, over before it is measured", 0, 1001, 1, 0],
    ["a flick to the left, over before it is measured", 0, -1001, 0, 1],
    ["short, to the right", far - 2, 0, 0, 0],
    ["short, to the left", 2 - far, 0, 0, 0],
    ["a flick back from where it went", 20, -1001, 0, 0],
  ])("%s", async (_label, distance, velocity, nexts, previouses) => {
    loadQueue();
    await bar();
    await swipe(distance, velocity);

    expect(musicControls.next).toHaveBeenCalledTimes(nexts);
    expect(musicControls.previous).toHaveBeenCalledTimes(previouses);
    expect(openPlayerScreen).not.toHaveBeenCalled();
  });

  test.each([
    ["off", 0],
    ["all", 1],
  ] as const)(
    "from the last track, repeat %s, to the right",
    async (repeat, nexts) => {
      loadQueue(2, repeat);
      await bar();
      await swipe(far);

      expect(musicControls.next).toHaveBeenCalledTimes(nexts);
    },
  );

  // The session's rule for the button: with no track before, it starts again.
  test("from the first track, to the left, it starts again", async () => {
    loadQueue(0);
    await bar();
    await swipe(-far);

    expect(musicControls.previous).toHaveBeenCalledTimes(1);
  });

  test("music on a TV changes track too", async () => {
    loadQueue();
    playOnTv();
    await bar();
    await swipe(far);

    expect(musicControls.next).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["a book", loadBook],
    ["a film on the TV", loadFilm],
  ])("%s stays where it is", async (_label, load) => {
    load();
    await bar();
    await swipe(far);
    await swipe(-far);

    for (const control of [
      ...Object.values(musicControls),
      ...Object.values(bookControls),
      castNativeModule.CastNative.seek,
      openPlayerScreen,
    ]) {
      expect(control).not.toHaveBeenCalled();
    }
  });

  // Seen on Android: with no pan to take the finger, lifting it opened the player.
  test.each([
    ["a book", loadBook],
    ["a film on the TV", loadFilm],
  ])("a swipe on the title of %s is not a press", async (_label, load) => {
    load();
    await bar();
    let taken = false;
    await act(async () => {
      taken = moveSidePan(far);
    });

    expect(taken).toBe(true);
  });

  test("the next track follows a finger to the right", async () => {
    loadQueue();
    await bar();
    await drag(30);

    expect(screen.getByText("Two")).toBeTruthy();
    expect(screen.getByText("Three")).toBeTruthy();
    expect(screen.getByText("Artist of Three")).toBeTruthy();
    expect(screen.queryByText("One")).toBeNull();
  });

  test("no other track is there before the finger takes a side", async () => {
    loadQueue();
    await bar();
    await drag(0);

    expect(screen.getByText("Two")).toBeTruthy();
    expect(screen.queryByText("Three")).toBeNull();
    expect(screen.queryByText("One")).toBeNull();
  });

  // Past three seconds the track starts again: nothing else is on its way.
  test.each([
    [1, true],
    [10, false],
  ])(
    "at %i s, the track before follows a finger to the left: %s",
    async (seconds, follows) => {
      loadQueue();
      await bar();
      await act(async () => movePosition(seconds));
      await drag(-30);

      expect(screen.getByText("Two")).toBeTruthy();
      expect(screen.queryByText("One") !== null).toBe(follows);
      expect(screen.queryByText("Three")).toBeNull();
    },
  );

  // A finger at 150 on a title 100 wide; with no next track, a third of the way.
  test.each([
    ["Two", 1, 30, 30],
    ["Two", 1, 150, 100],
    ["Three", 2, 30, 10],
  ])(
    "%s, at %i in the queue, under a finger at %i goes to %i",
    async (title, index, finger, to) => {
      loadQueue(index);
      await bar();
      await fireEvent(screen.getByText(title), "layout", {
        nativeEvent: { layout: { width: 100 } },
      });
      await drag(finger);

      expect(
        StyleSheet.flatten(screen.getByText(title).parent?.props.style),
      ).toEqual({ transform: [{ translateX: to }] });
    },
  );

  test("a track alone does not go to itself, even when it repeats", async () => {
    loadQueue(0, "all");
    players.entries = players.entries.slice(0, 1);
    await bar();
    await swipe(far);

    expect(musicControls.next).not.toHaveBeenCalled();
  });

  test("the title leaves with its own words, then the session's are there", async () => {
    loadQueue();
    await bar();
    musicControls.next.mockImplementationOnce(() => playQueueAt(2));
    await swipe(far);
    await screen.rerender(<MiniPlayerBar />);
    expect(screen.getByText("Two")).toBeTruthy();
    expect(screen.getByText("Three")).toBeTruthy();

    await endSettle();
    expect(screen.queryByText("Two")).toBeNull();
    expect(screen.getByText("Three")).toBeTruthy();
  });

  test("a screen reader changes track from the title", async () => {
    loadQueue();
    await bar();
    const row = button("Two, Artist of Two");
    expect(row.props.accessibilityActions).toEqual([
      { name: "next", label: "music.next_track" },
      { name: "previous", label: "music.previous_track" },
    ]);
    const ask = (actionName: string) =>
      fireEvent(row, "accessibilityAction", { nativeEvent: { actionName } });

    await ask("next");
    expect(musicControls.next).toHaveBeenCalledTimes(1);
    expect(musicControls.previous).not.toHaveBeenCalled();
    await ask("previous");
    expect(musicControls.previous).toHaveBeenCalledTimes(1);
  });

  test("a screen reader has nothing more on a book", async () => {
    loadBook({ Album: "Dune" });
    await bar();

    expect(button("Dune").props.accessibilityActions).toEqual([]);
  });

  test("a book started after music takes the track actions away", async () => {
    loadQueue();
    await bar();
    expect(
      button("Two, Artist of Two").props.accessibilityActions,
    ).toHaveLength(2);

    loadBook({ Album: "Dune" });
    await screen.rerender(<MiniPlayerBar />);
    expect(button("Dune").props.accessibilityActions).toEqual([]);
  });

  test("a language read from the right keeps the finger's way", async () => {
    const { isRTL } = I18nManager;
    I18nManager.isRTL = true;
    try {
      loadQueue();
      await bar();
      await swipe(far);

      expect(musicControls.next).toHaveBeenCalledTimes(1);
      expect(musicControls.previous).not.toHaveBeenCalled();
    } finally {
      I18nManager.isRTL = isRTL;
    }
  });
});

// iOS reads what starts higher first: a shorter cross came after the title.
test.each([
  ["docked", undefined, MINI_PLAYER_ROW_HEIGHT],
  ["beside an iPad's tabs", 59, 59],
])(
  "every button is as tall as the row, to be read from left to right: %s",
  async (_label, rowHeight, height) => {
    loadTrack();
    await render(<MiniPlayerBar rowHeight={rowHeight} />, {
      wrapper: QueryWrapper,
    });

    const row = screen.getByTestId("mini-player-row");
    expect(StyleSheet.flatten(row.props.style).height).toBe(height);
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(2);
    for (const { props } of buttons) {
      expect([height, "100%"]).toContain(
        StyleSheet.flatten(props.style).height,
      );
    }
  },
);

test("a second of playback draws the line again, not the row", async () => {
  loadTrack({ AlbumId: "a1", AlbumPrimaryImageTag: "tag" });
  players.duration = 200;
  const { rerender } = await render(<MiniPlayerBar />, {
    wrapper: QueryWrapper,
  });
  // The artwork's color lands first: that one does draw the row again.
  const { top, bottom } = remoteTint("#3366CC", MINI_PLAYER_TINT_TONES);
  await waitFor(() =>
    expect(screen.getByTestId("mini-player-surface").props.colors).toEqual([
      top,
      bottom,
    ]),
  );
  const draws = mockArtworkDraws;
  expect(draws).toBeGreaterThan(0);
  // The position is in the music player's context too, which redraws its readers.
  await act(async () => movePosition(100));
  await rerender(<MiniPlayerBar />);

  expect(mockArtworkDraws).toBe(draws);
});

test("bars of several tabs read the artwork's color once", async () => {
  loadTrack({ AlbumId: "a1", AlbumPrimaryImageTag: "tag" });
  await render(
    <>
      <MiniPlayerBar />
      <MiniPlayerBar />
    </>,
    { wrapper: QueryWrapper },
  );

  const { top, bottom } = remoteTint("#3366CC", MINI_PLAYER_TINT_TONES);
  await waitFor(() =>
    expect(
      screen
        .getAllByTestId("mini-player-surface")
        .map((surface) => surface.props.colors),
    ).toEqual([
      [top, bottom],
      [top, bottom],
    ]),
  );
  expect(extractImageColor).toHaveBeenCalledTimes(1);
});

// Google's rule for a Cast sender: the controls stay while the user browses.
describe("a film on the TV", () => {
  const { play, pause, seek } = castNativeModule.CastNative;

  // The film was sent before this bar was there: no event comes to say so.
  test("is there from the start, with its title and the TV's name", async () => {
    loadFilm();
    await bar();

    expect(screen.getByText("The film")).toBeTruthy();
    expect(screen.getByText("Living Room TV")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "player.stop_and_close" }),
    ).toBeNull();
  });

  test.each([
    ["a receiver", castDoubleTarget("connected"), "cast"],
    ["a Play On device", playOnDoubleTarget(), "devices"],
  ] as const)(
    "on %s, its icon stands before the name",
    async (_kind, target, icon) => {
      loadFilm();
      tv.remoteTarget = target;
      await bar();

      const glyphs = {
        cast: MaterialCommunityIcons.glyphMap["cast-connected"],
        devices: MaterialIcons.glyphMap.devices,
      };
      const shown = Object.entries(glyphs).flatMap(([name, code]) =>
        screen.queryByText(String.fromCodePoint(Number(code))) ? [name] : [],
      );
      expect(shown).toEqual([icon]);
      // What a screen reader says stays the name alone.
      expect(
        screen.getByLabelText(`The film, ${target.target?.name}`),
      ).toBeTruthy();
    },
  );

  test.each([
    ["playing", "music.pause", pause, play],
    ["paused", "music.play", play, pause],
  ] as const)("%s, the button is %s", async (phase, name, called, other) => {
    loadFilm({ phase });
    await bar();
    await fireEvent.press(button(name));

    expect(called).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  test.each(["loading", "between"] as const)("%s, a ring", async (phase) => {
    loadFilm({ phase });
    await bar();

    expect(screen.getByTestId("mini-player-loading")).toBeTruthy();
  });

  // rewindSkipTime, the remote player's own, is 10 by default.
  test.each([
    [100, 90],
    [4, 0],
  ])("from %i, back goes to %i", async (positionSec, to) => {
    loadFilm();
    await bar();
    await act(async () => moveTv({ positionSec }));
    await fireEvent.press(button("audiobooks.skip_back_seconds"));

    expect(seek).toHaveBeenCalledWith(to, "session-1");
  });

  test("on a device that does not seek, there is no skip back", async () => {
    loadFilm({ capabilities: { ...playOnCapabilities(null), skip: true } });
    await bar();

    expect(
      screen.queryByRole("button", { name: "audiobooks.skip_back_seconds" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "music.next_track" }),
    ).toBeNull();
    expect(button("music.pause")).toBeTruthy();
  });

  test("a swipe down leaves the TV alone", async () => {
    loadFilm();
    await bar();
    await act(async () => endPan(MINI_PLAYER_SWIPE_DISTANCE + 1));

    expect(screen.getByText("The film")).toBeTruthy();
    expect(castNativeModule.CastNative.stop).not.toHaveBeenCalled();
  });

  test.each([
    ["ends", () => moveTv({ phase: "ended" })],
    ["is disconnected", disconnectTv],
  ])("the bar goes when it %s", async (_label, change) => {
    loadFilm();
    await bar();
    await act(async () => change());

    expect(screen.queryByText("The film")).toBeNull();
  });
});
