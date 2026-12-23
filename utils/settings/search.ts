/**
 * The search of the settings: every row the layout shows on a platform, by the
 * words of the screen in the app's language. Built from the registry's texts
 * alone, so no value is in it, a secret's least of all.
 *
 * Pure, and free of React Native like the registry: the screens draw what it
 * finds.
 */
import type { TFunction } from "i18next";
import { SETTINGS_SEARCH_MIN_LENGTH } from "@/constants/Settings";
import {
  KEYLESS_ROWS,
  type KeylessRow,
  type KeylessRowId,
  type LayoutRow,
  pagesFor,
  rowsOf,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "./layout";
import { SETTINGS_REGISTRY } from "./registry";
import type {
  DisplayedEntry,
  PageId,
  PlatformFamily,
  SettingKey,
} from "./types";

export interface SearchEntry {
  readonly row: LayoutRow;
  readonly page: PageId;
  readonly title: string;
  readonly pageTitle: string;
  /** Where the row lives, as read on screen: its page, then its group. */
  readonly place: string;
  /**
   * What it is found by, folded: its title, then with its description, search
   * words and group, then with its page. Each holds the one before.
   */
  readonly near: readonly string[];
  /** The last one, with its section: half of the settings can share it. */
  readonly far: string;
}

/** The rows found on one page, the best first. */
export interface PageResults {
  readonly page: PageId;
  readonly entries: readonly SearchEntry[];
}

const MARKS = /['’‘ʼ`´\-‐‑–—]/g;

/**
 * Without accents nor capitals, and an apostrophe or a hyphen as `mark`:
 * keyboards type a curly apostrophe where a text has a straight one. The
 * accents are #1664's filter, with Arabic's marks, which few type. Other
 * scripts keep theirs: in Thai or Hindi they are vowels. Turkish's dotless i
 * is an i, as its capital is.
 */
const fold = (text: string, mark = " "): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(MARKS, mark)
    .trim();

/** Its marks as spaces, then without them: "Wi-Fi" is "wi fi" and "wifi". */
const formsOf = (text: string): string[] => [
  ...new Set([fold(text), fold(text, "")]),
];
const indexed = (text: string): string => formsOf(text).join("\n");

/** Whether a query is long enough to look for. A Korean syllable is one character, not its two or three letters. */
export const isSearchable = (query: string): boolean =>
  fold(query).normalize("NFC").length >= SETTINGS_SEARCH_MIN_LENGTH;

type RowTexts = Pick<
  KeylessRow,
  "titleKey" | "descriptionKey" | "searchKey" | "of"
>;

const textsOf = (row: LayoutRow, platform: PlatformFamily): RowTexts => {
  const key = settingRowKey(row);
  if (key === null) return KEYLESS_ROWS[row as KeylessRowId];
  // rowsOf places no internal setting.
  const entry = SETTINGS_REGISTRY[key] as DisplayedEntry<SettingKey>;
  return { ...entry, ...entry.variants?.[platform] };
};

/** Every row of a platform's pages, in the layout's order, in the language of `t`. */
export const buildSearchIndex = (
  t: TFunction,
  platform: PlatformFamily,
): SearchEntry[] =>
  pagesFor(platform).flatMap((page) => {
    const pageTitle = t(page.titleKey);
    const section = SETTINGS_LAYOUT.sections.find(({ pages }) =>
      pages.includes(page),
    );
    const shown = new Set(rowsOf(page.id, platform));
    return page.groups.flatMap((group) =>
      group.rows
        .filter((row) => shown.has(row))
        .map((row): SearchEntry => {
          const texts = textsOf(row, platform);
          const title = t(texts.titleKey);
          const groupTitle = group.titleKey
            ? t(group.titleKey)
            : (group.name ?? texts.of);
          const byTitle = indexed(title);
          const byWords = indexed(
            [
              title,
              texts.descriptionKey && t(texts.descriptionKey),
              texts.searchKey && t(texts.searchKey),
              groupTitle,
            ]
              .filter(Boolean)
              .join("\n"),
          );
          const byPage = `${byWords}\n${indexed(pageTitle)}`;
          return {
            row,
            page: page.id,
            title,
            pageTitle,
            place:
              groupTitle && groupTitle !== title && groupTitle !== pageTitle
                ? t("home.settings.search.place", {
                    page: pageTitle,
                    group: groupTitle,
                  })
                : pageTitle,
            near: [byTitle, byWords, byPage],
            far: section
              ? `${byPage}\n${indexed(t(section.titleKey))}`
              : byPage,
          };
        }),
    );
  });

/**
 * The rows that hold every word of the query, page by page: a title that
 * matches first, then its other texts, then its page. A section's name counts
 * only when nothing nearer matches: "audio" is not all of "Video and audio".
 */
export const searchSettings = (
  index: readonly SearchEntry[],
  query: string,
): PageResults[] => {
  if (!isSearchable(query)) return [];
  // Cut at its spaces alone: "wi-fi" is one word, not a "wi" and a "fi".
  const words = query.split(/\s+/).filter((word) => fold(word));
  const forms = words.map(formsOf);
  const has = (text: string) =>
    forms.every((word) => word.some((form) => text.includes(form)));

  const ranked = index
    .map((entry) => ({ entry, rank: entry.near.findIndex(has) }))
    .filter(({ rank }) => rank >= 0)
    // Stable: the layout's order holds within a rank.
    .sort((a, b) => a.rank - b.rank)
    .map(({ entry }) => entry);
  const found =
    ranked.length > 0 ? ranked : index.filter(({ far }) => has(far));

  const pages = new Map<PageId, SearchEntry[]>();
  for (const entry of found) {
    const entries = pages.get(entry.page);
    if (entries) entries.push(entry);
    else pages.set(entry.page, [entry]);
  }
  return [...pages].map(([page, entries]) => ({ page, entries }));
};
