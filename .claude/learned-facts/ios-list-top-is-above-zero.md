# The Top of an iOS List Is Above Zero

**Date**: 2026-12-26
**Category**: ui
**Key files**: `components/common/ResultsFlashList.tsx`, `components/settings/SettingsHome.tsx`, `components/home/Home.tsx`

## Detail

On iOS, our screens have a transparent header. Their lists use
`contentInsetAdjustmentBehavior='automatic'`. The system adds an inset above the
list for the header. Thus, the top of the list is at `-headerHeight`, not at 0.

React Native limits the target of `scrollTo` to the range that `contentInset`
gives (`RCTScrollViewComponentView.mm`). `contentInset` does not include the
inset that the system adds. Thus, `scrollTo({ y: 0 })` puts the first rows
behind the header. React Native also changes a negative target to 0.

The `scrollToOverflowEnabled` prop removes this limit.

- To scroll to the top on iOS, you MUST set `scrollToOverflowEnabled`.
- On iOS, you MUST scroll to `-useHeaderHeight()`.
- On Android, you MUST scroll to 0. Android puts the list below its header.
- You MUST NOT scroll in the commit that mounts the list. The list has no inset
  at that time. iOS puts a new list in the correct position.

## FlashList moves the list again

`maintainVisibleContentPosition` is on by default in FlashList 2. FlashList
records the item at the top of the list. When the data changes, FlashList holds
that item in position. FlashList also does this if the data was empty between
the two changes.

If the new results contain that item, the list moves away from the top after
the scroll.

- If other results replace the data of a list, you MUST pass
  `maintainVisibleContentPosition={{ disabled: true }}`.

## Use ResultsFlashList

`ResultsFlashList` obeys all these rules.

- To show new results from the top, you MUST give the list a new `resultKey`.
- You MUST NOT use a `key` for this purpose. A new `key` mounts the list header
  again. A chip row in the header then loses its scroll position.

## Symptom pattern

After a filter change or a sort change on iOS, you see one of these problems:

- The filter bar is behind the header.
- The list opens in the middle of the new results.
