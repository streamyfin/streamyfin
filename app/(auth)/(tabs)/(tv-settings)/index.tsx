import { TVSettingsHome } from "@/components/tv/settings/TVSettingsHome";

// TV settings, which a phone build never shows: there Settings is in More.
// Covered by components/tv/settings/TVSettingsHome.test.tsx.
export default function TVSettingsScreen() {
  return <TVSettingsHome />;
}
