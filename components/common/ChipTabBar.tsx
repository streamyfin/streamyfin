import { LinearGradient } from "expo-linear-gradient";
import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { Platform, StyleSheet, View } from "react-native";
import { ChipRow } from "@/components/common/ChipRow";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";

/** How far below the chips the scrim takes to fade out. */
const SCRIM_OVERHANG = 16;

/** The header of a page with a `ChipTabBar`, which draws the scrim for both. */
export const chipTabsHeaderOptions = {
  headerTransparent: Platform.OS === "ios",
  headerStyle: {
    backgroundColor: Platform.OS === "ios" ? "transparent" : "black",
  },
  headerShadowVisible: false,
  headerBackground: undefined,
};

/**
 * The tabs of a top tabs layout as chips, given as its `tabBar`. Only the bar
 * is replaced: the pages, and the swipe between them, stay the navigator's.
 *
 * It floats: the pages take the whole screen and scroll behind it, so each
 * starts its content below it with `useChipTabsInset`.
 */
export const ChipTabBar: React.FC<MaterialTopTabBarProps> = ({
  state,
  descriptors,
  emitter,
  jumpTo,
  insets,
}) => {
  const { top, bottom } = useChipTabsInset();

  return (
    <View pointerEvents='box-none' style={[styles.bar, { paddingTop: top }]}>
      <LinearGradient
        // Dark behind the title, and gone just below the chips. Without a header
        // over the page it starts at full black, or the header's edge would show.
        colors={[
          "rgba(0,0,0,1)",
          top > 0 ? "rgba(0,0,0,0.9)" : "rgba(0,0,0,1)",
          "rgba(0,0,0,0)",
        ]}
        locations={[0, top / (bottom + SCRIM_OVERHANG), 1]}
        style={styles.scrim}
        pointerEvents='none'
      />
      <ChipRow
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
  // The navigator draws its bar before the pages, so it has to be lifted.
  bar: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1 },
  scrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: -SCRIM_OVERHANG,
  },
});
