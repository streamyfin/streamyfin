import { disabled } from "@expo/ui/swift-ui/modifiers";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import type React from "react";
import { initReactI18next } from "react-i18next";
import { Dimensions, Platform, StyleSheet } from "react-native";
import { drawnOpacity } from "@/test-utils/drawnOpacity";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { renderedMenuModifiers } from "@/test-utils/swiftUi";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { SettingKey } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
// settings.ts reaches native code through these two at import, and only needs them to exist.
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
// The icons of a row, found by name, with what decides their size.
jest.mock("@expo/vector-icons", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    Ionicons: ({
      name,
      ...props
    }: {
      name: string;
      size: number;
      allowFontScaling?: boolean;
    }) => <Text testID={`icon-${name}`} {...props} />,
  };
});
// Android's dropdown opens a sheet through the global modal: the spec keeps
// what it was handed, the way the sheet holds it while it is open.
const mockSheets: React.ReactElement[] = [];
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: (content: React.ReactElement) => mockSheets.push(content),
    hideModal: () => undefined,
    isVisible: true,
  }),
}));

// An iPhone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { SettingRowView } =
  require("./SettingRowView") as typeof import("./SettingRowView");
const { LinkRow } = require("./LinkRow") as typeof import("./LinkRow");
const { ActionRow } = require("./ActionRow") as typeof import("./ActionRow");
const { SettingsGroup } =
  require("./SettingsGroup") as typeof import("./SettingsGroup");

const store = getDefaultStore();
const updateMediaSettings = jest.fn();
const ENV = { syncPlay: true, serverVersion: "10.11.5", updateMediaSettings };
const SOURCES = {
  playbackSpeeds: [
    { value: 1, label: "1x" },
    { value: 1.5, label: "1.5x" },
  ],
};

// French stands for a Crowdin catalogue: a text written in the code would
// read the same in both languages.
beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: {
      en: { translation: en },
      fr: {
        translation: {
          home: {
            settings: { disabled_by_admin: "Géré par l'administrateur" },
          },
        },
      },
    },
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  mockSheets.length = 0;
  store.set(settingsAtom, {
    ...defaultValues,
    seerrServerUrl: "https://seerr.test",
  });
  store.set(pluginSettingsAtom, undefined);
});

afterEach(async () => {
  jest.restoreAllMocks();
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
  await act(() => i18n.changeLanguage("en"));
});

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const titleOf = (key: SettingKey) =>
  i18n.t((SETTINGS_REGISTRY[key] as { titleKey: string }).titleKey);
const lock = (key: SettingKey, value: unknown) =>
  store.set(pluginSettingsAtom, {
    [key]: { locked: true, value },
  } as never);
const renderRow = (key: SettingKey) =>
  render(<SettingRowView settingKey={key} env={ENV} sources={SOURCES} />);

type Kind = "switch" | "select" | "stepper" | "text" | "multiselect";
const KINDS: readonly [Kind, SettingKey][] = [
  ["switch", "autoPlayNextEpisode"],
  ["select", "skipIntro"],
  ["stepper", "forwardSkipTime"],
  ["text", "seerrServerUrl"],
  ["multiselect", "hiddenHomeHeroSections"],
];

// The switch is hidden from screen readers: its row speaks for it.
const switchOf = (key: SettingKey) =>
  screen.getByTestId(`setting-${key}-switch`, { includeHiddenElements: true });

/** Tries every way a finger has to change the row; returns once each was tried. */
const tryToChange = async (kind: Kind, key: SettingKey) => {
  switch (kind) {
    case "switch":
      await fireEvent.press(screen.getByTestId(`setting-${key}`));
      await fireEvent(switchOf(key), "valueChange", false);
      return;
    case "select":
    case "multiselect":
      for (const item of screen.queryAllByRole("menuitem")) {
        await fireEvent.press(item);
      }
      return;
    case "stepper":
      await fireEvent.press(screen.getByTestId(`setting-${key}-increase`));
      await fireEvent.press(screen.getByTestId(`setting-${key}-decrease`));
      return;
    case "text": {
      const field = screen.getByTestId(`setting-${key}`);
      await fireEvent.changeText(field, "https://elsewhere.test");
      await fireEvent(field, "endEditing");
    }
  }
};

describe("a row draws what the model says", () => {
  it.each<[Kind, SettingKey, string]>([
    ["switch", "autoPlayNextEpisode", ""],
    ["select", "skipIntro", "Ask to skip"],
    ["select", "defaultPlaybackSpeed", "1x"],
    ["stepper", "forwardSkipTime", "30 s"],
    ["text", "seerrServerUrl", "https://seerr.test"],
    ["multiselect", "hiddenHomeHeroSections", "None"],
  ])(
    "shows the %s row of %s with its title and value",
    async (_kind, key, value) => {
      await renderRow(key);

      expect(screen.getByText(titleOf(key))).toBeTruthy();
      if (key === "seerrServerUrl") {
        expect(screen.getByDisplayValue(value)).toBeTruthy();
      } else if (value) {
        expect(screen.getAllByText(value).length).toBeGreaterThan(0);
      }
      expect(screen.queryByText(en.home.settings.disabled_by_admin)).toBeNull();
    },
  );

  it("shows why a row waits on another setting", async () => {
    store.set(settingsAtom, { ...defaultValues, autoPlayNextEpisode: false });
    await renderRow("stillWatchingPreset");

    expect(
      screen.getByText(en.home.settings.disabled_reasons.autoplay_off),
    ).toBeTruthy();
  });

  it("draws nothing for a row the model hides", async () => {
    await render(
      <SettingRowView
        settingKey='syncPlayIgnoreWait'
        env={{ ...ENV, syncPlay: false }}
      />,
    );

    expect(screen.toJSON()).toBeNull();
  });
});

describe("a locked row", () => {
  it.each(KINDS)(
    "shows the %s row of %s as the admin's, translated",
    async (_kind, key) => {
      lock(key, defaultValues[key]);
      await act(() => i18n.changeLanguage("fr"));
      await renderRow(key);

      expect(screen.getByText("Géré par l'administrateur")).toBeTruthy();
      expect(screen.queryByText("Disabled by admin")).toBeNull();
    },
  );

  it.each(KINDS)("keeps the %s row of %s closed", async (kind, key) => {
    lock(key, defaultValues[key]);
    await renderRow(key);

    await tryToChange(kind, key);

    expect(stored()[key]).toBeUndefined();
    expect(store.get(settingsAtom)?.[key]).toEqual(
      key === "seerrServerUrl" ? "https://seerr.test" : defaultValues[key],
    );
  });

  // pointerEvents on the Switch itself does not hold on Android: the native
  // control takes the tap (.claude/learned-facts/switch-pointerevents-ignored.md).
  it("keeps a locked switch still on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    lock("autoPlayNextEpisode", true);
    await renderRow("autoPlayNextEpisode");

    await tryToChange("switch", "autoPlayNextEpisode");

    expect(stored().autoPlayNextEpisode).toBeUndefined();
    // Android's native switch takes `enabled`.
    expect(switchOf("autoPlayNextEpisode").props.enabled).toBe(false);
  });

  it("opens no menu on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    lock("skipIntro", "ask");
    await renderRow("skipIntro");

    await fireEvent.press(screen.getByLabelText(titleOf("skipIntro")));

    expect(mockSheets).toEqual([]);
  });

  it("dims the menu on iOS", async () => {
    lock("skipIntro", "ask");
    await renderRow("skipIntro");

    expect(renderedMenuModifiers(screen).flat()).toContainEqual(disabled(true));
  });

  it("opens no keyboard", async () => {
    lock("seerrServerUrl", "https://seerr.test");
    await renderRow("seerrServerUrl");

    expect(screen.getByTestId("setting-seerrServerUrl").props.editable).toBe(
      false,
    );
  });

  // The plugin answers after the first readers: a sheet opened before the lock
  // landed still holds the handlers of that render.
  it.each<[Kind, SettingKey, string]>([
    ["select", "skipIntro", en.home.settings.other.segment_skip_auto],
    ["multiselect", "hiddenHomeHeroSections", en.home.next_up],
  ])(
    "writes nothing from a %s sheet left open when the lock lands",
    async (_kind, key, option) => {
      jest.replaceProperty(Platform, "OS", "android");
      await renderRow(key);
      await fireEvent.press(screen.getByLabelText(titleOf(key)));
      expect(mockSheets).toHaveLength(1);

      await act(async () => lock(key, defaultValues[key]));
      await render(mockSheets[0]);
      await fireEvent.press(screen.getByText(option));

      expect(stored()[key]).toBeUndefined();
    },
  );
});

describe("a row's writes", () => {
  it.each<[Kind, SettingKey, unknown]>([
    ["switch", "autoPlayNextEpisode", false],
    ["stepper", "forwardSkipTime", 35],
    ["text", "seerrServerUrl", "https://elsewhere.test"],
  ])("writes the %s row of %s", async (kind, key, value) => {
    await renderRow(key);

    if (kind === "stepper") {
      await fireEvent.press(screen.getByTestId(`setting-${key}-increase`));
    } else if (kind === "switch") {
      await fireEvent.press(screen.getByTestId(`setting-${key}`));
    } else {
      await tryToChange(kind, key);
    }

    expect(stored()[key]).toEqual(value);
  });

  it("writes the choice picked in a menu", async () => {
    await renderRow("skipIntro");

    await fireEvent.press(screen.getByRole("menuitem", { name: "Skip" }));

    expect(stored().skipIntro).toBe("auto");
  });

  it("adds and removes a choice of a multiple select", async () => {
    await renderRow("hiddenHomeHeroSections");

    await fireEvent.press(
      screen.getByRole("menuitem", { name: en.home.next_up }),
    );
    expect(stored().hiddenHomeHeroSections).toEqual(["nextUp"]);

    await fireEvent.press(
      screen.getByRole("menuitem", { name: en.home.next_up }),
    );
    expect(stored().hiddenHomeHeroSections).toEqual([]);
  });

  // Android's sheet stays open after a choice: the second one made there must
  // not drop the first.
  it("keeps both choices made in one open sheet on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    await renderRow("hiddenHomeHeroSections");
    await fireEvent.press(
      screen.getByLabelText(titleOf("hiddenHomeHeroSections")),
    );

    await render(mockSheets[0]);
    await fireEvent.press(screen.getByText(en.home.next_up));
    await fireEvent.press(screen.getByText(en.home.continue_watching));

    expect(stored().hiddenHomeHeroSections).toEqual([
      "nextUp",
      "continueWatching",
    ]);
  });

  // 1.1 + 0.1 is 1.2000000000000002.
  it("writes a decimal step without the noise of the addition", async () => {
    store.set(settingsAtom, { ...defaultValues, subtitleSize: 1.1 });
    await renderRow("subtitleSize");

    await fireEvent.press(screen.getByTestId("setting-subtitleSize-increase"));

    expect(stored().subtitleSize).toBe(1.2);
  });

  // A value an older build stored, above today's bounds, steps back inside them.
  it("steps a value stored out of bounds back inside them", async () => {
    store.set(settingsAtom, { ...defaultValues, forwardSkipTime: 75 });
    await renderRow("forwardSkipTime");

    expect(screen.getByText("75 s")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("setting-forwardSkipTime-decrease"),
    );

    expect(stored().forwardSkipTime).toBe(60);
  });

  // The row greys its control already: the buttons greyed again came out at a fifth.
  it("greys the buttons of a locked stepper once, and keeps them off", async () => {
    lock("forwardSkipTime", 60);
    await renderRow("forwardSkipTime");

    for (const side of ["decrease", "increase"]) {
      const button = screen.getByTestId(`setting-forwardSkipTime-${side}`);
      expect(drawnOpacity(button)).toBe(0.5);
      expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    }
  });

  it("greys only the button at its bound on an open stepper", async () => {
    store.set(settingsAtom, { ...defaultValues, forwardSkipTime: 60 });
    await renderRow("forwardSkipTime");

    const opacityOf = (side: string) =>
      drawnOpacity(screen.getByTestId(`setting-forwardSkipTime-${side}`));
    expect(opacityOf("increase")).toBe(0.4);
    expect(opacityOf("decrease")).toBe(1);
  });
});

describe("a text field", () => {
  const KEY = "seerrServerUrl";
  const field = () => screen.getByTestId(`setting-${KEY}`);
  const setElsewhere = (value: string) =>
    act(async () =>
      store.set(settingsAtom, { ...defaultValues, [KEY]: value }),
    );

  it("writes nothing when it is entered and left without typing", async () => {
    await renderRow(KEY);
    await fireEvent(field(), "focus");
    await setElsewhere("https://newer.test");

    expect(field().props.value).toBe("https://newer.test");
    await fireEvent(field(), "endEditing");

    expect(stored()[KEY]).toBeUndefined();
    expect(field().props.value).toBe("https://newer.test");
  });

  it("keeps what is being typed when the value changes elsewhere", async () => {
    await renderRow(KEY);
    await fireEvent(field(), "focus");
    await fireEvent.changeText(field(), "https://typed.test");
    await setElsewhere("https://newer.test");

    expect(field().props.value).toBe("https://typed.test");
    await fireEvent(field(), "endEditing");

    expect(stored()[KEY]).toBe("https://typed.test");
  });

  it("follows the value again once what was typed is written", async () => {
    await renderRow(KEY);
    await fireEvent(field(), "focus");
    await fireEvent.changeText(field(), "https://typed.test");
    await fireEvent(field(), "endEditing");
    await setElsewhere("https://newer.test");

    expect(field().props.value).toBe("https://newer.test");
  });

  it("forgets what was typed once a lock lands, even lifted since", async () => {
    await renderRow(KEY);
    await fireEvent(field(), "focus");
    await fireEvent.changeText(field(), "https://typed.test");
    await act(async () => lock(KEY, "https://admin.test"));
    await act(async () => store.set(pluginSettingsAtom, undefined));

    expect(field().props.value).toBe("https://seerr.test");
    await fireEvent(field(), "endEditing");

    expect(stored()[KEY]).toBeUndefined();
  });
});

describe("a secret", () => {
  beforeEach(() =>
    store.set(settingsAtom, {
      ...defaultValues,
      openSubtitlesApiKey: "s3cret-key",
    }),
  );

  it("never shows its value", async () => {
    await renderRow("openSubtitlesApiKey");
    const field = screen.getByTestId("setting-openSubtitlesApiKey");

    expect(field.props.secureTextEntry).toBe(true);
    expect(screen.queryByText("s3cret-key")).toBeNull();
    expect(
      JSON.stringify(field.props.accessibilityValue ?? null),
    ).not.toContain("s3cret-key");
  });
});

describe("what a screen reader hears", () => {
  beforeEach(() => jest.replaceProperty(Platform, "OS", "android"));

  it.each<[Kind, SettingKey, string | undefined, string | undefined]>([
    ["switch", "autoPlayNextEpisode", "switch", undefined],
    ["select", "skipIntro", "button", "Ask to skip"],
    ["stepper", "forwardSkipTime", "adjustable", "30 s"],
    ["text", "seerrServerUrl", undefined, "https://seerr.test"],
    ["multiselect", "hiddenHomeHeroSections", "button", "None"],
  ])(
    "names the %s row of %s, its role, value and state",
    async (_kind, key, role, value) => {
      await renderRow(key);
      const control = screen.getByLabelText(titleOf(key));

      expect(control.props.accessibilityRole).toBe(role);
      // A text field reads its own value out.
      if (key === "seerrServerUrl") expect(control.props.value).toBe(value);
      else if (value !== undefined) {
        expect(control.props.accessibilityValue).toMatchObject({ text: value });
      }
      if (key === "autoPlayNextEpisode") {
        expect(control.props.accessibilityState).toMatchObject({
          checked: true,
        });
      }
    },
  );

  it.each(KINDS)("says the %s row of %s is the admin's", async (_kind, key) => {
    lock(key, defaultValues[key]);
    await renderRow(key);
    const control = screen.getByLabelText(titleOf(key));

    expect(control.props.accessibilityState).toMatchObject({ disabled: true });
    // Said with the control, or read next to it.
    expect(
      control.props.accessibilityHint === en.home.settings.disabled_by_admin ||
        screen.queryAllByText(en.home.settings.disabled_by_admin).length > 0,
    ).toBe(true);
  });
});

type HostNode = ReturnType<typeof screen.getByTestId>;

/**
 * The test ids Android's Tab key stops on: every focusable view and every
 * native switch, but nothing under a view whose descendants are blocked
 * (`tvFocusable` false, ReactViewManager.setTvFocusable).
 */
const tabStops = (node: HostNode): string[] => {
  const { focusable, testID = "" } = node.props;
  const own = focusable === true || testID.endsWith("-switch") ? [testID] : [];
  if (node.props.tvFocusable === false) return own;
  return node.children.reduce<string[]>(
    (stops, child) =>
      typeof child === "string" ? stops : stops.concat(tabStops(child)),
    own,
  );
};

it("stops the keyboard once on a free switch row on Android", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await renderRow("autoPlayNextEpisode");

  expect(
    tabStops(screen.getByTestId("setting-row-autoPlayNextEpisode")),
  ).toEqual(["setting-autoPlayNextEpisode"]);
});

it("keeps the mention inside its row", async () => {
  lock("skipIntro", "ask");
  await renderRow("skipIntro");

  expect(
    within(screen.getByTestId("setting-row-skipIntro")).getByText(
      en.home.settings.disabled_by_admin,
    ),
  ).toBeTruthy();
});

// Jest has no layout: the widths are measured, and the styles the row draws say
// whether they fit. In French the value took two lines, with room for one.
describe("beside its title, on a 390 pt phone", () => {
  const CARD_WIDTH = 390 - 2 * 16;
  // "Demander avant de passer", 14 pt in the iPhone's system font.
  const VALUE_WIDTH = 173;
  const jestWindow = Dimensions.get("window");
  // Jest's own window has the text at twice its size, which stacks the row.
  beforeEach(() =>
    Dimensions.set({ window: { ...jestWindow, width: 390, fontScale: 1 } }),
  );
  afterEach(() => Dimensions.set({ window: jestWindow }));

  it.each<[string, string, () => Promise<unknown>]>([
    ["select", "chevron-expand-sharp", () => renderRow("skipIntro")],
    [
      "multiselect",
      "chevron-expand-sharp",
      () => renderRow("hiddenHomeHeroSections"),
    ],
    [
      "link",
      "chevron-forward",
      () => render(<LinkRow id='l' title='Logs' value='12' href='/settings' />),
    ],
  ])(
    "keeps the value of a %s row on one line",
    async (_kind, name, renderIt) => {
      await renderIt();
      const [chevron] = screen.getAllByTestId(`icon-${name}`, {
        includeHiddenElements: true,
      });
      const control = StyleSheet.flatten(chevron.parent?.props.style);
      let side = chevron.parent;
      while (side && StyleSheet.flatten(side.props.style)?.maxWidth !== "60%")
        side = side.parent;
      const row = StyleSheet.flatten(side?.parent?.props.style);

      const room = (CARD_WIDTH - 2 * row.paddingHorizontal) * 0.6;
      const wanted =
        (control.paddingLeft ?? 0) +
        VALUE_WIDTH +
        control.gap +
        chevron.props.size;
      // A whole point to spare: the layout rounds to the pixel.
      expect(wanted).toBeLessThanOrEqual(room - 1);
    },
  );

  it("leaves a menu with a short value wide enough to tap", async () => {
    await renderRow("skipIntro");
    const [chevron] = screen.getAllByTestId("icon-chevron-expand-sharp", {
      includeHiddenElements: true,
    });

    expect(StyleSheet.flatten(chevron.parent?.props.style)).toMatchObject({
      minWidth: 44,
      justifyContent: "flex-end",
    });
  });
});

describe("at the largest text size of the system", () => {
  // Hidden elements too: on iOS an unseen copy of the trigger sizes the menu.
  const icons = (name: string) =>
    screen.getAllByTestId(`icon-${name}`, { includeHiddenElements: true });

  // The icon font leaves the system's text size out unless told otherwise: the
  // lock stayed at 12 pt next to a mention three times as large.
  it("grows the lock with the mention next to it", async () => {
    lock("skipIntro", "ask");
    await renderRow("skipIntro");
    const [padlock] = icons("lock-closed");
    const mention = screen.getByText(en.home.settings.disabled_by_admin);

    expect(padlock.props.allowFontScaling).toBe(true);
    expect(padlock.props.size).toBe(
      StyleSheet.flatten(mention.props.style).fontSize,
    );
  });

  // At three and a half times its size the lock left "l'administrateur" too
  // little room, and the word was cut before its last letter.
  it.each([390, 375])(
    "leaves the mention's longest word whole on a %i pt phone",
    async (phoneWidth) => {
      // 12 pt at the iPhone's largest text size, and the word drawn at it.
      const LARGEST_SCALE = 3.571;
      const WORD_WIDTH = 283;
      lock("skipIntro", "ask");
      await renderRow("skipIntro");
      const [padlock] = icons("lock-closed");
      const { gap } = StyleSheet.flatten(padlock.parent?.props.style);

      const scale = Math.min(
        LARGEST_SCALE,
        padlock.props.maxFontSizeMultiplier ?? Number.POSITIVE_INFINITY,
      );
      // The card's margins and the row's, 16 each side.
      const room = phoneWidth - 4 * 16;
      expect(scale).toBeGreaterThanOrEqual(1.5);
      expect(padlock.props.size * scale + gap + WORD_WIDTH).toBeLessThanOrEqual(
        room - 1,
      );
      // The mention itself follows the system all the way.
      expect(
        screen.getByText(en.home.settings.disabled_by_admin).props
          .maxFontSizeMultiplier,
      ).toBeUndefined();
    },
  );

  // Yoga sizes a row of its own width to its content, past the space it is
  // given: a value that wraps took all of it and pushed the chevron over the
  // card's edge, where it is cut. Jest has no layout, so the bound is what
  // the spec can read.
  it.each<[string, string, () => Promise<unknown>]>([
    ["select", "chevron-expand-sharp", () => renderRow("skipIntro")],
    [
      "multiselect",
      "chevron-expand-sharp",
      () => renderRow("hiddenHomeHeroSections"),
    ],
    [
      "link",
      "chevron-forward",
      () => render(<LinkRow id='l' title='Logs' value='12' href='/settings' />),
    ],
  ])(
    "keeps the chevron of a %s row inside the card",
    async (_kind, chevron, renderIt) => {
      await renderIt();

      for (const icon of icons(chevron)) {
        expect(StyleSheet.flatten(icon.parent?.props.style)).toMatchObject({
          maxWidth: "100%",
        });
      }
    },
  );
});

describe("rows without a setting", () => {
  it("opens its screen from a link row, and says what it holds", async () => {
    await render(
      <LinkRow id='logs' title='Logs' value='12' href='/settings/logs' />,
    );
    const link = screen.getByRole("button", { name: "Logs" });

    await fireEvent.press(link);

    expect(appRouter.push).toHaveBeenCalledWith("/settings/logs");
    expect(link.props.accessibilityValue).toEqual({ text: "12" });
  });

  it.each<[string, boolean, number]>([
    ["acts on a press", false, 1],
    ["does nothing while disabled", true, 0],
  ])("%s, as an action row", async (_label, disabled, presses) => {
    const onPress = jest.fn();
    await render(
      <ActionRow
        id='clear-cache'
        title='Clear the cache'
        disabled={disabled}
        onPress={onPress}
      />,
    );

    await fireEvent.press(
      screen.getByRole("button", { name: "Clear the cache" }),
    );

    expect(onPress).toHaveBeenCalledTimes(presses);
  });

  it("titles a group as a header and closes it with its footer", async () => {
    await render(
      <SettingsGroup id='g' title='Segments' footer='Applies to every server.'>
        <LinkRow id='one' title='One' href='/settings' />
        <LinkRow id='two' title='Two' href='/settings' />
      </SettingsGroup>,
    );

    expect(screen.getByRole("header", { name: "Segments" })).toBeTruthy();
    expect(screen.getByText("Applies to every server.")).toBeTruthy();
  });
});
