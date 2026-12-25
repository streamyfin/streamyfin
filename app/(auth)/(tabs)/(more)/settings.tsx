import { SettingsHome } from "@/components/settings/SettingsHome";

// Drawn from the settings layout. Covered by components/settings/SettingsHome.test.tsx.
// A TV has its own tab, (tv-settings), and never opens this one.
export default function settings() {
  return <SettingsHome />;
}
