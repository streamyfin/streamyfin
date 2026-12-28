import type { BlurViewProps } from "expo-blur";
import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { Platform } from "react-native";
import { FloatingChipRow } from "@/components/common/FloatingChips";
import { Colors } from "@/constants/Colors";

/** The header of a page with a `ChipTabBar`: iOS blurs what scrolls behind it. */
export const chipTabsHeaderOptions = {
  headerTransparent: Platform.OS === "ios",
  headerStyle: {
    backgroundColor: Platform.OS === "ios" ? "transparent" : Colors.black,
  },
  headerShadowVisible: false,
  // Before iOS 26 the bar goes clear where its page is at the top. It asks the
  // pager, which always is, so the rows would scroll behind a bare title.
  headerLargeStyle: undefined,
} as const;

type Props = MaterialTopTabBarProps & {
  /** What scrolls behind the chips, for Android to blur. */
  blurTarget?: BlurViewProps["blurTarget"];
};

/**
 * The tabs of a top tabs layout as chips. Only the bar is replaced: the pages,
 * and the swipe between them, stay the navigator's.
 *
 * It floats: the pages take the whole screen and scroll behind it, so each
 * starts its content below it with `useChipTabsList`. See ChipTabs.
 */
export const ChipTabBar: React.FC<Props> = ({
  state,
  descriptors,
  emitter,
  jumpTo,
  insets,
  blurTarget,
}) => (
  <FloatingChipRow
    blurTarget={blurTarget}
    chips={state.routes.map(({ key, name }) => ({
      key,
      label: descriptors[key].options.title ?? name,
    }))}
    selectedKey={state.routes[state.index].key}
    onSelect={(key) => {
      // What the built-in bar does: a screen can listen for the press, and stop it.
      const event = emitter.emit({
        type: "tabPress",
        target: key,
        canPreventDefault: true,
      });
      if (!event.defaultPrevented) jumpTo(key);
    }}
    insets={insets}
  />
);
