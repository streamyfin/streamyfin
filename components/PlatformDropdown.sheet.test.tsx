import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type React from "react";
import { Keyboard, StyleSheet, Text, type ViewProps } from "react-native";
import { GlobalModal } from "@/components/GlobalModal";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { Colors } from "@/constants/Colors";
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
const { SettingRowView } =
  require("@/components/settings/rows/SettingRowView") as typeof import("@/components/settings/rows/SettingRowView");
const { default: LibrariesLayout } =
  require("@/app/(auth)/(tabs)/(libraries)/_layout") as typeof import("@/app/(auth)/(tabs)/(libraries)/_layout");

const store = getDefaultStore();
// bg-purple-600, the track of a switch that is on.
const ON = Colors.primary;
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

/** The option in the sheet, drawn after the row, which can name it as its value. */
const optionOf = (label: string) => {
  const found = screen.getAllByText(label);
  return found[found.length - 1];
};

/** Whether the option's switch is drawn on: it has no other mark than its colour. */
const isOn = (label: string) => {
  const row = optionOf(label).parent;
  const track = row?.children[1] as unknown as { props: ViewProps };
  return StyleSheet.flatten(track.props.style)?.backgroundColor === ON;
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

    await fireEvent.press(optionOf(FIRST));
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([true, false]);

    await fireEvent.press(optionOf(SECOND));
    expect([isOn(FIRST), isOn(SECOND)]).toEqual([true, true]);

    await fireEvent.press(optionOf(FIRST));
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

    await fireEvent.press(optionOf(titles));
    await fireEvent.press(optionOf(stats));

    expect([isOn(titles), isOn(stats)]).toEqual([true, true]);
    expect(stored().libraryOptions).toMatchObject({
      showTitles: true,
      showStats: true,
    });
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

// SyncPlay opens from the item page's menu, in the sheet the menu was in: the
// menu closing after it took it away.
it("an action's own sheet stays once the menu it was picked in has closed", async () => {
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
