// The red action of the two saved account sheets, with the focus on it: white
// on the darker red, the pair Colors.test.ts holds to 4.5:1.
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import { StyleSheet } from "react-native";
import TVAccountActionModalPage from "@/app/tv-account-action-modal";
import TVAccountSelectModalPage from "@/app/tv-account-select-modal";
import { Colors } from "@/constants/Colors";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvAccountActionModalAtom } from "@/utils/atoms/tvAccountActionModal";
import { tvAccountSelectModalAtom } from "@/utils/atoms/tvAccountSelectModal";
import type { SavedServer } from "@/utils/secureCredentials";
import { store } from "@/utils/store";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
}));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);

const account = {
  userId: "user-1",
  username: "alice",
  securityType: "none",
  savedAt: 0,
} as const;
const server: SavedServer = {
  address: "https://jellyfin.example.com",
  name: "Home",
  accounts: [account],
};
const noop = () => {};

type Node = ReturnType<typeof screen.getByText>;

/** The fill behind a label: the closest ancestor that has one. */
const fillBehind = (label: Node) => {
  for (let node: Node | null = label.parent; node; node = node.parent) {
    const fill = StyleSheet.flatten(node.props.style)?.backgroundColor;
    if (fill) return fill;
  }
};

const openAction = () => {
  store.set(tvAccountActionModalAtom, {
    server,
    account,
    onLogin: noop,
    onDelete: noop,
  });
  return <TVAccountActionModalPage />;
};
const openSelect = () => {
  store.set(tvAccountSelectModalAtom, {
    server,
    onAccountAction: noop,
    onAddAccount: noop,
    onDeleteServer: noop,
  });
  return <TVAccountSelectModalPage />;
};

describe("saved account sheets", () => {
  beforeEach(() => stubReactNative({ OS: "android", isTV: true }));

  test.each([
    ["account", openAction, /common\.delete|^Delete$/],
    ["server", openSelect, /server\.remove_server|^Remove server$/i],
  ])(
    "the red action of the %s sheet is readable with the focus",
    async (_, open, name) => {
      await render(<Provider store={store}>{open()}</Provider>);
      const label = await screen.findByText(name);
      expect(fillBehind(label)).toBe(Colors.dangerSubtle);

      await fireEvent(label, "focus");

      const focused = screen.getByText(name);
      expect(fillBehind(focused)).toBe(Colors.dangerDark);
      expect(StyleSheet.flatten(focused.props.style).color).toBe(Colors.white);
    },
  );
});
