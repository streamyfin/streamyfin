// Spec for app/(auth)/(tabs)/(...)/livetv/_layout.tsx. It lives here because
// Expo Router turns every file under app/ into a route.
import { render, screen } from "@testing-library/react-native";
import Layout from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/livetv/_layout";
import { englishText } from "@/test-utils/englishCatalogue";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  Stack: { Screen: () => null },
  Slot: () => null,
}));
// The real tabs name a tab after its route when it has no title.
jest.mock("expo-router/js-top-tabs", () => {
  const { Text, View } = jest.requireActual("react-native");
  const Tabs = ({
    children,
    screenOptions,
  }: {
    children: React.ReactNode;
    screenOptions: { tabBarItemStyle: object };
  }) => (
    <View testID='tab-item' style={screenOptions.tabBarItemStyle}>
      {children}
    </View>
  );
  Tabs.Screen = ({
    name,
    options,
  }: {
    name: string;
    options?: { title?: string };
  }) => <Text testID={`tab-${name}`}>{options?.title ?? name}</Text>;
  return { __esModule: true, default: Tabs };
});

test.each(["programs", "guide", "channels", "recordings"])(
  "the %s tab shows a translated name and keeps its route",
  async (route) => {
    await render(<Layout />);
    const key = `live_tv.tabs.${route}`;

    expect(screen.getByTestId(`tab-${route}`)).toHaveTextContent(key);
    expect(englishText(key)).toBeTruthy();
  },
);

// "Enregistrements" does not fit in 100: a fixed width broke it before its last letter.
test("a tab grows with a long name and never gets narrower than before", async () => {
  await render(<Layout />);
  expect(screen.getByTestId("tab-item")).toHaveStyle({
    width: "auto",
    minWidth: 100,
  });
});
