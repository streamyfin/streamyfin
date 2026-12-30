import {
  router,
  Stack,
  Tabs,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useCallback, useState } from "react";
import { Text } from "react-native";
import { useSavedFiltersId } from "./useSavedFiltersId";

// The unit config maps expo-router to a stub with no navigators; this spec is
// about the real ones.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));
// Shows nothing until the native side has measured the screen.
jest.mock(
  "react-native-safe-area-context",
  () => jest.requireActual("react-native-safe-area-context/jest/mock").default,
);

/** Says the id it reads as it gets the focus, as the library page does. */
const LibraryPage = () => {
  const { libraryId } = useLocalSearchParams() as { libraryId: string };
  const savedId = useSavedFiltersId(libraryId);
  const [read, setRead] = useState<string[]>([]);
  useFocusEffect(
    useCallback(() => setRead((ids) => [...ids, savedId]), [savedId]),
  );
  return <Text>{read.join(", ")}</Text>;
};
const TabLayout = () => <Stack />;

// One route file serves several tabs, as the app's library page does.
test("saves a library for each tab it is open in, a playlist once", async () => {
  await renderRouter(
    {
      _layout: () => <Stack />,
      "(tabs)/_layout": () => (
        <Tabs>
          <Tabs.Screen name='(libraries)' />
          <Tabs.Screen name='(pinned)' />
          <Tabs.Screen name='(search)' />
        </Tabs>
      ),
      "(tabs)/(libraries)/_layout": TabLayout,
      "(tabs)/(pinned)/_layout": TabLayout,
      "(tabs)/(search)/_layout": TabLayout,
      "(tabs)/(libraries,pinned)/[libraryId]": LibraryPage,
      "(tabs)/(libraries,pinned,search)/playlist/[libraryId]": LibraryPage,
    },
    { initialUrl: "/(tabs)/(libraries)/films" },
  );
  expect(screen.getByText("(libraries)/films")).toBeTruthy();

  await act(async () => router.navigate("/(tabs)/(pinned)/films"));
  expect(screen.getByText("(pinned)/films")).toBeTruthy();

  await act(async () => router.navigate("/(tabs)/(search)/playlist/trailers"));
  expect(screen.getByText("trailers")).toBeTruthy();

  // Still mounted there, and back in front.
  await act(async () => router.navigate("/(tabs)/(libraries)/films"));
  expect(screen.getByText("(libraries)/films, (libraries)/films")).toBeTruthy();
});
