import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { ChipRow } from "@/components/common/ChipRow";

/**
 * The tabs of a top tabs layout as chips, given as its `tabBar`. Only the bar
 * is replaced: the pages, and the swipe between them, stay the navigator's.
 */
export const ChipTabBar: React.FC<MaterialTopTabBarProps> = ({
  state,
  descriptors,
  emitter,
  jumpTo,
  insets,
}) => (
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
);
