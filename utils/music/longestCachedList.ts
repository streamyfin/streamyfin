import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { InfiniteData, Query } from "@tanstack/react-query";

export type ItemPages = InfiniteData<{
  items: BaseItemDto[];
  totalCount: number;
  startIndex: number;
}>;

const itemCount = ({ pages }: ItemPages) =>
  pages.reduce((count, { items }) => count + items.length, 0);

/**
 * Of the same list cached under several sorts, the one that got furthest, and
 * the newest of those. Any other could leave out items seen a moment ago.
 */
export const longestCachedList = (
  queries: Pick<Query, "state">[],
): ItemPages | undefined => {
  const lists = queries.flatMap(({ state }) =>
    state.data
      ? [{ list: state.data as ItemPages, updatedAt: state.dataUpdatedAt }]
      : [],
  );
  lists.sort(
    (a, b) =>
      itemCount(b.list) - itemCount(a.list) || b.updatedAt - a.updatedAt,
  );
  return lists[0]?.list;
};
