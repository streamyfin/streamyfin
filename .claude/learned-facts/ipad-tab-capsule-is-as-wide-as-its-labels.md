# The iPad's Tab Capsule Is as Wide as Its Labels, and the System Resets the Bar's Frame

**Date**: 2026-12-23
**Category**: navigation
**Key files**: `modules/system-volume/ios/TabBarPlacement.swift`, `utils/tabs/tabLabelPad.ts`, `constants/TabBar.ts`

## Detail

From iPadOS 26 the tabs are drawn in a capsule, with the search tab as a round button of its own at the end of the bar. Measured on an iPad Pro 11 simulator, iOS 27.3:

- The capsule takes the width of its labels. `itemPositioning`, `itemWidth`, `itemSpacing`, their twins in `UITabBarAppearance` and the bar's margins changed nothing. Unbreakable spaces around each label do: `tabLabelPad` works out how many the bar has room for. Too many cut the word, so the native side reads the labels once they settle, and JS takes the spaces away at that window width if one is cut.
- A new title does not make the system draw the capsule again: after a window grew from 1127 to 1210 the label had its new spaces within 30 ms, and the capsule was still 608 wide half a second later, not 675, so the word really was cut. `setNeedsLayout` on the bar at each change of title brings it to its width.
- The bar itself can be made shorter by its `frame`, which moves the search button with it. The system gives the bar all of the width again at each change of size (a rotation, the page made narrower), and the frame holds in between. `TabBarPlacement` watches `bounds` and `position` on the bar's layer and sets the frame again.
- **On iPadOS 26 a shortened bar hangs the app** (0.56.0, Sentry REACT-NATIVE-9X). There `-[_UITabBarControllerVisualStyle edgeInsetsForChildViewController:]` compares the bar's width and height with `sizeThatFits`, whose width is the window's, and calls `_invalidateBarLayout` when either differs. The next pass gives the bar all of the width again, the frame observer shortens it again, and the layout never ends: 800 passes a second inside one `layoutBelowIfNeeded`, at each launch and rotation in landscape. iPadOS 27.2 compares the height alone. So the reserve and the spaces start at iPadOS 27 (`TAB_BAR_SHORTENS_FROM_IOS`), and a change to the bar's frame has to be tried on a 26 simulator too: 27 shows nothing.
- The spaces reach the screen only. A tab with padded labels gets the bare one as its `accessibilityLabel`.
- iOS does not count the spaces at the end of an Arabic or Hebrew line, which moved the word away from its icon: the padded label starts with a left-to-right mark (U+200E). A test that expects a padded label has to expect the mark too.

None of these widths comes from the system. They are measures, kept in `constants/TabBar.ts`, to take again if a new iPadOS draws the capsule another way.
