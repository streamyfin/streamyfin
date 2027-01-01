// The player's menu on an Android phone, in the app's one sheet: only gorhom's
// sheet is stood in for.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Text } from "react-native";
import { GlobalModal } from "@/components/GlobalModal";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  reportingSheet,
  sheetClosed,
  sheetGone,
} from "@/test-utils/reportingSheet";
import { ControlsHoldProvider } from "../contexts/ControlsHoldContext";
import DropdownView from "./DropdownView";

jest.mock(
  "@gorhom/bottom-sheet",
  () => jest.requireActual("@/test-utils/reportingSheet").reportingSheetModule,
);
// The menu's button is an icon with no name of its own.
jest.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name }: { name: string }) => {
    const { Text } = jest.requireActual("react-native");
    return <Text>{name}</Text>;
  },
}));
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock("../contexts/VideoContext", () => ({
  useVideoContext: () => ({ getSessionPositionTicks: () => 0 }),
}));
jest.mock("../contexts/PlayerContext", () => ({
  usePlayerContext: () => ({ item: { Id: "item-1" } }),
}));
// The real settings atom loads the screens that edit it.
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: { subtitleSize: 1 }, pluginSettings: {} }),
}));

const PLAYER_MENU = "player.menu.playback_options";
const PAGE_MENU = "Seasons";

let leavePlayer: () => void;
let leavePage: () => void;

const App = () => {
  const [inPlayer, setInPlayer] = useState(true);
  const [onPage, setOnPage] = useState(true);
  leavePlayer = () => setInPlayer(false);
  leavePage = () => setOnPage(false);
  return (
    <GlobalModalProvider>
      {onPage && (
        <PlatformDropdown
          title={PAGE_MENU}
          accessibilityLabel='page menu'
          trigger={<Text>open</Text>}
          groups={[
            { options: [{ type: "action", label: "One", onPress: () => {} }] },
          ]}
        />
      )}
      {inPlayer && <DropdownView />}
      <GlobalModal />
    </GlobalModalProvider>
  );
};

const openPlayerMenu = async () => {
  await fireEvent.press(screen.getByText("ellipsis-horizontal"));
  expect(screen.getByText(PLAYER_MENU)).toBeTruthy();
};
const openPageMenu = async () => {
  await fireEvent.press(screen.getByLabelText("page menu"));
  expect(screen.getByText(PAGE_MENU)).toBeTruthy();
};

beforeEach(async () => {
  stubReactNative({ OS: "android", isTV: false });
  await render(<App />);
});

// A link opened over a film closes the player. Its menu belongs to the whole
// app: it stayed over the page, with the settings of a film that was gone.
test("the player's menu goes with the player", async () => {
  await openPlayerMenu();

  await act(async () => leavePlayer());
  await sheetGone();

  expect(screen.queryByText(PLAYER_MENU)).toBeNull();
});

test("the player leaves another page's menu open", async () => {
  await openPlayerMenu();
  await sheetClosed();
  await openPageMenu();

  await act(async () => leavePlayer());

  expect(reportingSheet.closing).toBe(false);
  expect(screen.getByText(PAGE_MENU)).toBeTruthy();
});

test("a menu that does not ask for it outlives the page that opened it", async () => {
  await openPageMenu();

  await act(async () => leavePage());

  expect(reportingSheet.closing).toBe(false);
  expect(screen.getByText(PAGE_MENU)).toBeTruthy();
});

// On iPhone the size panel is a sheet of the player's own, not the app's.
test("the subtitle size sheet holds the controls until it is closed", async () => {
  await screen.unmount();
  stubReactNative({ OS: "ios", isTV: false });
  const release = jest.fn();
  const hold = jest.fn(() => release);
  await render(
    <GlobalModalProvider>
      <ControlsHoldProvider value={hold}>
        <DropdownView />
      </ControlsHoldProvider>
    </GlobalModalProvider>,
  );
  expect(hold).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByText("player.menu.subtitle_scale: 1.0×"));
  expect(hold).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();

  await sheetClosed();
  expect(release).toHaveBeenCalledTimes(1);
});
