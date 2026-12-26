import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList } from "react-native";
import { TV_LOG_DATA_LENGTH } from "@/constants/Logs";
import { readFromLog } from "@/utils/logStorage";
import { TVPageTitle } from "./rows/TVGroupHeader";
import { TVInfoRow } from "./rows/TVInfoRow";
import { TVRow } from "./rows/TVRow";
import { TVSettingsSplit } from "./TVSettingsPanel";
import { useTVRowsList } from "./useTVRowsList";

const nothing = () => {};

const dataText = (data: unknown): string | undefined => {
  if (!data) return undefined;
  const text = JSON.stringify(data, null, 2);
  return text.length > TV_LOG_DATA_LENGTH
    ? `${text.slice(0, TV_LOG_DATA_LENGTH)}…`
    : text;
};

/**
 * What the app logged, the last one first, each said in full on the left.
 * Read once, as the page opens: a log coming in would push the rows down
 * under the focus.
 */
export const TVLogsViewer = () => {
  const { t, i18n } = useTranslation();
  const rowsList = useTVRowsList();
  const [logs] = useState(() => readFromLog().reverse());
  const title = t("home.settings.logs.logs_title");
  const place = t("home.settings.search.place", {
    page: t("home.settings.settings_title"),
    group: t("home.settings.pages.logs"),
  });
  return (
    <TVSettingsSplit place={place} initial={{ title }}>
      <FlatList
        {...rowsList}
        data={logs}
        keyExtractor={(_, index) => String(index)}
        removeClippedSubviews={false}
        ListHeaderComponent={<TVPageTitle text={title} />}
        ListEmptyComponent={
          <TVInfoRow
            id='no-logs'
            title={t("home.settings.logs.no_logs_available")}
            value=''
            preferred
          />
        }
        renderItem={({ item: log, index }) => {
          const time = new Date(log.timestamp).toLocaleString(i18n.language);
          return (
            <TVRow
              testID={`log-${index}`}
              title={log.message}
              titleLines={2}
              value={log.level}
              panel={{
                title: log.level,
                description: `${time}\n${log.message}`,
                about: dataText(log.data),
              }}
              preferred={index === 0}
              onPress={nothing}
            />
          );
        }}
      />
    </TVSettingsSplit>
  );
};
