import { StyleSheet } from "react-native";

interface Node {
  readonly props: Record<string, unknown>;
  readonly parent: Node | null;
}

/**
 * The opacity an element is drawn at: its own times each parent's, as the
 * screen multiplies them. Reads the style and the `opacity-*` class, which
 * stays a class name in Jest.
 */
export const drawnOpacity = (element: Node): number => {
  let opacity = 1;
  for (let node: Node | null = element; node; node = node.parent) {
    const style = StyleSheet.flatten(node.props.style as never) as
      | { opacity?: number }
      | undefined;
    const fromClass = /(?:^|\s)opacity-(\d+)/.exec(
      String(node.props.className ?? ""),
    );
    opacity *= style?.opacity ?? (fromClass ? Number(fromClass[1]) / 100 : 1);
  }
  return opacity;
};
