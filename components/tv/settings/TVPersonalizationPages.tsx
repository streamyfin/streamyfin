/** The TV's pages of the "Personalization" section that hand their page something. */
import { useInterfaceChoices } from "@/hooks/useInterfaceChoices";
import { TVSettingsPage } from "./TVSettingsPage";

export const InterfaceTVPage = () => (
  <TVSettingsPage page='interface' {...useInterfaceChoices()} />
);
