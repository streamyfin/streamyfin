import { type ComponentType, memo } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView } from "react-native";
import { FoundRowsContext } from "@/components/settings/foundRows";
import { TVSearchField } from "@/components/tv/TVSearchField";
import {
  useSettingsQuery,
  useSettingsResults,
} from "@/hooks/useSettingsSearch";
import type { PageId } from "@/utils/settings/types";
import { TVGroupHeader } from "./rows/TVGroupHeader";
import { IntegrationsTVPage } from "./TVConnectionPages";
import { InterfaceTVPage } from "./TVPersonalizationPages";
import { TVSettingsPage } from "./TVSettingsPage";
import { TVSettingsSplit } from "./TVSettingsPanel";
import { AudioSubtitlesTVPage, QualityTVPage } from "./TVVideoAudioPages";
import { useTVRowsList } from "./useTVRowsList";

/**
 * The pages that hand their rows something, choices or a way to write. The
 * others need nothing to draw theirs: a row made by hand is a link here.
 */
const PAGES: Partial<Record<PageId, ComponentType>> = {
  quality: QualityTVPage,
  "audio-subtitles": AudioSubtitlesTVPage,
  interface: InterfaceTVPage,
  integrations: IntegrationsTVPage,
};

/** Memoized: a letter typed draws the field, not the rows, until it rests. */
const Results = memo(function Results({ query }: { readonly query: string }) {
  const { t } = useTranslation();
  const { results, count } = useSettingsResults(query);
  if (count === 0) return <TVGroupHeader text={t("common.no_results")} />;
  return (
    <>
      <TVGroupHeader text={t("home.settings.search.results", { count })} />
      {results.map(({ page, entries }) => {
        const Page = PAGES[page];
        return (
          <FoundRowsContext.Provider key={page} value={entries}>
            {Page ? <Page /> : <TVSettingsPage page={page} />}
          </FoundRowsContext.Provider>
        );
      })}
    </>
  );
});

/**
 * The search of the TV's settings: the system's keyboard above, and under it
 * the rows found, set from here as on their page. No row asks for the focus,
 * which stays on the field while the user types.
 */
export const TVSettingsSearchPage = () => {
  const { t } = useTranslation();
  const rowsList = useTVRowsList({ underField: true });
  const { setText, query, searching } = useSettingsQuery();
  return (
    <TVSettingsSplit
      place={t("home.settings.search.place", {
        page: t("home.settings.settings_title"),
        group: t("tabs.search"),
      })}
      field={
        <TVSearchField
          placeholder={t("search.search")}
          onChangeText={setText}
          opensKeyboard
        />
      }
    >
      <ScrollView {...rowsList}>
        {searching ? <Results query={query} /> : null}
      </ScrollView>
    </TVSettingsSplit>
  );
};
