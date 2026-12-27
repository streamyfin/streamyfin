import { useTranslation } from "react-i18next";
import { ChipRow } from "@/components/common/ChipRow";
import {
  LIBRARY_TAB_LABEL_KEYS,
  type LibraryTab,
} from "@/utils/library/libraryTabs";

interface Props {
  tabs: LibraryTab[];
  activeTab: LibraryTab;
  onSelect: (tab: LibraryTab) => void;
}

/** The chips that switch a library between its items, collections and playlists. */
export const LibraryTabs: React.FC<Props> = ({ tabs, activeTab, onSelect }) => {
  const { t } = useTranslation();

  // The list these sit on top of keeps clear of the safe area by itself.
  return (
    <ChipRow
      chips={tabs.map((tab) => ({
        key: tab,
        label: t(LIBRARY_TAB_LABEL_KEYS[tab]),
      }))}
      selectedKey={activeTab}
      onSelect={onSelect}
    />
  );
};
