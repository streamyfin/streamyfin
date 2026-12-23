/**
 * Columns of a poster grid on a phone or a tablet, from its page's width. The
 * library, collection and watchlist pages share it, so each picks a new count
 * when that width changes (a rotation, split view). TV lays its grids out
 * itself.
 */
export const posterGridColumns = (pageWidth: number): number => {
  if (pageWidth < 300) return 2;
  if (pageWidth < 500) return 3;
  if (pageWidth < 800) return 5;
  if (pageWidth < 1000) return 6;
  if (pageWidth < 1500) return 7;
  return 6;
};
