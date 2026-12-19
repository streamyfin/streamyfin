import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";

type TVRow = {
  items: BaseItemDto[];
  width: number;
  isShortFinalRow: boolean;
};

// Keep every poster in its original row as pages arrive. Yoga includes each
// item's margins in its width and charges a gap only between siblings.
export function packTVRows(
  items: BaseItemDto[],
  availableWidth: number,
  itemWidth: (item: BaseItemDto) => number,
  gap = 0,
): TVRow[] {
  const rows: TVRow[] = [];
  for (const item of items) {
    const width = itemWidth(item);
    const row = rows.at(-1);
    if (!row || row.width + gap + width > availableWidth) {
      rows.push({ items: [item], width, isShortFinalRow: false });
    } else {
      row.items.push(item);
      row.width += gap + width;
    }
  }

  const last = rows.at(-1);
  const previous = rows.at(-2);
  if (last && previous) last.isShortFinalRow = last.width < previous.width;
  return rows;
}
