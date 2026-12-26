import { useTranslation } from "react-i18next";
import useRouter from "@/hooks/useAppRouter";
import { tvSettingsPageRoute } from "@/utils/settings/routes";
import type { SearchEntry } from "@/utils/settings/search";
import { armPressedOpener } from "@/utils/tvModalOpener";
import { TVLinkRow } from "./TVLinkRow";

/**
 * A result drawn by hand on its page: it leads there, and does nothing itself.
 * Nothing is erased or signed out from the results.
 */
export const TVResultLink = ({ entry }: { readonly entry: SearchEntry }) => {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <TVLinkRow
      id={entry.row}
      title={entry.title}
      panel={{
        title: entry.title,
        hint: t("home.settings.search.open_page", { page: entry.pageTitle }),
      }}
      onPress={() => {
        armPressedOpener();
        router.push(tvSettingsPageRoute(entry.page));
      }}
    />
  );
};
