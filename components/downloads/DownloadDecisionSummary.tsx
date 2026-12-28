import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type StyleProp,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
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

/**
 * What the download sheet's choices will get from the server: the original
 * file or a transcode, and why. One item reads as a sentence; several as a
 * count, which opens into the items that will not come down as they are.
 */
export function DownloadDecisionSummary({
  decisions,
  style,
}: {
  decisions: DownloadDecisions;
  // The sheet's space-y column spaces its children through this.
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  if (decisions.total === 0) return null;

  if (decisions.total === 1) {
    const only = decisions.items[0];
    if (only.status === "failed") {
      return (
        <View style={style}>
          <Text className='text-sm text-foreground-muted'>
            {t("item_card.download.decision_failed")}
          </Text>
        </View>
      );
    }
    if (only.decision?.kind === "direct") {
      return (
        <View style={style}>
          <Text className='text-sm text-success-light'>
            {t("item_card.download.decision_direct")}
          </Text>
        </View>
      );
    }
    if (only.decision?.kind === "transcode") {
      return (
        <View style={style}>
          <Text className='text-sm text-warning-light'>
            {only.decision.reasons.length > 0
              ? t("item_card.download.decision_transcode", {
                  reasons: reasonsOf(t, only),
                })
              : t("item_card.download.decision_transcode_no_reason")}
          </Text>
        </View>
      );
    }
    return (
      <View style={style}>
        <Text className='text-sm text-foreground-muted'>
          {t("item_card.download.decision_checking")}
        </Text>
      </View>
    );
  }

  if (decisions.checked < decisions.total) {
    return (
      <View style={style}>
        <Text className='text-sm text-foreground-muted'>
          {t("item_card.download.decisions_progress", {
            checked: decisions.checked,
            total: decisions.total,
          })}
        </Text>
      </View>
    );
  }

  const notDirect = decisions.items.filter(
    (item) => item.status === "failed" || item.decision?.kind === "transcode",
  );
  const expandable = notDirect.length > 0;
  // Neutral when every check failed: green would read as all original files.
  const countColor =
    decisions.transcode > 0
      ? "text-warning-light"
      : decisions.direct > 0
        ? "text-success-light"
        : "text-foreground-muted";

  return (
    <View style={style}>
      <TouchableOpacity
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityState={expandable ? { expanded } : undefined}
        disabled={!expandable}
        onPress={() => setExpanded((open) => !open)}
      >
        <View className='flex flex-row items-center'>
          <Text className={`text-sm ${countColor}`}>
            {t("item_card.download.decisions_summary", {
              direct: decisions.direct,
              transcode: decisions.transcode,
            })}
          </Text>
          {expandable && (
            <Text className='text-sm text-foreground-muted ml-2'>
              {expanded ? "▾" : "›"}
            </Text>
          )}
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
              className='text-xs text-foreground-soft mt-1'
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
