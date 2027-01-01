import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import i18next from "i18next";
import { useState } from "react";
import { initReactI18next } from "react-i18next";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import en from "@/translations/en.json";
import type { LanguagePicks } from "@/utils/jellyfin/getDefaultPlaySettings";
import { DownloadLanguagePickers } from "./DownloadLanguages";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
}));
// The button's value, then the rows with their ticks: the menu itself is not
// under test.
jest.mock("@/components/PlatformDropdown", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      title,
      groups,
      accessibilityValue,
    }: {
      title: string;
      groups: OptionGroup[];
      accessibilityValue: string;
    }) => (
      <View testID={title}>
        <Text testID={`${title} value`}>{accessibilityValue}</Text>
        {groups[0].options.map((option) =>
          option.type === "radio" ? (
            <Text
              key={option.value}
              testID={`${title} row`}
              accessibilityState={{ selected: option.selected }}
              onPress={option.onPress}
            >
              {option.label}
            </Text>
          ) : null,
        )}
      </View>
    ),
  };
});

type Track = [language: string, name: string, forced?: boolean];
const ENGLISH: Track = ["eng", "English"];
const GERMAN: Track = ["ger", "German"];
const SWEDISH: Track = ["swe", "Swedish"];

const episode = (
  IndexNumber: number,
  audio: Track[],
  subtitles: Track[] = [],
  defaultAudio = 1,
): BaseItemDto => ({
  Id: `episode-${IndexNumber}`,
  Type: "Episode",
  ParentIndexNumber: 1,
  IndexNumber,
  MediaSources: [
    {
      Id: `source-${IndexNumber}`,
      DefaultAudioStreamIndex: defaultAudio,
      DefaultSubtitleStreamIndex: -1,
      MediaStreams: [
        ...audio.map((track) => ({ Type: "Audio" as const, track })),
        ...subtitles.map((track) => ({ Type: "Subtitle" as const, track })),
      ].map(({ Type, track: [Language, LocalizedLanguage, IsForced] }, i) => ({
        Type,
        Index: i + 1,
        Language,
        LocalizedLanguage,
        IsForced,
      })),
    },
  ],
});

let picked: LanguagePicks;
const Sheet = ({
  items,
  allItems = items,
}: {
  items: BaseItemDto[];
  allItems?: BaseItemDto[];
}) => {
  const [picks, setPicks] = useState<LanguagePicks>({});
  picked = picks;
  return (
    <DownloadLanguagePickers
      items={items}
      allItems={allItems}
      settings={null}
      picks={picks}
      onChange={setPicks}
    />
  );
};
const open = (items: BaseItemDto[]) =>
  render(<Sheet items={items} />, { wrapper: QueryWrapper });

/** The rows of a menu, the ticked one marked. */
const rows = (title: string) =>
  screen
    .queryAllByTestId(`${title} row`)
    .map(
      ({ props }) =>
        `${props.accessibilityState.selected ? "* " : ""}${props.children}`,
    );
const value = (title: string) =>
  screen.getByTestId(`${title} value`).props.children;

beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

test("shows the language every episode starts in, and how many have the others", async () => {
  await open([episode(1, [ENGLISH, GERMAN]), episode(2, [ENGLISH])]);
  expect(value("Audio")).toBe("English");
  expect(rows("Audio")).toEqual(["* English", "German · 1 of 2"]);
});

test("shows Default when the episodes start in different ones", async () => {
  await open([
    episode(1, [ENGLISH, GERMAN]),
    episode(2, [ENGLISH, GERMAN], [], 2),
  ]);
  expect(value("Audio")).toBe("Default");
  expect(rows("Audio")).toEqual(["* Default", "English", "German"]);
});

// Picking English again is not it: an episode's default can be another English
// track than the one a pick of English takes (CodeRabbit on #2958).
test("offers the way back to the default once something is picked", async () => {
  await open([episode(1, [ENGLISH, GERMAN]), episode(2, [ENGLISH, GERMAN])]);
  await fireEvent.press(screen.getByText("German"));
  expect(picked.audio).toEqual({ language: "ger" });
  expect(rows("Audio")).toEqual(["Default", "English", "* German"]);

  await fireEvent.press(screen.getByText("Default"));
  expect(picked.audio).toBeUndefined();
  expect(rows("Audio")).toEqual(["* English", "German"]);
});

test("names the episode without the language, or counts several", async () => {
  await open([
    episode(1, [ENGLISH, GERMAN], [SWEDISH]),
    episode(2, [ENGLISH]),
    episode(3, [ENGLISH, GERMAN]),
  ]);
  await fireEvent.press(screen.getByText("German · 2 of 3"));
  await fireEvent.press(screen.getByText("Swedish · 1 of 3"));
  expect(value("Audio")).toBe("German, S1 E2 gets English");
  expect(value("Subtitles")).toBe("Swedish, 2 episodes get no subtitles");
});

// CodeRabbit on #2958: "Unwatched only" left the sheet saying "ger".
test("still names a picked language no episode is left with", async () => {
  const all = [episode(1, [ENGLISH, GERMAN]), episode(2, [ENGLISH])];
  await open(all);
  await fireEvent.press(screen.getByText("German · 1 of 2"));
  await screen.rerender(<Sheet items={[all[1]]} allItems={all} />);

  expect(value("Audio")).toBe("German, S1 E2 gets English");
});

test("lists forced subtitles on a row of their own", async () => {
  await open([
    episode(1, [ENGLISH], [SWEDISH, ["swe", "Swedish", true]]),
    episode(2, [ENGLISH], [SWEDISH]),
  ]);
  expect(value("Subtitles")).toBe("None");
  expect(rows("Subtitles")).toEqual([
    "* None",
    "Swedish",
    "Swedish, forced · 1 of 2",
  ]);
});

// Gauvino on #2958: Russian writes 1, 21 and 31 in one form, and all of them
// named the first episode as if it were the only one.
test("counts the episodes in a language with one form for 1 and 21", async () => {
  i18next.addResourceBundle("ru", "translation", {
    item_card: {
      audio: "Audio",
      download: {
        language_in_some: "{{language}}",
        episode_gets: "only {{episode}}: {{language}}",
        episodes_get_one: "{{count}} one: {{language}}",
        episodes_get_many: "{{count}} many: {{language}}",
      },
    },
  });
  await i18next.changeLanguage("ru");
  try {
    const without = (length: number) =>
      Array.from({ length }, (_, i) => episode(i + 2, [ENGLISH]));
    await open([episode(1, [ENGLISH, GERMAN]), ...without(21)]);
    await fireEvent.press(screen.getByText("German"));
    expect(value("Audio")).toBe("German, 21 one: English");
    await screen.rerender(
      <Sheet items={[episode(1, [ENGLISH, GERMAN]), ...without(1)]} />,
    );
    expect(value("Audio")).toBe("German, only S1 E2: English");
  } finally {
    await i18next.changeLanguage("en");
  }
});
