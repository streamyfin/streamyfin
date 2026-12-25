/**
 * The search of the settings home (maquette D2 A): a field, and the rows it
 * finds, set from the results as on their page.
 */
import { Ionicons } from "@expo/vector-icons";
import { type ComponentType, Fragment, memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { settingRowKey } from "@/utils/settings/layout";
import { platformFamilyOf, resolveRow } from "@/utils/settings/rowModel";
import {
  buildSearchIndex,
  type PageResults,
  searchSettings,
} from "@/utils/settings/search";
import type { PageId } from "@/utils/settings/types";
import { LogsSettingsPage } from "./AdvancedPages";
import { AudiobooksSettingsPage } from "./AudiobooksSettingsPage";
import { IntegrationsSettingsPage } from "./ConnectionPages";
import {
  DownloadsSettingsPage,
  HomeSettingsPage,
  InterfaceSettingsPage,
} from "./PersonalizationPages";
import { RowText } from "./rows/RowFrame";
import { ResultLink } from "./rows/SearchResult";
import { RowSeparator, SettingsGroup } from "./rows/SettingsGroup";
import { FoundRowsContext, SettingsPage } from "./SettingsPage";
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
      <Ionicons name='search' size={18} color={GREY} />
      <TextInput
        testID='settings-search'
        value={value}
        onChangeText={onChange}
        placeholder={t("search.search")}
        placeholderTextColor={GREY}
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
          <Ionicons name='close-circle' size={18} color={GREY} />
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
        <Page />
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
 * The rows found, in one card. A row its page would hide now is not one of
 * them. Memoized: a letter typed draws the field, not the rows, until it rests.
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
  const { available: syncPlay } = useSyncPlay();
  // No row hides on the server's version, which only a profile page knows.
  const context = useRowContext({ syncPlay, serverVersion: null });
  const platform = platformFamilyOf(Platform);
  // `t` changes with the language, and the index with it.
  const index = useMemo(() => buildSearchIndex(t, platform), [t, platform]);
  const results = useMemo(
    () =>
      searchSettings(
        index.filter(({ row, page }) => {
          const key = settingRowKey(row);
          return (
            !hiddenPages.has(page) &&
            (key === null || resolveRow(key, context).visible)
          );
        }),
        query,
      ),
    [index, context, hiddenPages, query],
  );
  const count = results.reduce((sum, { entries }) => sum + entries.length, 0);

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

const GREY = "#8E8D91";

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: "#262626",
  },
  input: { flex: 1, color: "white", fontSize: 16, paddingVertical: 8 },
  none: { textAlign: "center", color: GREY },
});
