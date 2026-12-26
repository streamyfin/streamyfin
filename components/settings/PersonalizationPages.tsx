/**
 * The pages of the "Personalization" section, drawn from the settings layout.
 * The notifications page stays the plugin's own screen.
 */
import { useInterfaceChoices } from "@/hooks/useInterfaceChoices";
import { SettingsPage } from "./SettingsPage";

export const HomeSettingsPage = () => <SettingsPage page='home' />;

/** With the app's languages, and the libraries the user can hide. */
export const InterfaceSettingsPage = () => (
  <SettingsPage page='interface' {...useInterfaceChoices()} />
);

export const DownloadsSettingsPage = () => <SettingsPage page='downloads' />;
