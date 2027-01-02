import { router, Stack } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { act, renderRouter } from "expo-router/testing-library";
import { Text } from "react-native";
import { usePlayMedia } from "./usePlayMedia";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

// Each play goes on being prepared, as a film the server converts does.
const mockSignals: (AbortSignal | undefined)[] = [];
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({
    presentFromRequest: (_req: unknown, options?: { signal?: AbortSignal }) => {
      mockSignals.push(options?.signal);
      return new Promise(() => {});
    },
  }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/utils/atoms/settings", () => ({
  isNativeChromeActive: () => true,
  useSettings: () => ({ settings: {} }),
}));

let mockPlay: ReturnType<typeof usePlayMedia>;
function Film() {
  mockPlay = usePlayMedia();
  return <Text>Film</Text>;
}

const phoneTabs = () => (
  <NativeTabs>
    <NativeTabs.Trigger name='(home)' />
    <NativeTabs.Trigger name='(search)' />
  </NativeTabs>
);
// Android TV: the bar is the app's own, over a stack.
const androidTVTabs = () => <Stack />;

const playFromFilm = async (tabs: () => React.JSX.Element) => {
  const app = await renderRouter({
    _layout: () => <Stack />,
    "(tabs)/_layout": tabs,
    "(tabs)/(home)/_layout": () => <Stack />,
    "(tabs)/(home)/index": () => <Text>Home</Text>,
    "(tabs)/(home)/film": Film,
    "(tabs)/(home)/actor": () => <Text>Actor</Text>,
    "(tabs)/(search)/_layout": () => <Stack />,
    "(tabs)/(search)/search": () => <Text>Search</Text>,
    "options-modal": () => <Text>Options</Text>,
  });
  await act(async () => router.push("/film"));
  await act(async () => {
    void mockPlay(
      { itemId: "movie-1", offline: false },
      { item: { Id: "movie-1", Type: "Movie" } },
    );
  });
  const signal = mockSignals.at(-1);
  if (!signal) throw new Error("The player was given no signal");
  return { app, signal };
};

test("Back from the page drops its play", async () => {
  const { signal } = await playFromFilm(phoneTabs);
  expect(signal.aborted).toBe(false);

  await act(async () => router.back());

  expect(signal.aborted).toBe(true);
});

// The page stays under: what covers it says nothing about the film.
test.each([
  ["a page a link opens", "/actor"],
  ["a modal over the tabs", "/options-modal"],
  ["another tab", "/search"],
] as const)("%s over the page leaves its play alone", async (_name, path) => {
  const { app, signal } = await playFromFilm(phoneTabs);

  await act(async () => router.navigate(path));

  expect(app.getPathname()).toBe(path);
  expect(signal.aborted).toBe(false);
});

// Android TV replaces the page by the other tab instead of keeping it under.
test("another tab on Android TV takes the page away, and its play", async () => {
  const { signal } = await playFromFilm(androidTVTabs);

  await act(async () => router.replace("/search"));

  expect(signal.aborted).toBe(true);
});
