import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { withClassName } from "@/utils/withClassName";

/**
 * Badges side by side, on as many lines as they need.
 *
 * Raised by the size of its gap, which its padding gives back to what follows:
 * the badges belong to the line above them.
 */
export const BadgeRow = withClassName((props: ViewProps) => (
  <View {...props} className='flex-row flex-wrap gap-2 -mt-2 pb-2' />
));
