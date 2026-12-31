import type { CultureDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore, useAtomValue } from "jotai";
import { createContext } from "react";
import { initReactI18next } from "react-i18next";
import { FlatList, Keyboard, StyleSheet } from "react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { remote } from "@/test-utils/tvRemote";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import type { SettingKey } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/hooks/useTVEventHandler",
  () => jest.requireActual("@/test-utils/tvRemote").tvEventHandlerModule,
);
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
// The real one loads the native download module.
jest.mock("@/providers/JellyfinProvider", () => require("@/utils/atoms/api"));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
jest.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "de-DE" }],
}));
// A screen is focused until another one covers it.
const mockScreenFocus = createContext(true);
jest.mock("expo-router", () => {
  const { useContext, useEffect } = jest.requireActual("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useFocusEffect: (effect: React.EffectCallback) => {
      const focused = useContext(mockScreenFocus);
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
// The Jellyfin profile: its languages, about as many as a server lists.
const mockUpdateMedia = jest.fn();
const mockProfile = {
  current: {
    cultures: [] as CultureDto[],
    areCulturesPending: false,
    isReady: true,
    serverVersion: "",
  },
};
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({
    ...mockProfile.current,
    updateMediaSettings: mockUpdateMedia,
  }),
}));

stubReactNative({ OS: "ios", isTV: true });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { TVSettingsPage } =
  require("./TVSettingsPage") as typeof import("./TVSettingsPage");
const { AudioSubtitlesTVPage } =
  require("./TVVideoAudioPages") as typeof import("./TVVideoAudioPages");
const { TVSettingChoicePage } =
  require("./TVSettingChoicePage") as typeof import("./TVSettingChoicePage");
const { tvSettingChoiceAtom } =
  require("@/utils/atoms/tvSettingChoice") as typeof import("@/utils/atoms/tvSettingChoice");

const store = getDefaultStore();
const TV = en.home.settings.tv;
const ENABLED = en.home.settings.buffer.cache_yes;
const DISABLED = en.home.settings.buffer.cache_no;
const LOCKED = en.home.settings.disabled_by_admin;

const culture = (code: string, two: string, name: string): CultureDto => ({
  ThreeLetterISOLanguageName: code,
  TwoLetterISOLanguageName: two,
  DisplayName: name,
});
const FRENCH = culture("fra", "fr", "French");
const CULTURES = [
  culture("afr", "af", "Afrikaans"),
  ...Array.from({ length: 180 }, (_, index) =>
    culture(`x${index}`, `x${index}`, `Dialect ${index}`),
  ),
  culture("eng", "en", "English"),
  FRENCH,
  culture("deu", "de", "German"),
];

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
  store.set(tvSettingChoiceAtom, null);
  mockProfile.current = {
    cultures: CULTURES,
    areCulturesPending: false,
    isReady: true,
    serverVersion: "10.11.5",
  };
  mockUpdateMedia.mockImplementation((update: Partial<Settings>) =>
    store.set(settingsAtom, {
      ...(store.get(settingsAtom) as Settings),
      ...update,
    }),
  );
  appRouter.push.mockImplementation(() => undefined);
  // Going back unmounts the page of choices, which lets go of its setting.
  appRouter.back.mockImplementation(() => store.set(tvSettingChoiceAtom, null));
});

afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

/** The page, and over it the page of choices once a row opened it. */
const Screens = ({ page = <AudioSubtitlesTVPage /> }) => {
  const choosing = useAtomValue(tvSettingChoiceAtom) !== null;
  return (
    <>
      <mockScreenFocus.Provider value={!choosing}>
        {page}
      </mockScreenFocus.Provider>
      {choosing ? <TVSettingChoicePage /> : null}
    </>
  );
};
const show = (page?: React.ReactElement) => render(<Screens page={page} />);

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const keep = (update: Partial<Settings>) =>
  store.set(settingsAtom, { ...defaultValues, ...update });
const lock = (key: SettingKey, value: unknown) =>
  store.set(pluginSettingsAtom, { [key]: { locked: true, value } } as never);

const control = (key: SettingKey) => screen.getByTestId(`setting-${key}`);
const row = (key: SettingKey) =>
  within(screen.getByTestId(`setting-row-${key}`));
const focus = (key: SettingKey) => fireEvent(control(key), "focus");
const press = (key: SettingKey) => fireEvent.press(control(key));
/** The panel of the screen on top. */
const panel = () => within(screen.getAllByTestId("tv-settings-panel").at(-1)!);
const choice = (label: string, nth = 0) =>
  screen.getAllByTestId(`choice-${label}`)[nth];
const choices = () =>
  screen
    .queryAllByTestId(/^choice-/)
    .map((node) => node.props.testID.replace("choice-", ""));
const checked = () =>
  screen
    .queryAllByTestId(/^choice-/)
    .filter((node) => node.props.accessibilityState?.selected)
    .map((node) => node.props.testID.replace("choice-", ""));
const preferred = () =>
  screen
    .getByTestId("screens", { includeHiddenElements: true })
    .queryAll(
      (node) =>
        typeof node.type === "string" &&
        node.props.hasTVPreferredFocus === true,
    )
    .map((node) => node.props.testID);

const { View } = require("react-native") as typeof import("react-native");
const showForFocus = () =>
  render(
    <View testID='screens'>
      <Screens />
    </View>,
  );

describe("the audio and subtitles page", () => {
  it("shows every row of the page with its value in words", async () => {
    await show();

    expect(
      screen.queryAllByTestId(/^setting-row-(?!reset-page$)/),
    ).toHaveLength(20);
    expect(row("subtitlesOnMute").getByText(ENABLED)).toBeOnTheScreen();
    expect(row("subtitleBackground").getByText(DISABLED)).toBeOnTheScreen();
    expect(row("subtitleMode").getByText("Default")).toBeOnTheScreen();
    expect(row("subtitleSize").getByText("1")).toBeOnTheScreen();
    expect(screen.getByText("Subtitle appearance")).toBeOnTheScreen();
  });

  it("asks for the focus on its first row alone, and once", async () => {
    await showForFocus();
    expect(preferred()).toEqual(["setting-defaultAudioLanguage"]);

    await focus("defaultAudioLanguage");
    expect(preferred()).toEqual([]);
  });

  it("says on the left what the row under the focus is about", async () => {
    await show();
    await focus("subtitlesOnMute");

    expect(panel().getByText("Subtitles when muted")).toBeOnTheScreen();
    expect(
      panel().getByText(en.home.settings.subtitles.subtitles_on_mute_hint),
    ).toBeOnTheScreen();
    expect(panel().getByText(TV.hint_turn_off)).toBeOnTheScreen();
    expect(panel().getByText("Settings › Audio & subtitles")).toBeOnTheScreen();

    await press("subtitlesOnMute");
    expect(panel().getByText(TV.hint_turn_on)).toBeOnTheScreen();
    expect(stored().subtitlesOnMute).toBe(false);
  });

  it("changes a number with left and right", async () => {
    await show();
    await focus("subtitleSize");
    await remote("right");
    await remote("right");

    expect(stored().subtitleSize).toBe(1.2);
    expect(row("subtitleSize").getByText("1.2")).toBeOnTheScreen();
  });

  it("writes what belongs to the Jellyfin profile through it", async () => {
    await show();
    await press("rememberSubtitleSelections");

    expect(mockUpdateMedia).toHaveBeenCalledWith({
      rememberSubtitleSelections: !defaultValues.rememberSubtitleSelections,
    });
    expect(stored().rememberSubtitleSelections).toBeUndefined();
  });

  it("draws a page with no setting of the profile", async () => {
    await show(<TVSettingsPage page='segment-skip' />);
    expect(row("skipIntro").getByText("Ask to skip")).toBeOnTheScreen();
  });
});

describe("a setting the user changed", () => {
  const CHANGED = en.home.settings.reset.changed;
  const dotted = () =>
    screen
      .queryAllByTestId(/^setting-row-/)
      .filter((node) =>
        within(node).queryByTestId("setting-changed", {
          includeHiddenElements: true,
        }),
      )
      .map((node) => node.props.testID.replace("setting-row-", ""));

  it("has a dot in the margin, and says so to a screen reader", async () => {
    keep({ subtitleSize: 1.5 });
    await show();

    expect(dotted()).toEqual(["subtitleSize"]);
    expect(control("subtitleSize").props.accessibilityHint).toContain(CHANGED);
    expect(control("subtitleMode").props.accessibilityHint ?? "").not.toContain(
      CHANGED,
    );
    const dot = row("subtitleSize").getByTestId("setting-changed", {
      includeHiddenElements: true,
    });
    // Out of the row's flow: no text moves as it comes and goes.
    expect(StyleSheet.flatten(dot.props.style).position).toBe("absolute");
  });

  it("gets it as it changes, and loses it back at the default", async () => {
    await show();
    await focus("subtitleSize");
    await remote("right");
    expect(dotted()).toEqual(["subtitleSize"]);
    await remote("left");
    expect(dotted()).toEqual([]);
  });

  it("has none once an administrator locks it", async () => {
    keep({ subtitleSize: 1.5 });
    lock("subtitleSize", 2);
    await show();
    expect(dotted()).toEqual([]);
  });
});

// Android scrolls a focused row just into view, flush with the bottom of the
// screen, but for the length of the fade. Jest has no layout: where the row
// stops is checked with a remote.
describe("the room under the row in focus", () => {
  const lists = () =>
    screen.container.queryAll((node) => node.type === "RCTScrollView");

  it("is the one the last row has, on the page and on its choices", async () => {
    await show();
    await press("subtitleMode");

    const [page, choicesList] = lists();
    expect(lists()).toHaveLength(2);
    for (const list of [page, choicesList]) {
      const { paddingBottom } = StyleSheet.flatten(
        list.props.contentContainerStyle,
      );
      expect(paddingBottom).toBeGreaterThan(0);
      expect(list.props.fadingEdgeLength).toBe(paddingBottom);
    }
  });
});

describe("a row that cannot change", () => {
  it.each<[SettingKey, unknown, string]>([
    ["subtitlesOnMute", true, ENABLED],
    ["subtitleMode", "Always", "Always"],
    ["subtitleSize", 1.5, "1.5"],
    ["openSubtitlesApiKey", "admin-key", "••••••••"],
  ])(
    "locked, %s keeps its value, can be reached, and says why",
    async (key, value, shown) => {
      lock(key, value);
      await show();
      expect(row(key).getByText(shown)).toBeOnTheScreen();
      expect(control(key).props.focusable).not.toBe(false);
      expect(control(key).props.isTVSelectable).not.toBe(false);

      await focus(key);
      expect(panel().getByText(LOCKED)).toBeOnTheScreen();
      expect(panel().queryByText(/^(Press|Left)/)).toBeNull();

      await press(key);
      await remote("left", "right");
      expect(stored()).toEqual({});
      expect(appRouter.push).not.toHaveBeenCalled();
      expect(screen.queryByTestId(`setting-${key}-field`)).toBeNull();
      expect(screen.queryByText("admin-key")).toBeNull();
    },
  );

  it("greyed by another setting, says which one", async () => {
    await show();
    await focus("subtitleBackgroundOpacity");

    expect(
      panel().getByText(
        en.home.settings.disabled_reasons.subtitle_background_off,
      ),
    ).toBeOnTheScreen();
    await remote("right");
    expect(stored()).toEqual({});
  });

  it("waits for the server's languages, and says so", async () => {
    mockProfile.current = {
      cultures: [],
      areCulturesPending: true,
      isReady: false,
      serverVersion: "",
    };
    await show();
    await focus("defaultSubtitleLanguage");

    expect(panel().getByText(TV.waiting)).toBeOnTheScreen();
    await press("defaultSubtitleLanguage");
    expect(appRouter.push).not.toHaveBeenCalled();
  });

  // "None" needs no language, and the write no server version.
  it.each([
    ["with the server's version still to come", CULTURES],
    ["with the languages refused by the server", []],
  ])("opens the subtitles' language %s", async (_, cultures) => {
    mockProfile.current = {
      cultures,
      areCulturesPending: false,
      isReady: false,
      serverVersion: "",
    };
    await show();
    await press("defaultAudioLanguage");
    expect(appRouter.push).not.toHaveBeenCalled();
    await press("defaultSubtitleLanguage");
    expect(appRouter.push).toHaveBeenCalledTimes(1);
  });
});

describe("the page of choices", () => {
  it("opens on the value in use, checked, the one element that asks for the focus", async () => {
    keep({ subtitleMode: "Always" as Settings["subtitleMode"] });
    await showForFocus();
    await focus("defaultAudioLanguage");
    await press("subtitleMode");

    expect(appRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(tv-settings)/setting-choice",
    );
    expect(choices()).toEqual([
      "Default",
      "Smart",
      "Always",
      "Only forced",
      "None",
    ]);
    expect(checked()).toEqual(["Always"]);
    expect(preferred()).toEqual(["choice-Always"]);
    expect(panel().getByText("Subtitle mode")).toBeOnTheScreen();
  });

  // The row takes the focus as it mounts, and a list longer than the screen
  // stayed at its top, the focus out of sight.
  it("opens with the value in use in sight", async () => {
    const scrollToIndex = jest
      .spyOn(FlatList.prototype, "scrollToIndex")
      .mockImplementation(() => undefined);
    keep({ subtitleMode: "Always" as Settings["subtitleMode"] });
    await showForFocus();
    await press("subtitleMode");
    const drawn = () =>
      fireEvent(choice("Always"), "contentSizeChange", 800, 3000);

    await drawn();
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 2 }),
    );
    // Once: what grows later does not take the list from the viewer.
    await drawn();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    scrollToIndex.mockRestore();
  });

  it("sets a single choice, and goes back to the row it came from", async () => {
    await show();
    await press("audioTranscodeMode");
    await fireEvent.press(choice("Force stereo"));

    expect(stored().audioTranscodeMode).toBe("stereo");
    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(choices()).toEqual([]);
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(mockRequestTVFocus.mock.calls[0][0].props.testID).toBe(
      "setting-audioTranscodeMode",
    );
    expect(row("audioTranscodeMode").getByText("Force stereo")).toBeTruthy();
  });

  it("closes once when Android sends the press twice", async () => {
    await show();
    await press("audioTranscodeMode");
    const pressed = choice("Force stereo");
    await act(async () => {
      void fireEvent.press(pressed);
      void fireEvent.press(pressed);
    });
    expect(appRouter.back).toHaveBeenCalledTimes(1);
  });

  it("lists the values of a number, on the one in use", async () => {
    await showForFocus();
    await focus("defaultAudioLanguage");
    await press("subtitleMarginY");

    expect(checked()).toEqual(["25"]);
    expect(preferred()).toEqual(["choice-25"]);
    await fireEvent.press(choice("30"));
    expect(stored().subtitleMarginY).toBe(30);
  });

  it("starts the languages with the one in use and the likely ones", async () => {
    mockProfile.current.serverVersion = "12.4.0";
    keep({ defaultAudioLanguage: FRENCH });
    await showForFocus();
    await focus("defaultAudioLanguage");
    await press("defaultAudioLanguage");

    expect(screen.getByText("Suggestions")).toBeOnTheScreen();
    expect(screen.getByText(TV.all_languages)).toBeOnTheScreen();
    expect(choices().slice(0, 8)).toEqual([
      "French",
      "Original language",
      "German",
      "English",
      "None",
      // Then all of them, from the start.
      "None",
      "Original language",
      "Afrikaans",
    ]);
    expect(preferred()).toEqual(["choice-French"]);

    await fireEvent.press(choice("German"));
    expect(mockUpdateMedia).toHaveBeenCalledWith({
      defaultAudioLanguage: expect.objectContaining({
        ThreeLetterISOLanguageName: "deu",
      }),
    });
  });

  // The page still shows while it slides away.
  it("keeps its order once a choice is made", async () => {
    appRouter.back.mockImplementation(() => undefined);
    keep({ defaultSubtitleLanguage: FRENCH, subtitleMarginY: 23 });
    await show();
    await press("defaultSubtitleLanguage");
    const languages = choices();
    await fireEvent.press(choice("German"));
    expect(checked()).toContain("German");
    expect(choices()).toEqual(languages);

    await act(async () => store.set(tvSettingChoiceAtom, null));
    await press("subtitleMarginY");
    expect(checked()).toEqual(["23"]);
    const margins = choices();
    await fireEvent.press(choice("30"));
    expect(checked()).toEqual(["30"]);
    expect(choices()).toEqual(margins);
  });

  it("checks none when no language is stored", async () => {
    keep({ defaultSubtitleLanguage: undefined });
    await showForFocus();
    await focus("defaultAudioLanguage");
    await press("defaultSubtitleLanguage");

    expect(choices()[0]).toBe("None");
    expect(checked()).toEqual(["None", "None"]);
    expect(preferred()).toEqual(["choice-None"]);
  });

  it("stays open for several choices, each checked as it is pressed", async () => {
    await show(
      <TVSettingsPage
        page='interface'
        sources={{
          appLanguages: [{ value: undefined, label: "System" }],
          libraries: [
            { value: "lib-movies", label: "Movies" },
            { value: "lib-shows", label: "Shows" },
          ],
        }}
      />,
    );
    await press("hiddenLibraries");
    expect(checked()).toEqual([]);

    await fireEvent.press(choice("Shows"));
    await fireEvent.press(choice("Movies"));
    expect(checked()).toEqual(["Movies", "Shows"]);
    await fireEvent.press(choice("Shows"));
    expect(checked()).toEqual(["Movies"]);
    expect(stored().hiddenLibraries).toEqual(["lib-movies"]);
    expect(appRouter.back).not.toHaveBeenCalled();
  });

  it("writes nothing once an administrator locks the setting", async () => {
    await show();
    await press("audioTranscodeMode");
    await act(async () => lock("audioTranscodeMode", "auto"));
    expect(panel().getByText(LOCKED)).toBeOnTheScreen();

    await fireEvent.press(choice("Force stereo"));
    expect(stored()).toEqual({});
    // Its press does nothing, and the panel says why.
    expect(appRouter.back).not.toHaveBeenCalled();
    expect(panel().getByText(LOCKED)).toBeOnTheScreen();

    // Unlocked while the page is still open, the same press works.
    await act(async () => store.set(pluginSettingsAtom, undefined));
    await fireEvent.press(choice("Force stereo"));
    expect(stored().audioTranscodeMode).toBe("stereo");
    expect(appRouter.back).toHaveBeenCalledTimes(1);
  });

  it("checks nothing more once an administrator locks several choices", async () => {
    await show(
      <TVSettingsPage
        page='interface'
        sources={{
          appLanguages: [{ value: undefined, label: "System" }],
          libraries: [{ value: "lib-movies", label: "Movies" }],
        }}
      />,
    );
    await press("hiddenLibraries");
    await act(async () => lock("hiddenLibraries", []));

    await fireEvent.press(choice("Movies"));
    expect(checked()).toEqual([]);
    expect(stored()).toEqual({});
    expect(appRouter.back).not.toHaveBeenCalled();
  });
});

describe("a text", () => {
  const field = () => screen.getByTestId("setting-openSubtitlesApiKey-field");

  it("is masked when it is a secret, on the row and in its field", async () => {
    keep({ openSubtitlesApiKey: "my-own-key" });
    await show();

    expect(row("openSubtitlesApiKey").getByText("••••••••")).toBeTruthy();
    expect(screen.queryByText("my-own-key")).toBeNull();
    expect(
      JSON.stringify(control("openSubtitlesApiKey").props.accessibilityValue),
    ).not.toContain("my-own-key");
    await press("openSubtitlesApiKey");
    expect(field().props.secureTextEntry).toBe(true);
  });

  it("is typed with the system's keyboard, and written at its end", async () => {
    await show();
    await focus("openSubtitlesApiKey");
    expect(panel().getByText(TV.hint_keyboard)).toBeOnTheScreen();
    expect(panel().getByText(TV.phone_keyboard_apple)).toBeOnTheScreen();
    expect(
      screen.queryByTestId("setting-openSubtitlesApiKey-field"),
    ).toBeNull();

    await press("openSubtitlesApiKey");
    expect(field().props.autoFocus).toBe(true);
    await fireEvent.changeText(field(), "typed");
    expect(stored()).toEqual({});

    await fireEvent(field(), "endEditing");
    expect(stored().openSubtitlesApiKey).toBe("typed");
    expect(
      screen.queryByTestId("setting-openSubtitlesApiKey-field"),
    ).toBeNull();
    expect(mockRequestTVFocus.mock.calls.at(-1)?.[0].props.testID).toBe(
      "setting-openSubtitlesApiKey",
    );
  });

  // Android gives the focus of a field that lets go to the first row in sight.
  it("hands the focus to its row before the keyboard of Android TV closes", async () => {
    stubReactNative({ OS: "android", isTV: true });
    const order: string[] = [];
    const dismiss = jest
      .spyOn(Keyboard, "dismiss")
      .mockImplementation(() => void order.push("keyboard"));
    await show();
    await press("openSubtitlesApiKey");
    expect(field().props.submitBehavior).toBe("submit");
    mockRequestTVFocus.mockImplementationOnce((view) =>
      order.push(view.props.testID),
    );
    await fireEvent(field(), "submitEditing");
    expect(order).toEqual(["setting-openSubtitlesApiKey", "keyboard"]);
    dismiss.mockRestore();
  });

  // Android ends the editing and hides the keyboard, then the field goes.
  it("is written once, however many ways its end comes", async () => {
    await show();
    await press("openSubtitlesApiKey");
    await fireEvent.changeText(field(), "typed");
    const written = jest.fn();
    const stop = store.sub(settingsAtom, written);
    const typedIn = field();
    await act(async () => {
      void fireEvent(typedIn, "endEditing");
      void fireEvent(typedIn, "endEditing");
    });
    stop();
    expect(written).toHaveBeenCalledTimes(1);
  });

  it("drops what is being typed when a lock comes", async () => {
    await show();
    await press("openSubtitlesApiKey");
    await fireEvent.changeText(field(), "typed");
    await act(async () => lock("openSubtitlesApiKey", "admin-key"));

    expect(
      screen.queryByTestId("setting-openSubtitlesApiKey-field"),
    ).toBeNull();
    expect(stored()).toEqual({});
  });
});
