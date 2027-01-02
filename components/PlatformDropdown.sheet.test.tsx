import {
  act,
  fireEvent,
  isHiddenFromAccessibility,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type React from "react";
import { Keyboard, Text } from "react-native";
import { GlobalModal } from "@/components/GlobalModal";
import {
  GlobalModalProvider,
  useGlobalModal,
} from "@/providers/GlobalModalProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { SETTINGS_KEY } from "@/utils/storedSettings";

// The header of the library list, drawn as the navigator draws it.
jest.mock("expo-router", () => {
  const Stack = ({ children }: { children: React.ReactNode }) => children;
  Stack.Screen = ({
    options,
  }: {
    options?: { headerRight?: () => React.ReactNode };
  }) => options?.headerRight?.() ?? null;
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    Stack,
  };
});
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/components/music/MiniPlayerTabContent", () => ({
  MiniPlayerTabContent: ({ children }: { children?: React.ReactNode }) =>
    children,
}));
// settings.ts reaches native code through these two at import, and only needs them to exist.
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
jest.mock("@/components/common/HeaderIcon", () => ({
  HeaderIcon: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>open</Text>;
  },
}));

// An Android phone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "android", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { PlatformDropdown } =
  require("@/components/PlatformDropdown") as typeof import("@/components/PlatformDropdown");
const { SettingRowView } =
  require("@/components/settings/rows/SettingRowView") as typeof import("@/components/settings/rows/SettingRowView");
const { default: LibrariesLayout } =
  require("@/app/(auth)/(tabs)/(libraries)/_layout") as typeof import("@/app/(auth)/(tabs)/(libraries)/_layout");

const store = getDefaultStore();
const ENV = {
  syncPlay: false,
  serverVersion: null,
  updateMediaSettings: () => undefined,
};

beforeEach(() => {
  clearMmkv();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
});

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const renderWithSheet = (opener: React.ReactElement) =>
  render(
    <GlobalModalProvider>
      {opener}
      <GlobalModal />
    </GlobalModalProvider>,
  );

/** A row of the sheet as a screen reader finds it: a hidden element is no match. */
const switchRow = (label: string) =>
  screen.getByRole("switch", { name: label });

/** The switch drawn in a row, hidden from screen readers. */
const drawnIn = (label: string) =>
  within(switchRow(label)).getByTestId("option-switch", {
    includeHiddenElements: true,
  });

/**
 * Whether a touch on the drawn switch goes to the row. On a device only a parent with
 * pointerEvents="none" does that; the renderer's press reaches the row either way.
 */
const leavesTouchesToRow = (label: string) => {
  const row = switchRow(label);
  let node = drawnIn(label).parent;
  while (node && node !== row) {
    if (node.props.pointerEvents === "none") return true;
    node = node.parent;
  }
  return false;
};

/** What the row says and what it draws, which have to agree. */
const isOn = (label: string) => {
  const said = switchRow(label).props.accessibilityState.checked;
  expect(drawnIn(label).props.on).toBe(said);
  return said;
};

// The sheet held the options of the render that opened it: a switch pressed
// there wrote its choice and stayed as it was, so a second press undid it.
describe("switches in an open Android sheet", () => {
  const FIRST = "home.continue_watching";
  const SECOND = "home.next_up";
  const openSections = async () => {
    await renderWithSheet(
      <SettingRowView settingKey='hiddenHomeHeroSections' env={ENV} />,
    );
    await fireEvent.press(
      screen.getByLabelText("home.settings.appearance.hero_sections"),
    );
  };

  it("follow each press on a settings row, several in a row", async () => {
    await openSections();
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([false, false]);

    await fireEvent.press(switchRow(FIRST));
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([true, false]);

    await fireEvent.press(switchRow(SECOND));
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([true, true]);

    await fireEvent.press(switchRow(FIRST));
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([false, true]);
    expect(stored().hiddenHomeHeroSections).toEqual(["nextUp"]);
  });

  it("follow a value changed elsewhere", async () => {
    await openSections();

    await act(async () =>
      store.set(settingsAtom, {
        ...defaultValues,
        hiddenHomeHeroSections: ["nextUp"],
      }),
    );

    expect([isOn(FIRST), isOn(SECOND)]).toEqual([false, true]);
  });

  it("follow each press in the options of the libraries, and keep both", async () => {
    store.set(settingsAtom, {
      ...defaultValues,
      libraryOptions: {
        ...defaultValues.libraryOptions,
        imageStyle: "cover",
        showTitles: false,
        showStats: false,
      },
    });
    await renderWithSheet(<LibrariesLayout />);
    await fireEvent.press(screen.getByText("open"));
    const titles = "library.options.show_titles";
    const stats = "library.options.show_stats";
    expect([isOn(titles), isOn(stats)]).toEqual([false, false]);

    await fireEvent.press(switchRow(titles));
    await fireEvent.press(switchRow(stats));

    expect([isOn(titles), isOn(stats)]).toEqual([true, true]);
    expect(stored().libraryOptions).toMatchObject({
      showTitles: true,
      showStats: true,
    });
  });

  it("let the titles of the libraries be switched with posters only in the grid", async () => {
    store.set(settingsAtom, {
      ...defaultValues,
      libraryOptions: {
        ...defaultValues.libraryOptions,
        display: "list",
        imageStyle: "poster",
      },
    });
    await renderWithSheet(<LibrariesLayout />);
    await fireEvent.press(screen.getByText("open"));
    const titles = () => switchRow("library.options.show_titles");
    expect(titles()).toBeDisabled();

    await fireEvent.press(screen.getByText("library.options.grid"));

    expect(stored().libraryOptions?.display).toBe("grid");
    expect(titles()).toBeEnabled();
  });
});

// The row had no role and no state: a screen reader read its label alone, and
// never whether the option was on.
describe("a switch row in an Android sheet", () => {
  const onToggle = jest.fn();
  const openWith = async (option: { value: boolean; disabled?: boolean }) => {
    onToggle.mockClear();
    await renderWithSheet(
      <PlatformDropdown
        trigger={<Text>open</Text>}
        groups={[
          {
            options: [{ type: "toggle", label: "Stats", onToggle, ...option }],
          },
        ]}
      />,
    );
    await fireEvent.press(screen.getByText("open"));
  };

  it.each([true, false])(
    "is announced once, with its name and its state (%s)",
    async (value) => {
      await openWith({ value });

      expect(isHiddenFromAccessibility(drawnIn("Stats"))).toBe(true);
      expect(switchRow("Stats").props.accessibilityState.checked).toBe(value);
      expect(drawnIn("Stats").props.on).toBe(value);
    },
  );

  it("toggles once per press, on the row or on the switch drawn in it", async () => {
    await openWith({ value: false });

    await fireEvent.press(switchRow("Stats"));
    expect(onToggle).toHaveBeenCalledTimes(1);

    expect(leavesTouchesToRow("Stats")).toBe(true);
    await fireEvent.press(drawnIn("Stats"));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("does nothing while disabled, and says so", async () => {
    await openWith({ value: true, disabled: true });

    await fireEvent.press(switchRow("Stats"));

    expect(onToggle).not.toHaveBeenCalled();
    expect(switchRow("Stats")).toBeDisabled();
  });
});

// The keyboard covers the bottom of the window: a menu opened from a search
// result was drawn whole behind it, and a press on a choice typed a letter.
it("puts the keyboard away when an Android sheet opens", async () => {
  const dismiss = jest.spyOn(Keyboard, "dismiss").mockReturnValue();
  try {
    await renderWithSheet(
      <SettingRowView settingKey='hiddenHomeHeroSections' env={ENV} />,
    );
    expect(dismiss).not.toHaveBeenCalled();

    await fireEvent.press(
      screen.getByLabelText("home.settings.appearance.hero_sections"),
    );

    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    dismiss.mockRestore();
  }
});

// SyncPlay opens from the item page's menu, in the sheet the menu was in: closed
// after the action, the menu took it away. How the one gives way to the other is
// covered in GlobalModal.reopen.test.tsx, with the library's own modal.
it("closes the menu before its action asks for a sheet of its own", async () => {
  const Opener = () => {
    const { showModal, isVisible } = useGlobalModal();
    return (
      <PlatformDropdown
        trigger={<Text>{isVisible ? "sheet up" : "menu"}</Text>}
        groups={[
          {
            options: [
              {
                type: "action",
                label: "open another",
                onPress: () => showModal(<Text>another sheet</Text>),
              },
            ],
          },
        ]}
      />
    );
  };
  await renderWithSheet(<Opener />);
  await fireEvent.press(screen.getByText("menu"));
  await fireEvent.press(screen.getByText("open another"));

  expect(screen.getByText("another sheet")).toBeTruthy();
  expect(screen.getByText("sheet up")).toBeTruthy();
});
