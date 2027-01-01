import { readFileSync } from "node:fs";
import path from "node:path";

// Pins patches/react-native-screens@4.30.1.patch. On tvOS, every native stack
// has a UIKit recognizer that pops its top screen on Menu, and it only looks at
// the depth of its own stack. A sheet takes the focus once its opening fade
// ends, so Menu pressed during the fade popped the page under the sheet. The
// patch makes a stack refuse Menu while a screen opens above it, and has the
// tab bar let that press go by, so that JavaScript closes the sheet.
//
// On Android, Material 1.14 paints the bar of a clear header grey once a page
// with a RefreshControl scrolls, and it stays so. The patch turns that off. It
// also lets the presses beside a header button's fill through to the button.
//
// This is native code, which Jest cannot run: the spec only says that the patch
// is there, each for its platform. The patch is keyed to one version, so after a bump
// the first test fails. Regenerate it with `bun patch react-native-screens`, or
// delete it if upstream stops the pop on its own.

const root = path.dirname(require.resolve("react-native-screens/package.json"));

it("keys the patch to the installed react-native-screens", () => {
  const { version } = require("react-native-screens/package.json");
  const patched = Object.keys(
    require("@/package.json").patchedDependencies,
  ).filter((key) => key.startsWith("react-native-screens@"));
  expect(patched).toEqual([`react-native-screens@${version}`]);
});

it("lets the navigation controller refuse Menu, on tvOS only", () => {
  const source = readFileSync(path.join(root, "ios/RNSScreenStack.mm"), "utf8");
  const controller = source.slice(
    source.indexOf("@implementation RNSNavigationController"),
    source.indexOf("@implementation RNSScreenStackView"),
  );
  const tvOnly = [
    ...controller.matchAll(/^#if TARGET_OS_TV$([\s\S]*?)^#endif/gm),
  ].map(([, block]) => block);
  expect(tvOnly).toHaveLength(1);
  expect(tvOnly[0]).toContain("shouldReceivePress:(UIPress *)press");
  expect(tvOnly[0]).toContain("self.presentedViewController.isBeingPresented");
  expect(tvOnly[0]).toContain("self.tabBarController.view.gestureRecognizers");
});

it("keeps Android's bar from taking a color of its own on scroll", () => {
  const source = readFileSync(
    path.join(
      root,
      "android/src/main/java/com/swmansion/rnscreens/ScreenStackFragment.kt",
    ),
    "utf8",
  );
  const bar = source.slice(source.indexOf("AppBarLayout(it)"));
  expect(bar.slice(0, bar.indexOf("layoutParams"))).toContain(
    "isLiftOnScroll = false",
  );
});

it("lets a press beside an Android header button reach it", () => {
  const source = readFileSync(
    path.join(
      root,
      "android/src/main/java/com/swmansion/rnscreens/ScreenStackHeaderSubview.kt",
    ),
    "utf8",
  );
  expect(source).toContain("clipChildren = false");
});
