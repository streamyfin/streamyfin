# TV Grid Layout Pattern

**Date**: 2026-01-25
**Category**: tv
**Key files**: `components/tv/packTVRows.ts`, `components/collections/TVCollectionContent.tsx`, `components/library/TVLibraryContent.tsx`

## Detail

For paginated TV grids whose length is not known, use `packTVRows` and render
each row as one `FlatList` item. Subtract the list's horizontal padding from
both sides of the available width. Include card margins in each width and count
gaps only between cards.
Key each row by its first item so filling the last row keeps focused cards
mounted. Use `useTVGridPaging` because a page can fill a row without changing
the content height or triggering another `onEndReached`.

Avoid `numColumns` for mixed-width cards. A fixed column count cannot account
for how many square playlists and portrait posters fit together in each row.
For small, non-paginated grids, use a `ScrollView` with `flexDirection: "row"`,
`flexWrap: "wrap"`, `justifyContent: "center"`, and `gap` for spacing.

The library grid is as long as its list from the start (`useItemsGrid`), so its
rows are numbers and an item's place decides its row and column. Two rules keep
it still while items arrive:

- Every row has the height of the highest one and `getItemLayout` says so.
  Without it `FlatList` cannot go to a row it has not drawn, and rows drawn
  above the screen push what is on it.
- An empty place is the same card as a filled one, keyed by its column. A card
  mounted in its stead would lose the focus, and on Android TV nothing has it
  then.
