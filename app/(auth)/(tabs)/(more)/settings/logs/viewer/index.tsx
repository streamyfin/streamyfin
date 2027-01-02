import { Ionicons } from "@expo/vector-icons";
import { File, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useNavigation } from "expo-router";
import type * as SharingType from "expo-sharing";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type ColorValue,
  Platform,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import { toast } from "sonner-native";
import { CHIP_GAP } from "@/components/common/ChipRow";
import { HeaderButton } from "@/components/common/HeaderButton";
import { Text } from "@/components/common/Text";
import { FilterButton } from "@/components/filters/FilterButton";
import { Loader } from "@/components/Loader";
import { Colors } from "@/constants/Colors";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useAdjustedListBottomInset } from "@/hooks/useSafeAreaInsets";
import { type LogLevel, useLog, writeErrorLog } from "@/utils/log";

const LEVEL_COLORS = {
  INFO: Colors.infoLight,
  ERROR: Colors.dangerLight,
  DEBUG: Platform.isTV ? Colors.foreground : Colors.accent,
  WARN: Colors.warningLight,
} satisfies Record<LogLevel, ColorValue>;

// Conditionally import expo-sharing only on non-TV platforms
const Sharing = Platform.isTV
  ? null
  : (require("expo-sharing") as typeof SharingType);

// Spec: utils/logsPage.test.tsx. It cannot sit next to this file, Expo Router
// turns everything under app/ into a route.
export default function Page() {
  const navigation = useNavigation();
  const { logs } = useLog();
  const { t } = useTranslation();

  const orderFilterId = useId();
  const levelsFilterId = useId();

  const defaultLevels: LogLevel[] = ["INFO", "ERROR", "DEBUG", "WARN"];
  const codeBlockStyle = {
    backgroundColor: Colors.black,
    padding: 10,
    fontFamily: "monospace",
    maxHeight: 300,
  };

  const [loading, setLoading] = useState<boolean>(false);
  const [state, setState] = useState<Record<string, boolean>>({});
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [levels, setLevels] = useState<LogLevel[]>(defaultLevels);

  const _orderId = useId();
  const _levelsId = useId();
  const bottomInset = useAdjustedListBottomInset();
  const header = useClearHeader();

  const filteredLogs = useMemo(
    () =>
      logs
        ?.filter((log) => levels.includes(log.level))
        ?.[
          // Already in asc order as they are recorded. just reverse for desc
          order === "desc" ? "reverse" : "concat"
        ]?.(),
    [logs, order, levels],
  );

  // Sharing it as txt while its formatted allows us to share it with many more applications
  const share = useCallback(async () => {
    if (!Sharing) return;

    const logsFile = new File(Paths.document, "logs.txt");

    setLoading(true);
    try {
      await logsFile.write(JSON.stringify(filteredLogs));
      await Sharing.shareAsync(logsFile.uri, {
        mimeType: "text/plain",
        UTI: "public.plain-text",
      });
    } catch (e: any) {
      // Closing the share sheet is no failure: shareAsync resolves then too.
      writeErrorLog("Something went wrong attempting to export", e);
      toast.error(t("common.something_went_wrong"));
    } finally {
      setLoading(false);
    }
  }, [filteredLogs, Sharing, t]);

  const copyLog = useCallback(
    async (log: NonNullable<typeof logs>[number]) => {
      // Skip on builds that don't ship the expo-clipboard native module
      // (probe returns null instead of throwing); same guard as Quick Connect.
      if (!requireOptionalNativeModule("ExpoClipboard")) return;
      const Clipboard = await import("expo-clipboard");
      const text = [
        `[${log.level}] ${new Date(log.timestamp).toLocaleString()}`,
        log.message,
        log.data ? JSON.stringify(log.data, null, 2) : null,
      ]
        .filter(Boolean)
        .join("\n");
      await Clipboard.setStringAsync(text);
      toast.success(t("home.settings.logs.copied"));
    },
    [logs, t],
  );

  useEffect(() => {
    if (Platform.isTV) return;

    navigation.setOptions({
      headerRight: () =>
        loading ? (
          <Loader />
        ) : (
          <HeaderButton variant='text' onPress={share}>
            <Text className='text-foreground'>
              {t("home.settings.logs.export_logs")}
            </Text>
          </HeaderButton>
        ),
    });
  }, [share, loading]);

  return (
    <ScrollView
      // Like the sibling settings pages, let iOS auto-inset the content below the
      // transparent header (no manual header-height math). The filter bar is a
      // sticky header so it stays pinned just under the header while logs scroll.
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      stickyHeaderIndices={[0]}
      contentContainerStyle={{ paddingBottom: bottomInset }}
    >
      <View
        pointerEvents='box-none'
        className={`flex flex-row justify-end py-2 px-4 ${header.inset ? "" : "bg-black"}`}
        // On Android the chips stay below the clear header, and the logs pass
        // behind both.
        style={{
          gap: CHIP_GAP,
          ...(header.inset ? { paddingTop: header.inset + 8 } : null),
        }}
      >
        <FilterButton
          id={orderFilterId}
          queryKey='log'
          queryFn={async () => ["asc", "desc"]}
          set={(values) => setOrder(values[0])}
          values={[order]}
          title={t("library.filters.sort_order")}
          renderItemLabel={(order) => t(`library.filters.${order}`)}
        />
        <FilterButton
          id={levelsFilterId}
          queryKey='log'
          queryFn={async () => defaultLevels}
          set={setLevels}
          values={levels}
          title={t("home.settings.logs.level")}
          renderItemLabel={(level) => level}
          multiple={true}
        />
      </View>
      <View className='flex flex-col space-y-2 px-4'>
        {filteredLogs?.map((log, index) => (
          <View className='bg-surface rounded-xl p-3' key={index}>
            <TouchableOpacity
              disabled={!log.data}
              onPress={() =>
                setState((v) => ({
                  ...v,
                  [log.timestamp]: !v[log.timestamp],
                }))
              }
            >
              <View className='flex flex-row justify-between'>
                <Text
                  className='mb-1'
                  style={{ color: LEVEL_COLORS[log.level] }}
                >
                  {log.level}
                </Text>

                <Text className='text-xs text-foreground'>
                  {new Date(log.timestamp).toLocaleString()}
                </Text>
              </View>
              <Text className='text-xs text-foreground'>{log.message}</Text>
              {/* Keep the whole collapsed row tappable: the hint lives inside
                  the toggle so tapping it expands too. */}
              {log.data && !state[log.timestamp] && (
                <Text className='text-xs text-foreground-muted mt-0.5'>
                  {t("home.settings.logs.click_for_more_info")}
                </Text>
              )}
            </TouchableOpacity>

            {/* Mounted only while open: a closed row skips stringifying its payload. */}
            {log.data && state[log.timestamp] && (
              <View className='mt-2 flex flex-col space-y-2'>
                <ScrollView
                  className='rounded-xl'
                  style={codeBlockStyle}
                  nestedScrollEnabled
                >
                  {/* Only the raw payload is selectable (per request); the
                      header/message stay tap-to-toggle. */}
                  <Text selectable className='text-foreground'>
                    {JSON.stringify(log.data, null, 2)}
                  </Text>
                </ScrollView>
                {!Platform.isTV && (
                  <TouchableOpacity
                    onPress={() => copyLog(log)}
                    className='flex flex-row items-center self-end px-2 py-1'
                  >
                    <Ionicons
                      name='copy-outline'
                      size={16}
                      color={Colors.foreground}
                    />
                    <Text className='text-xs text-foreground ml-1'>
                      {t("home.settings.logs.copy")}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        ))}
        {filteredLogs?.length === 0 && (
          <Text className='text-foreground-muted'>
            {t("home.settings.logs.no_logs_available")}
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
