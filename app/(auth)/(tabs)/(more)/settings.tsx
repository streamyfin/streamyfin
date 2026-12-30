import { SettingsHome } from "@/components/settings/SettingsHome";

// Drawn from the settings layout. Covered by components/settings/SettingsHome.test.tsx.
// A TV has its own tab, (tv-settings): utils/nativeIntent.ts sends it the links
// to this page and to those under it.
export default function settings() {
  return <SettingsHome />;
}
