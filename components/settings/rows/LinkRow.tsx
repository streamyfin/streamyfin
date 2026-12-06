import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { StyleSheet, View } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { RowFrame, RowText } from "./RowFrame";

/** A row that opens another screen, with what it holds on the right. */
export const LinkRow = ({
  id,
  title,
  description,
  value,
  href,
  icon,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly value?: string;
  readonly href: Parameters<ReturnType<typeof useRouter>["push"]>[0];
  /** A thin icon before the title: the pages of the settings home. */
  readonly icon?: ComponentProps<typeof Ionicons>["name"];
}) => {
  const router = useRouter();
  return (
    <RowFrame
      testID={`setting-row-${id}`}
      pressTestID={`setting-${id}`}
      title={title}
      description={description}
      dimmed={false}
      onPress={() => router.push(href)}
      accessibilityRole='button'
      accessibilityLabel={title}
      accessibilityValue={value ? { text: value } : undefined}
      accessibilityHint={description}
      leading={
        icon ? <Ionicons name={icon} size={20} color={ICON_COLOR} /> : undefined
      }
      accessory={
        <View style={styles.accessory}>
          {value ? <RowText style={styles.value}>{value}</RowText> : null}
          <Ionicons name='chevron-forward' size={18} color='#5A5960' />
        </View>
      }
    />
  );
};

// The settings home's icons, in the light purple of the maquette (D1 A).
const ICON_COLOR = "#C9A3FF";

const styles = StyleSheet.create({
  accessory: { flexDirection: "row", alignItems: "center", gap: 4 },
  value: { color: "#8E8D91", flexShrink: 1, textAlign: "right" },
});
