/**
 * What a page of the layout shows on a device, for the phone's pages and the
 * TV's alike. Pure, like the layout.
 */
import {
  type LayoutGroup,
  type LayoutPage,
  type LayoutRow,
  rowsOf,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "./layout";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import { type RowContext, resolveRow } from "./rowModel";
import type { PageId, PlatformFamily } from "./types";

const PAGES: readonly LayoutPage[] = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

export const pageOf = (id: PageId): LayoutPage => {
  const page = PAGES.find((candidate) => candidate.id === id);
  if (!page) throw new Error(`No settings page ${id} in the layout.`);
  return page;
};

/** A row that writes to the Jellyfin profile, shown on this platform. */
export const writesToProfile = (
  page: PageId,
  platform: PlatformFamily,
): boolean =>
  rowsOf(page, platform).some((row) => {
    const key = settingRowKey(row);
    if (key === null) return false;
    const entry = SETTINGS_REGISTRY[key];
    return !isInternal(entry) && entry.write === "media";
  });

export interface ShownGroup {
  readonly group: LayoutGroup;
  readonly rows: readonly LayoutRow[];
}

/** The groups of a page with the rows that show now. One whose rows all hide is left out. */
export const shownGroups = (
  page: PageId,
  context: RowContext,
): ShownGroup[] => {
  const shown = new Set(rowsOf(page, context.platform));
  return pageOf(page)
    .groups.map((group) => ({
      group,
      rows: group.rows.filter((row) => {
        if (!shown.has(row)) return false;
        const key = settingRowKey(row);
        return key === null || resolveRow(key, context).visible;
      }),
    }))
    .filter(({ rows }) => rows.length > 0);
};
