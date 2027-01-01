import type { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView } from "react-native";
import { SETTINGS_GROUP_GAP } from "@/constants/Settings";
import { useAndroidKeyboardHeight } from "@/hooks/useAndroidKeyboardHeight";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useNotificationsOffered } from "@/hooks/useNotificationsOffered";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";
import { useSettingsQuery } from "@/hooks/useSettingsSearch";
import { pagesFor, SETTINGS_LAYOUT } from "@/utils/settings/layout";
import { settingsPageRoute } from "@/utils/settings/routes";
import { platformFamilyOf } from "@/utils/settings/rowModel";
import type { PageId } from "@/utils/settings/types";
import { ResetAllRow } from "./ResetSettings";
import { LinkRow } from "./rows/LinkRow";
import { SettingsGroup } from "./rows/SettingsGroup";
import { SettingsHero } from "./SettingsHero";
import { SettingsSearchField, SettingsSearchResults } from "./SettingsSearch";

type IconName = ComponentProps<typeof Ionicons>["name"];

/** One thin icon per page; a page added to the layout asks for its own. */
const PAGE_ICONS: Readonly<Record<Exclude<PageId, "account">, IconName>> = {
  playback: "play-circle-outline",
  gestures: "hand-left-outline",
  quality: "speedometer-outline",
  "audio-subtitles": "chatbox-ellipses-outline",
  "segment-skip": "play-skip-forward-outline",
  music: "musical-notes-outline",
  audiobooks: "book-outline",
  home: "home-outline",
  interface: "color-palette-outline",
  notifications: "notifications-outline",
  downloads: "download-outline",
  network: "globe-outline",
  integrations: "extension-puzzle-outline",
  "video-player": "film-outline",
  storage: "server-outline",
  logs: "document-text-outline",
  about: "information-circle-outline",
};

const NONE: ReadonlySet<PageId> = new Set();
const NO_NOTIFICATIONS: ReadonlySet<PageId> = new Set(["notifications"]);

/**
 * The settings home of the phone (maquette D1 A): the profile, which opens
 * the account, the search, then the pages of the layout in their four
 * sections. A page with nothing to show on this platform is left out. While
 * the search has something to look for, its results take the place of the rest.
 */
export const SettingsHome = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const header = useClearHeader();
  const bottomInset = useAdjustedListBottomInset();
  // Only once the server's plugin answered: an older one has no such screen.
  const hidden = useNotificationsOffered() ? NONE : NO_NOTIFICATIONS;
  const shown = new Set(
    pagesFor(platformFamilyOf(Platform))
      .map((page) => page.id)
      .filter((page) => !hidden.has(page)),
  );

  useDismissKeyboardOnLeave();
  const keyboardHeight = useAndroidKeyboardHeight();
  const { text, setText, query, searching } = useSettingsQuery();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      // A result is set with the keyboard up, and the last one scrolls above it.
      keyboardShouldPersistTaps='handled'
      keyboardDismissMode='on-drag'
      automaticallyAdjustKeyboardInsets
      // With it, iOS puts the page back within bounds that leave the header out
      // when the keyboard goes: the field would end under the header.
      scrollToOverflowEnabled
      contentContainerStyle={{
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        paddingBottom: Math.max(bottomInset, keyboardHeight) + 16,
        paddingTop: Platform.OS === "android" ? header.inset + 10 : 0,
        gap: SETTINGS_GROUP_GAP,
      }}
    >
      {searching ? null : <SettingsHero />}
      <SettingsSearchField value={text} onChange={setText} />
      {searching ? (
        <SettingsSearchResults query={query} hiddenPages={hidden} />
      ) : null}
      {(searching ? [] : SETTINGS_LAYOUT.sections).map((section) => {
        const pages = section.pages.filter((page) => shown.has(page.id));
        if (pages.length === 0) return null;
        return (
          <SettingsGroup
            key={section.id}
            id={section.id}
            title={t(section.titleKey)}
          >
            {pages.map((page) => (
              <LinkRow
                key={page.id}
                id={`page-${page.id}`}
                icon={PAGE_ICONS[page.id as Exclude<PageId, "account">]}
                title={t(page.titleKey)}
                href={settingsPageRoute(page.id)}
              />
            ))}
          </SettingsGroup>
        );
      })}
      {/* Under Advanced, the last section, in a card of its own: it is no page. */}
      {searching ? null : (
        <SettingsGroup id='reset'>
          <ResetAllRow />
        </SettingsGroup>
      )}
    </ScrollView>
  );
};
