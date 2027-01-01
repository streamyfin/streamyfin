import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { StyleProp, ViewStyle } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import { ScrollView } from "react-native-gesture-handler";
import { Text } from "@/components/common/Text";
import type {
  DownloadDecisions,
  ItemDecision,
} from "@/hooks/useDownloadDecisions";
import { transcodeReasonLabel } from "@/utils/jellyfin/transcodeReasonLabel";

// About eight rows: a series can list dozens, and the sheet must keep
// Download on screen.
const LIST_MAX_HEIGHT = 200;

const pad = (value: number) => String(value).padStart(2, "0");

/** S01E03 for an episode, its name for anything else. */
const itemLabel = (item: BaseItemDto) =>
  item.ParentIndexNumber != null && item.IndexNumber != null
    ? `S${pad(item.ParentIndexNumber)}E${pad(item.IndexNumber)}`
    : (item.Name ?? "");

const reasonsOf = (t: TFunction, decision: ItemDecision) =>
  decision.decision?.kind === "transcode"
    ? decision.decision.reasons
        .map((reason) => transcodeReasonLabel(t, reason))
        .join(", ")
    : "";

/** Why a file over the picked quality is transcoded, which is what was asked for. */
const QUALITY_REASONS = new Set([
  "ContainerBitrateExceedsLimit",
  "VideoBitrateNotSupported",
]);

/**
 * What the choices of the download sheet get from the server besides what they
 * ask for: a transcode where the original was picked, or one with another
 * reason than the quality, such as subtitles burned in. Nothing while all of it
 * comes down as chosen, nor before that is known. One item reads as a sentence;
 * several as a count, which opens into the items it is about.
 */
export function DownloadDecisionSummary({
  decisions,
  isCapped,
  style,
}: {
  decisions: DownloadDecisions;
  /** A quality below the original is picked. */
  isCapped: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  // The count moves as the answers come in: it is given once, at the end.
  if (decisions.checked < decisions.total) return null;
  const notDirect = decisions.items.filter(
    ({ status, decision }) =>
      status === "failed" ||
      (decision?.kind === "transcode" &&
        !(
          isCapped &&
          decision.reasons.length > 0 &&
          decision.reasons.every((reason) => QUALITY_REASONS.has(reason))
        )),
  );
  if (notDirect.length === 0) return null;

  if (decisions.total === 1) {
    const [only] = notDirect;
    const hasReasons =
      only.decision?.kind === "transcode" && only.decision.reasons.length > 0;
    return (
      <View style={style}>
        <Text
          className={`text-sm ${only.status === "failed" ? "text-foreground-muted" : "text-warning-light"}`}
        >
          {only.status === "failed"
            ? t("item_card.download.decision_failed")
            : hasReasons
              ? t("item_card.download.decision_transcode", {
                  reasons: reasonsOf(t, only),
                })
              : t("item_card.download.decision_transcode_no_reason")}
        </Text>
      </View>
    );
  }

  // Neutral when every check failed: nothing is known to be transcoded then.
  const countColor =
    decisions.transcode > 0 ? "text-warning-light" : "text-foreground-muted";

  return (
    <View style={style}>
      <TouchableOpacity
        accessibilityRole='button'
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((open) => !open)}
      >
        <View className='flex flex-row items-center'>
          <Text className={`text-sm ${countColor}`}>
            {t("item_card.download.decisions_summary", {
              direct: decisions.direct,
              transcode: decisions.transcode,
            })}
          </Text>
          <Text className='text-sm text-foreground-muted ml-2'>
            {expanded ? "▾" : "›"}
          </Text>
        </View>
        {decisions.failed > 0 && (
          <Text className='text-sm text-foreground-muted'>
            {t("item_card.download.decisions_failed", {
              failed: decisions.failed,
            })}
          </Text>
        )}
      </TouchableOpacity>
      {expanded && (
        <ScrollView
          testID='download-decisions-list'
          style={{ maxHeight: LIST_MAX_HEIGHT }}
          nestedScrollEnabled
        >
          {notDirect.map((item) => (
            <Text
              key={item.item.Id ?? itemLabel(item.item)}
              className='text-xs text-foreground-muted mt-1'
            >
              {`${itemLabel(item.item)}  ${
                item.status === "failed"
                  ? t("item_card.download.decision_failed")
                  : reasonsOf(t, item) ||
                    t("item_card.download.decision_transcode_no_reason")
              }`}
            </Text>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
