import type { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView } from "react-native";
import { SETTINGS_GROUP_GAP } from "@/constants/Settings";
import { useMyNotifications } from "@/hooks/useMyNotifications";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";
import { pagesFor, SETTINGS_LAYOUT } from "@/utils/settings/layout";
import { settingsPageRoute } from "@/utils/settings/routes";
import { platformFamilyOf } from "@/utils/settings/rowModel";
import type { PageId } from "@/utils/settings/types";
import { LinkRow } from "./rows/LinkRow";
import { SettingsGroup } from "./rows/SettingsGroup";
import { SettingsHero } from "./SettingsHero";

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

/**
 * The settings home of the phone (maquette D1 A): the profile, which opens
 * the account, then the pages of the layout in their four sections. A page
 * with nothing to show on this platform is left out.
 */
export const SettingsHome = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const bottomInset = useAdjustedListBottomInset();
  const { supported, mine } = useMyNotifications();
  const shown = new Set(
    pagesFor(platformFamilyOf(Platform)).map((page) => page.id),
  );
  // Only once the server's plugin answered: an older one has no such screen.
  if (!supported || mine === undefined) shown.delete("notifications");

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        paddingBottom: bottomInset + 16,
        paddingTop: Platform.OS === "android" ? 10 : 0,
        gap: SETTINGS_GROUP_GAP,
      }}
    >
      <SettingsHero />
      {SETTINGS_LAYOUT.sections.map((section) => {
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
    </ScrollView>
  );
};
