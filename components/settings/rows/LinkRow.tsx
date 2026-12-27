import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import type { TextStyle } from "react-native";
import { StyleSheet, View } from "react-native";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { VALUE_AND_CHEVRON } from "./look";
import { RowFrame, type RowNotice, RowText } from "./RowFrame";

/** A row that opens another screen, with what it holds on the right. */
export const LinkRow = ({
  id,
  title,
  description,
  notice,
  value,
  href,
  icon,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  /** Greys the row and says why: what it leads to cannot be changed. It still opens. */
  readonly notice?: RowNotice;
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
      notice={notice}
      dimmed={notice !== undefined}
      onPress={() => router.push(href)}
      accessibilityRole='button'
      accessibilityLabel={title}
      accessibilityValue={value ? { text: value } : undefined}
      accessibilityHint={notice?.text ?? description}
      leading={
        icon ? (
          <Ionicons name={icon} size={20} color={Colors.foreground} />
        ) : undefined
      }
      accessory={
        <View style={VALUE_AND_CHEVRON}>
          {value ? <RowText style={styles.value}>{value}</RowText> : null}
          <Ionicons
            name='chevron-forward'
            size={18}
            color={Colors.foregroundDisabled}
          />
        </View>
      }
    />
  );
};

const styles = StyleSheet.create({
  value: {
    color: Colors.foregroundMuted,
    flexShrink: 1,
    textAlign: "right",
  } satisfies TextStyle,
});
