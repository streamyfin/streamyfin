import { act, render } from "@testing-library/react-native";
import { atom, createStore, Provider } from "jotai";
import { createElement } from "react";
import { stubReactNative } from "@/test-utils/reactNative";
import { userAtom } from "@/utils/atoms/api";

// The real tabs layout, around stand-in navigators: the route it leaves to.
const mockReplace = jest.fn();
let mockTab = "(tv-watchlists)";
jest.mock("@/hooks/useAppRouter", () => {
  const router = { replace: (route: string) => mockReplace(route) };
  return { __esModule: true, default: () => router };
});
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  Redirect: () => null,
  Stack: () => null,
  useSegments: () => ["(auth)", "(tabs)", mockTab],
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock("@/components/tv/TVNavBar", () => ({ TVNavBar: () => null }));
// No library has a tab of its own on a TV. Spec: hooks/useTabBarLibrary.test.tsx.
jest.mock("@/hooks/useTabBarLibrary", () => ({
  useTabBarLibrary: () => null,
}));
jest.mock("@/utils/atoms/settings", () => ({
  effectiveSettingsAtom: jest.requireActual("jotai").atom({}),
  pluginSettlingAtom: jest.requireActual("jotai").atom(false),
}));
jest.mock("expo-router/native-tabs", () => {
  const Trigger = () => null;
  Trigger.Label = () => null;
  Trigger.Icon = () => null;
  const NativeTabs = () => null;
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

const WITH_ADDRESS = { streamyStatsServerUrl: "https://stats.example" };

const show = async () => {
  const { effectiveSettingsAtom } = require("@/utils/atoms/settings") as {
    effectiveSettingsAtom: ReturnType<typeof atom<object>>;
  };
  const store = createStore();
  store.set(effectiveSettingsAtom, WITH_ADDRESS);
  // Signed out, the layout mounts no tab at all.
  store.set(userAtom, { Id: "user-1" });
  const TabsLayout = jest.requireActual("@/app/(auth)/(tabs)/_layout").default;
  await render(createElement(Provider, { store }, createElement(TabsLayout)));
  return {
    removeAddress: () => act(async () => store.set(effectiveSettingsAtom, {})),
  };
};

beforeEach(() => {
  mockReplace.mockClear();
  mockTab = "(tv-watchlists)";
});

describe.each([
  ["Apple TV", "ios"],
  ["Android TV", "android"],
] as const)("the tabs on %s", (_name, OS) => {
  beforeEach(() => stubReactNative({ OS, isTV: true }));

  // Expo Router draws no tabs at all while the one on screen is hidden: a
  // black screen on Apple TV.
  it("go home when Watchlists leaves while it is open", async () => {
    const { removeAddress } = await show();
    expect(mockReplace).not.toHaveBeenCalled();
    await removeAddress();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/(auth)/(tabs)/(home)");
  });

  it("stay where they are when it leaves while another one is open", async () => {
    mockTab = "(tv-settings)";
    const { removeAddress } = await show();
    await removeAddress();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
