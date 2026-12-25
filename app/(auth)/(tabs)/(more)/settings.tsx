import { Platform } from "react-native";
import { SettingsHome } from "@/components/settings/SettingsHome";

// TV-specific settings component
const SettingsTV = Platform.isTV ? require("./settings.tv").default : null;

// Drawn from the settings layout. Covered by components/settings/SettingsHome.test.tsx.
export default function settings() {
  // Use TV settings component on TV platforms
  if (Platform.isTV && SettingsTV) {
    return <SettingsTV />;
  }

  return <SettingsHome />;
}
