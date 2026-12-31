import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";

/** The name of a group, above its rows. */
export const TVGroupHeader = ({ text }: { readonly text: string }) => {
  const typography = useScaledTVTypography();
  return (
    <Text
      accessibilityRole='header'
      style={{
        fontSize: typography.callout,
        color: Colors.foregroundMuted,
        marginTop: scaleSize(16),
        marginHorizontal: scaleSize(24),
      }}
    >
      {text}
    </Text>
  );
};

/** The title of the page, above its rows. */
export const TVPageTitle = ({ text }: { readonly text: string }) => {
  const typography = useScaledTVTypography();
  return (
    <Text
      accessibilityRole='header'
      style={{
        fontSize: typography.heading,
        color: Colors.foreground,
        fontWeight: "bold",
        marginHorizontal: scaleSize(24),
      }}
    >
      {text}
    </Text>
  );
};
