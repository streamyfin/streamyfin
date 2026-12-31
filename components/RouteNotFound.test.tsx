// Spec for app/+not-found.tsx: Expo Router turns every file under app/ into a
// route, a spec included.
import { Stack } from "expo-router";
import { fireEvent, renderRouter, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import NotFoundScreen from "@/app/+not-found";
import { stubReactNative } from "@/test-utils/reactNative";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));
// Read by the TV button's text size and by the inactivity timer.
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const openUnknownLink = () =>
  renderRouter(
    {
      _layout: () => <Stack />,
      "+not-found": NotFoundScreen,
      "(auth)/(tabs)/(home)/index": () => <Text>Home tab</Text>,
      // The app has this page too, and "/home" is its path.
      "(auth)/(tabs)/(tv-settings)/home": () => <Text>Home settings</Text>,
    },
    { initialUrl: "/no/such/page" },
  );

test.each([
  ["phone", false],
  ["TV", true],
])("on a %s, the link of an unknown page opens Home", async (_, isTV) => {
  stubReactNative({ OS: "android", isTV });
  await openUnknownLink();

  await fireEvent.press(screen.getByText("not_found.go_home"));

  expect(await screen.findByText("Home tab")).toBeTruthy();
  expect(screen.queryByText("Home settings")).toBeNull();
});

// Android TV never focuses a Text, so the remote could not reach a plain Link.
test("on a TV, the way home is a button that takes the focus", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await openUnknownLink();

  const button = screen.getByRole("button", { name: "not_found.go_home" });
  expect(button.props.focusable).toBe(true);
  expect(button.props.hasTVPreferredFocus).toBe(true);
});
