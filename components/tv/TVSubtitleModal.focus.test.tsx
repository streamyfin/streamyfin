import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { StyleSheet } from "react-native";
import TVSubtitleModalPage from "@/app/(auth)/tv-subtitle-modal";
import { Colors } from "@/constants/Colors";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
// Not on this screen; the barrel it comes through pulls in the downloads.
jest.mock("@/components/tv/TVPlayedButton", () => ({}));
jest.mock("@/hooks/useAppRouter", () => () => ({ back: () => {} }));
jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);

const store = getDefaultStore();
const api = store.get(apiAtom) as ReturnType<typeof makeApi>;

const textColor = (label: string) =>
  StyleSheet.flatten(screen.getByText(label).props.style).color;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["performance"] });
});
afterEach(() => {
  jest.useRealTimers();
});

test("the badges of a subtitle result stay readable on the white focused card", async () => {
  api.mock.onGet(/RemoteSearch\/Subtitles/).reply(200, [
    {
      Id: "sub-1",
      Name: "The Movie eng",
      ProviderName: "OpenSubtitles",
      Format: "srt",
      ThreeLetterISOLanguageName: "eng",
      IsHashMatch: true,
      AiTranslated: true,
    },
  ]);
  store.set(tvSubtitleModalAtom, {
    item: { Id: "item-1", Name: "The Movie", Type: "Movie" },
    mediaSourceId: "source-1",
    subtitleTracks: [],
    currentSubtitleIndex: -1,
    subtitleDelay: 0,
    onSubtitleDelayChange: jest.fn(),
    onDisableSubtitles: jest.fn(),
    deferApplyUntilDismissed: false,
  });
  await render(<TVSubtitleModalPage />, { wrapper: QueryWrapper });

  await act(async () => {
    await fireEvent.press(await screen.findByText("player.download"));
  });
  const name = await screen.findByText("The Movie eng");
  expect(textColor("player.hash_match")).toBe(Colors.foreground);
  expect(textColor("AI")).toBe(Colors.foreground);

  await act(async () => {
    await fireEvent(name, "focus");
  });

  expect(textColor("player.hash_match")).toBe(Colors.black);
  expect(textColor("AI")).toBe(Colors.black);
});
