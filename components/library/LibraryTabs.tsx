import type { BlurViewProps } from "expo-blur";
import { useTranslation } from "react-i18next";
import { FloatingChipRow } from "@/components/common/FloatingChips";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  LIBRARY_TAB_LABEL_KEYS,
  type LibraryTab,
} from "@/utils/library/libraryTabs";

interface Props {
  tabs: LibraryTab[];
  activeTab: LibraryTab;
  onSelect: (tab: LibraryTab) => void;
  /** What scrolls behind the chips, for Android to blur. */
  blurTarget?: BlurViewProps["blurTarget"];
}

/** The chips that switch a library between its items, collections and playlists. */
export const LibraryTabs: React.FC<Props> = ({
  tabs,
  activeTab,
  onSelect,
  blurTarget,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  return (
    <FloatingChipRow
      blurTarget={blurTarget}
      insets={insets}
      chips={tabs.map((tab) => ({
        key: tab,
        label: t(LIBRARY_TAB_LABEL_KEYS[tab]),
      }))}
      selectedKey={activeTab}
      onSelect={onSelect}
    />
  );
};
