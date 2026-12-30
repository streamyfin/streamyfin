import { Children, Fragment, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { RowText } from "./RowFrame";

/** A group's title, above its card. */
export const GroupHeader = ({ text }: { readonly text: string }) => (
  <RowText accessibilityRole='header' style={styles.header}>
    {text}
  </RowText>
);

/** What a group's rows share, under its card. */
export const GroupFooter = ({ text }: { readonly text: string }) => (
  <RowText style={styles.footer}>{text}</RowText>
);

/** The line between two rows that one piece of a group draws together. */
export const RowSeparator = () => <View style={styles.separator} />;

/**
 * A card of rows, with a hairline between two rows. It takes no margin of its
 * own: the page spaces its groups, all alike (#1691).
 */
export const SettingsGroup = ({
  id,
  title,
  footer,
  children,
}: {
  readonly id: string;
  readonly title?: string;
  readonly footer?: string;
  readonly children: ReactNode;
}) => (
  <View testID={`settings-group-${id}`}>
    {title ? <GroupHeader text={title} /> : null}
    <View style={styles.card}>
      {Children.toArray(children).map((child, index) => (
        <Fragment key={(child as { key?: string }).key ?? index}>
          {index > 0 ? <RowSeparator /> : null}
          {child}
        </Fragment>
      ))}
    </View>
    {footer ? <GroupFooter text={footer} /> : null}
  </View>
);

const styles = StyleSheet.create({
  header: {
    fontSize: 13,
    color: Colors.foregroundMuted,
    marginLeft: 16,
    marginBottom: 6,
  },
  footer: {
    fontSize: 12,
    color: Colors.foregroundMuted,
    marginHorizontal: 16,
    marginTop: 6,
  },
  card: {
    backgroundColor: Colors.surface,
    borderRadius: 12,
    overflow: "hidden",
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: Colors.outline,
    marginLeft: 16,
  },
});
