import { useLocalSearchParams } from "expo-router";
import { IntegrationsSettingsPage } from "@/components/settings/ConnectionPages";

// Drawn from the settings layout. Covered by components/settings/SettingsSectionPages.test.tsx.
export default function IntegrationsPage() {
  // The group a link is about, which the page then draws first.
  const { group } = useLocalSearchParams<{ group?: string }>();
  return <IntegrationsSettingsPage firstGroup={group} />;
}
