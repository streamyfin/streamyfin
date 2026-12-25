import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { initReactI18next } from "react-i18next";
import { StyleSheet, Text } from "react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { rowsOf, SETTINGS_LAYOUT } from "@/utils/settings/layout";
import { SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { SettingKey } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
// settings.ts reaches native code through these two at import, and only needs them to exist.
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

// The menus are iOS's here: Android's sheet never opens.
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: () => undefined,
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
// A server without SyncPlay: its provider reaches the native players at import.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));

// An iPhone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { SettingsPage } =
  require("./SettingsPage") as typeof import("./SettingsPage");

const store = getDefaultStore();

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
});

afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const titleOf = (key: SettingKey) =>
  i18n.t((SETTINGS_REGISTRY[key] as { titleKey: string }).titleKey);
const SEGMENTS = rowsOf("segment-skip", "ios") as SettingKey[];

describe("the segment skip page", () => {
  it("draws its rows from the layout, in order", async () => {
    await render(<SettingsPage page='segment-skip' />);

    const titles = SEGMENTS.map(titleOf);
    const shown = screen
      .getAllByText(new RegExp(`^(${titles.join("|")})$`))
      .map((node) => node.props.children);
    expect(shown).toEqual(titles);
  });

  // The lock the admin puts on one segment greys that row only.
  it("greys the row the admin locked, and only that one", async () => {
    store.set(pluginSettingsAtom, {
      skipIntro: { locked: true, value: "auto" },
    } as never);
    await render(<SettingsPage page='segment-skip' />);

    const intro = within(screen.getByTestId("setting-row-skipIntro"));
    expect(intro.getByText(en.home.settings.disabled_by_admin)).toBeTruthy();
    expect(
      screen.getAllByText(en.home.settings.disabled_by_admin),
    ).toHaveLength(1);
  });

  // Stored in the app's settings, it is what the next launch reads back.
  it("keeps the choice made on another row across a relaunch", async () => {
    store.set(pluginSettingsAtom, {
      skipIntro: { locked: true, value: "auto" },
    } as never);
    await render(<SettingsPage page='segment-skip' />);

    const outro = within(screen.getByTestId("setting-row-skipOutro"));
    await fireEvent.press(
      outro.getByRole("menuitem", {
        name: en.home.settings.other.segment_skip_auto,
      }),
    );
    expect(stored().skipOutro).toBe("auto");

    // A relaunch: the settings atom starts empty and reads the storage.
    store.set(settingsAtom, null);
    await render(<SettingsPage page='segment-skip' />);
    expect(store.get(settingsAtom)?.skipOutro).toBe("auto");
  });
});

describe("any page", () => {
  const SOURCES = { playbackSpeeds: [{ value: 1, label: "1x" }] };

  // #1691: each section of the old screens carried its own margin, so the
  // space between two groups depended on which group came first.
  it("spaces every group the same", async () => {
    await render(<SettingsPage page='playback' sources={SOURCES} />);

    const groups = screen.getAllByTestId(/^settings-group-/);
    expect(groups.length).toBeGreaterThan(2);
    const styles = groups.map((group) =>
      JSON.stringify(StyleSheet.flatten(group.props.style) ?? {}),
    );
    expect(new Set(styles).size).toBe(1);
  });

  it("names a group by its title", async () => {
    await render(<SettingsPage page='playback' sources={SOURCES} />);

    expect(
      screen.getByRole("header", {
        name: en.home.settings.media_controls.media_controls_title,
      }),
    ).toBeTruthy();
  });

  // Without SyncPlay on the server its one row hides, and its group with it.
  it("leaves out a group whose rows all hide", async () => {
    await render(<SettingsPage page='playback' sources={SOURCES} />);

    expect(screen.queryByTestId("settings-group-syncplay")).toBeNull();
    expect(screen.queryByText(en.syncplay.title)).toBeNull();
  });

  it("draws a row without a setting from the piece its page gives", async () => {
    const storage = SETTINGS_LAYOUT.sections
      .flatMap((section) => section.pages)
      .find((page) => page.id === "storage");
    const pieces = Object.fromEntries(
      (storage?.groups ?? [])
        .flatMap((group) => group.rows)
        .map((row) => [row, <Text key={row}>{`piece ${row}`}</Text>]),
    );
    await render(<SettingsPage page='storage' pieces={pieces} />);

    expect(screen.getByText("piece clear-cache")).toBeTruthy();
  });

  // A page that forgets one would lose a row in silence.
  it("names a row without a setting its page did not give", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(render(<SettingsPage page='storage' />)).rejects.toThrow(
      "storage-usage",
    );
  });

  // The six profile settings need the page's one Jellyfin profile writer:
  // no page may draw one before it is wired.
  it("refuses a page that writes to the Jellyfin profile without its writer", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      render(<SettingsPage page='audio-subtitles' />),
    ).rejects.toThrow("Jellyfin profile");
  });
});

afterEach(() => jest.restoreAllMocks());
