import { fireEvent, render, screen } from "@testing-library/react-native";
import AudiobookPlayerScreen from "@/app/(auth)/audiobook-player";
import { stubReactNative } from "@/test-utils/reactNative";
import { bookFromParts } from "@/utils/audiobooks/books";

// The screen is a route: its spec lives here (docs/conventions/testing.md).

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// The bar as a plain view: its props are the contract with the library.
jest.mock("react-native-awesome-slider", () => {
  const { View } = jest.requireActual("react-native");
  return { Slider: (props: object) => <View testID='slider' {...props} /> };
});

jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: jest.fn(), hideModal: jest.fn() }),
}));

const mockPlayer = {
  book: bookFromParts([
    { Id: "p1", Name: "p1", Type: "AudioBook", ServerId: "s", ParentId: "f" },
  ]),
  chapters: [
    { title: "Departure", start: 0, end: 600, partIndex: 0 },
    { title: "Arrival", start: 600, end: 1200, partIndex: 0 },
  ],
  queue: [],
  isLoading: false,
  isPlaying: false,
  rate: 1,
  sleepTimer: { mode: "off" } as { mode: "off" } | null,
  bookmarksRevision: 0,
  getBookmarks: () => [
    { id: "b1", position: 900, createdAt: 1, chapterTitle: "Arrival" },
  ],
  seekTo: jest.fn(),
  jumpToChapter: jest.fn(),
};

jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => mockPlayer,
  useAudiobookProgress: () => ({
    position: 100,
    duration: 1200,
    chapterIndex: 0,
  }),
}));

const showTab = async (name: string) => {
  await fireEvent.press(screen.getByRole("tab", { name }));
};

beforeEach(() => {
  stubReactNative({ OS: "android" });
  mockPlayer.isLoading = false;
  mockPlayer.sleepTimer = { mode: "off" };
});

// Reported on #2532 by CodeRabbit: a screen reader did not tell the rows
// that move the book from the text beside them.
test.each([
  ["chapter", "chapters.title", "Arrival"],
  ["bookmark", "audiobooks.bookmarks", "15:00"],
])("a %s is a button", async (_label, tab, row) => {
  await render(<AudiobookPlayerScreen />);
  await showTab(tab);

  expect(screen.getByRole("button", { name: new RegExp(row) })).toBeTruthy();
});

// Reported by the iPhone bench of #2532: a bookmark's name, and those of
// the buttons that add one, began with their icon's glyph, which the real
// icons render as text.
test.each([
  ["a bookmark", "audiobooks.bookmarks", /15:00, Arrival/],
  ["the button that adds one", "audiobooks.bookmarks", /add_bookmark/],
  ["the bookmark button", null, /audiobooks\.bookmark$/],
])("%s is named by its text, not its icon", async (_label, tab, name) => {
  const icons = jest.requireActual("../../node_modules/@expo/vector-icons");
  const stub = require("@expo/vector-icons");
  const stubbed = stub.Ionicons;
  stub.Ionicons = icons.Ionicons;
  try {
    await render(<AudiobookPlayerScreen />);
    if (tab) await showTab(tab);

    expect(screen.getByRole("button", { name })).not.toHaveAccessibleName(
      /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]/u,
    );
  } finally {
    stub.Ionicons = stubbed;
  }
});

// Reported on #2532 by CodeRabbit: a place picked while the book loads only
// moved the screen, and the book started where the load had it. The buttons
// that skip already waited for it.
describe("while the book loads", () => {
  test.each([
    ["a chapter", "chapters.title", "Arrival", mockPlayer.jumpToChapter],
    ["a bookmark", "audiobooks.bookmarks", "15:00", mockPlayer.seekTo],
  ])("%s waits for it", async (_label, tab, row, action) => {
    mockPlayer.isLoading = true;
    await render(<AudiobookPlayerScreen />);
    await showTab(tab);
    const button = () => screen.getByRole("button", { name: new RegExp(row) });

    await fireEvent.press(button());
    expect(action).not.toHaveBeenCalled();

    mockPlayer.isLoading = false;
    await screen.rerender(<AudiobookPlayerScreen />);
    await fireEvent.press(button());
    expect(action).toHaveBeenCalledTimes(1);
  });

  test("the bar waits for it", async () => {
    mockPlayer.isLoading = true;
    await render(<AudiobookPlayerScreen />);

    expect(screen.getByTestId("slider").props.disable).toBe(true);
  });
});

// Cast bench of 21/12: a TV without the sleep timer still offered it.
test.each([
  ["shows where the player has one", { mode: "off" } as const, 1],
  ["is gone where the player has none", null, 0],
])("the sleep timer %s", async (_label, timer, shown) => {
  mockPlayer.sleepTimer = timer;
  await render(<AudiobookPlayerScreen />);

  expect(screen.queryAllByLabelText("player.sleep_timer")).toHaveLength(shown);
  expect(screen.getByLabelText("playback_speed.title")).toBeTruthy();
});
