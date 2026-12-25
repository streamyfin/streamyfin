# Swiping Up to the tvOS Tab Bar Reselects the Tab

**Date**: 2026-12-24
**Category**: tv
**Key files**: `app/(auth)/(tabs)/_layout.tsx`,
`node_modules/react-native-screens/ios/tabs/host/RNSTabBarController.mm`

## Detail

On tvOS, moving the focus up onto the tab bar lands on the selected tab, and UIKit
reports that as selecting it again. react-native-screens then pops the tab's stack to
its root (`popToRoot`, the default), so a swipe up from a movie page on Home closed the
page without a press.

Every native tab the TV shows sets `disablePopToTop` on TV. A tab added to the bar
needs it too; `components/TabsIndexGate.test.tsx` checks that. Menu is what steps back
from a page. The phone keeps popping to the root on a second tap.

## Symptom pattern

A pushed page closes back to the tab's root as the focus reaches the tab bar.
