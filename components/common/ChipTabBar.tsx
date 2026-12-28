import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { Platform, StyleSheet, View } from "react-native";
import { ChipRow } from "@/components/common/ChipRow";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";

/** The header of a page with a `ChipTabBar`: iOS blurs what scrolls behind it. */
export const chipTabsHeaderOptions = {
  headerTransparent: Platform.OS === "ios",
  headerStyle: {
    backgroundColor: Platform.OS === "ios" ? "transparent" : "black",
  },
  headerShadowVisible: false,
  headerBackground: undefined,
  scrollEdgeEffects: { top: "soft" },
} as const;

/**
 * The tabs of a top tabs layout as chips, given as its `tabBar`. Only the bar
 * is replaced: the pages, and the swipe between them, stay the navigator's.
 *
 * It floats: the pages take the whole screen and scroll behind it, so each
 * starts its content below it with `useChipTabsList`.
 *
 * Its layout sets `tabBarPosition='bottom'`, which draws it after the pages. iOS
 * blurs the first scroll view it finds under the header, and that has to be the
 * pager, not this row (patches/react-native-pager-view.test.ts).
 */
export const ChipTabBar: React.FC<MaterialTopTabBarProps> = ({
  state,
  descriptors,
  emitter,
  jumpTo,
  insets,
}) => {
  const { top } = useChipTabsInset();

  return (
    <View pointerEvents='box-none' style={[styles.bar, { paddingTop: top }]}>
      <ChipRow
        floating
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
    </View>
  );
};

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0 },
});
