/**
 * The search of the settings home (maquette D2 A): a field, and the rows it
 * finds, set from the results as on their page.
 */

import { Ionicons } from "@expo/vector-icons";
import { type ComponentType, Fragment, memo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { useSettingsResults } from "@/hooks/useSettingsSearch";
import type { PageResults } from "@/utils/settings/search";
import type { PageId } from "@/utils/settings/types";
import { LogsSettingsPage } from "./AdvancedPages";
import { AudiobooksSettingsPage } from "./AudiobooksSettingsPage";
import { IntegrationsSettingsPage } from "./ConnectionPages";
import { FoundRowsContext } from "./foundRows";
import {
  DownloadsSettingsPage,
  HomeSettingsPage,
  InterfaceSettingsPage,
} from "./PersonalizationPages";
import { RowText } from "./rows/RowFrame";
import { ResultLink } from "./rows/SearchResult";
import { RowSeparator, SettingsGroup } from "./rows/SettingsGroup";
import { SettingsPage } from "./SettingsPage";
import {
  AudioSubtitlesSettingsPage,
  GesturesSettingsPage,
  MusicSettingsPage,
  PlaybackSettingsPage,
  QualitySettingsPage,
  VideoPlayerSettingsPage,
} from "./VideoAudioPages";

/**
 * The pages that hold a setting, each drawing its own rows among the results.
 * The others only have pieces made by hand, which open them: null.
 */
const PAGES: Readonly<Record<PageId, ComponentType | null>> = {
  playback: PlaybackSettingsPage,
  gestures: GesturesSettingsPage,
  quality: QualitySettingsPage,
  "audio-subtitles": AudioSubtitlesSettingsPage,
  "segment-skip": () => <SettingsPage page='segment-skip' />,
  music: MusicSettingsPage,
  audiobooks: AudiobooksSettingsPage,
  home: HomeSettingsPage,
  interface: InterfaceSettingsPage,
  notifications: null,
  downloads: DownloadsSettingsPage,
  network: null,
  integrations: IntegrationsSettingsPage,
  "video-player": VideoPlayerSettingsPage,
  storage: null,
  logs: LogsSettingsPage,
  about: null,
  account: null,
};

export const SettingsSearchField = ({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (query: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <View style={styles.field}>
      <Ionicons name='search' size={18} color={Colors.foregroundMuted} />
      <TextInput
        testID='settings-search'
        value={value}
        onChangeText={onChange}
        placeholder={t("search.search")}
        placeholderTextColor={Colors.foregroundMuted}
        accessibilityLabel={t("search.search")}
        autoCapitalize='none'
        autoCorrect={false}
        returnKeyType='search'
        style={styles.input}
      />
      {value ? (
        <Pressable
          testID='settings-search-clear'
          onPress={() => onChange("")}
          hitSlop={12}
          accessibilityRole='button'
          accessibilityLabel={t("home.settings.search.clear")}
        >
          <Ionicons
            name='close-circle'
            size={18}
            color={Colors.foregroundMuted}
          />
        </Pressable>
      ) : null}
    </View>
  );
};

const ResultsOfPage = ({ page, entries }: PageResults) => {
  const Page = PAGES[page];
  if (Page) {
    return (
      <FoundRowsContext.Provider value={entries}>
        {/* The header is the page's the results are on, not theirs. */}
        <ClearHeaderContext.Provider value={null}>
          <Page />
        </ClearHeaderContext.Provider>
      </FoundRowsContext.Provider>
    );
  }
  return entries.map((entry, index) => (
    <Fragment key={entry.row}>
      {index > 0 ? <RowSeparator /> : null}
      <ResultLink entry={entry} />
    </Fragment>
  ));
};

/**
 * The rows found, in one card. Memoized: a letter typed draws the field, not
 * the rows, until it rests.
 */
export const SettingsSearchResults = memo(function SettingsSearchResults({
  query,
  hiddenPages,
}: {
  readonly query: string;
  /** Pages the home leaves out for now. */
  readonly hiddenPages: ReadonlySet<PageId>;
}) {
  const { t } = useTranslation();
  const { results, count } = useSettingsResults(query, hiddenPages);

  if (count === 0) {
    return (
      <RowText
        testID='settings-search-results'
        accessibilityLiveRegion='polite'
        style={styles.none}
      >
        {t("common.no_results")}
      </RowText>
    );
  }
  return (
    <View testID='settings-search-results'>
      <SettingsGroup
        id='search-results'
        title={t("home.settings.search.results", { count })}
      >
        {results.map((result) => (
          <ResultsOfPage key={result.page} {...result} />
        ))}
      </SettingsGroup>
    </View>
  );
});

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: Colors.surfaceRaised,
  },
  input: {
    flex: 1,
    color: Colors.foreground,
    fontSize: 16,
    paddingVertical: 8,
  },
  none: { textAlign: "center", color: Colors.foregroundMuted },
});
