import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Platform } from "react-native";
import type { ReceiverChannelState } from "@/modules/mpv-player/src/cast/Cast.types";
import { drawnOpacity } from "@/test-utils/drawnOpacity";
import { settingsAtom } from "@/utils/atoms/settings";
import { CastReceiverSettings } from "./CastReceiverSettings";

type Option = { label: string; selected?: boolean; onPress: () => void };
type NativeDouble = {
  isAvailable: () => boolean;
  getReceiverChannel: () => ReceiverChannelState | null;
} | null;

const mockUpdateSettings = jest.fn();
// The admin's settings from the plugin, a value and a lock per setting.
let mockPluginSettings:
  | { castReceiverChannel?: { locked: boolean; value: unknown } }
  | undefined;
// Read through a getter: a test swaps the module, or takes it away, after the import.
let mockNative: NativeDouble = null;

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  get CastNative() {
    return mockNative;
  },
}));
jest.mock("@/utils/atoms/settings", () => {
  const { atom, useAtomValue } = jest.requireActual("jotai");
  const settingsAtom = atom(null);
  return {
    settingsAtom,
    // The effective settings, as the hook returns them: a locked value from the admin wins over the stored one.
    useSettings: () => {
      const stored = useAtomValue(settingsAtom);
      const lock = mockPluginSettings?.castReceiverChannel;
      return {
        settings: lock?.locked
          ? { ...stored, castReceiverChannel: lock.value }
          : stored,
        updateSettings: mockUpdateSettings,
        pluginSettings: mockPluginSettings,
      };
    },
  };
});
// Each option a pressable row named after its dropdown, so a test picks one.
jest.mock("@/components/PlatformDropdown", () => {
  const { Text, TouchableOpacity, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      title,
      groups,
      disabled,
      accessibilityLabel,
    }: {
      title: string;
      groups: { options: Option[] }[];
      disabled?: boolean;
      accessibilityLabel?: string;
    }) => (
      <View>
        <View
          accessibilityLabel={accessibilityLabel}
          accessibilityState={{ disabled: disabled === true }}
        />
        {groups
          .flatMap((group) => group.options)
          .map((option) => (
            <TouchableOpacity
              key={option.label}
              accessibilityLabel={`${title} / ${option.label}${option.selected ? " (selected)" : ""}`}
              onPress={option.onPress}
            >
              <Text>{option.label}</Text>
            </TouchableOpacity>
          ))}
      </View>
    ),
  };
});

const VERSION = "home.settings.cast_receiver.version";
const STABLE = "home.settings.cast_receiver.stable";
const BETA = "home.settings.cast_receiver.beta";
const BETA_WARNING = "home.settings.cast_receiver.beta_warning";
const NEXT_LAUNCH = "home.settings.cast_receiver.applies_next_launch";
const ENDS_CAST = "home.settings.cast_receiver.ends_cast_in_progress";

// A build whose default is beta, with nothing chosen.
const castOnBeta = (): NativeDouble => ({
  isAvailable: () => true,
  getReceiverChannel: () => ({ channel: "beta", defaultChannel: "beta" }),
});
const store = getDefaultStore();

beforeEach(() => {
  mockNative = castOnBeta();
  mockPluginSettings = undefined;
  mockUpdateSettings.mockClear();
  store.set(settingsAtom as never, { castReceiverChannel: null } as never);
});
afterEach(() => jest.restoreAllMocks());

test("shows the channel in force", async () => {
  await render(<CastReceiverSettings />);
  expect(screen.getByLabelText(`${VERSION} / ${BETA} (selected)`)).toBeTruthy();
  expect(screen.getByLabelText(`${VERSION} / ${STABLE}`)).toBeTruthy();
});

test("stores the chosen channel", async () => {
  await render(<CastReceiverSettings />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText(`${VERSION} / ${STABLE}`)),
  );
  expect(mockUpdateSettings).toHaveBeenCalledWith({
    castReceiverChannel: "stable",
  });
});

// iOS reads the channel at launch only; Android switches at once, which ends a cast in progress.
test.each([
  ["ios", NEXT_LAUNCH, ENDS_CAST],
  ["android", ENDS_CAST, NEXT_LAUNCH],
] as const)(
  "warns about beta and says when a change applies on %s",
  async (os, shown, hidden) => {
    jest.replaceProperty(Platform, "OS", os);
    await render(<CastReceiverSettings />);
    expect(screen.getByText(BETA_WARNING)).toBeTruthy();
    expect(screen.getByText(shown)).toBeTruthy();
    expect(screen.queryByText(hidden)).toBeNull();
  },
);

test("renders nothing on a TV", async () => {
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
  await render(<CastReceiverSettings />);
  expect(screen.toJSON()).toBeNull();
});

test.each([
  ["the module is absent", null],
  [
    "Cast is unavailable",
    { isAvailable: () => false, getReceiverChannel: () => null },
  ],
])("renders nothing where Cast does not exist: %s", async (_name, module) => {
  mockNative = module;
  await render(<CastReceiverSettings />);
  expect(screen.toJSON()).toBeNull();
});

// As every other section: a locked setting shows the admin's value and takes no change.
test("a channel the admin locked takes no change here", async () => {
  store.set(settingsAtom as never, { castReceiverChannel: "beta" } as never);
  mockPluginSettings = {
    castReceiverChannel: { locked: true, value: "stable" },
  };
  await render(<CastReceiverSettings />);
  expect(screen.getByText("home.settings.disabled_by_admin")).toBeTruthy();
  expect(
    screen.getByLabelText(`${VERSION} / ${STABLE} (selected)`),
  ).toBeTruthy();
  await act(async () =>
    fireEvent.press(screen.getByLabelText(`${VERSION} / ${BETA}`)),
  );
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});

// The group greys everything in it: a row greyed again on its own came out at a quarter.
test("a locked channel is greyed once and still read as disabled", async () => {
  mockPluginSettings = {
    castReceiverChannel: { locked: true, value: "stable" },
  };
  await render(<CastReceiverSettings />);
  expect(drawnOpacity(screen.getByText(VERSION))).toBe(0.5);
  expect(screen.getByLabelText(VERSION).props.accessibilityState).toEqual({
    disabled: true,
  });
});
