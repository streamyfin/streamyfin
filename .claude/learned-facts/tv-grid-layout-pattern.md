# TV Grid Layout Pattern

**Date**: 2026-01-25
**Category**: tv
**Key files**: `components/tv/packTVRows.ts`, `components/library/TVLibraryContent.tsx`, `components/collections/TVCollectionContent.tsx`

## Detail

For paginated TV grids, use `packTVRows` and render each row as one `FlatList`
item. Subtract the list's horizontal padding from both sides of the available
width. Include card margins in each width and count gaps only between cards.
Key each row by its first item so filling the last row keeps focused cards
mounted. Use `useTVGridPaging` because a page can fill a row without changing
the content height or triggering another `onEndReached`.

Avoid `numColumns` for mixed-width cards. A fixed column count cannot account
for how many square playlists and portrait posters fit together in each row.
For small, non-paginated grids, use a `ScrollView` with `flexDirection: "row"`,
`flexWrap: "wrap"`, `justifyContent: "center"`, and `gap` for spacing.
