import { Ionicons } from "@expo/vector-icons";
import type { BottomSheetModalMethods } from "@gorhom/bottom-sheet/lib/typescript/types";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Linking,
  TouchableOpacity,
  View,
  type ViewProps,
} from "react-native";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import ReportIssueModal from "@/components/seerr/ReportIssueModal";
import { SeerrIssueColors } from "@/constants/Colors";
import { useSeerrIssueTarget } from "@/hooks/useSeerrIssueTarget";
import type { MovieDetails, TvDetails } from "@/utils/seerr/types";

interface Props extends ViewProps {
  item: BaseItemDto | MovieDetails | TvDetails;
}

const jellyfinItem = (
  item: BaseItemDto | MovieDetails | TvDetails,
): BaseItemDto | undefined => ("Type" in item ? item : undefined);

export const ItemActions = ({ item, ...props }: Props) => {
  const { t } = useTranslation();
  const reportModalRef = useRef<BottomSheetModalMethods>(null);
  // Seerr's own page already has its report button. This resolves only the
  // Jellyfin library pages the feature was added for.
  const { target } = useSeerrIssueTarget(jellyfinItem(item));

  const trailerLink = useMemo(() => {
    if ("RemoteTrailers" in item && item.RemoteTrailers?.[0]?.Url) {
      return item.RemoteTrailers[0].Url;
    }

    if ("relatedVideos" in item) {
      return item.relatedVideos?.find((video) => video.type === "Trailer")?.url;
    }

    return undefined;
  }, [item]);

  const openTrailer = useCallback(async () => {
    if (!trailerLink) {
      Alert.alert(t("common.no_trailer_available"));
      return;
    }

    try {
      await Linking.openURL(trailerLink);
    } catch (error) {
      console.error("Failed to open trailer link:", error);
    }
  }, [trailerLink, t]);

  return (
    <View className='flex-row items-center' style={{ gap: 16 }} {...props}>
      {target && (
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("seerr.report_issue_button")}
          onPress={() => reportModalRef.current?.present()}
        >
          <Ionicons
            name='warning-outline'
            size={24}
            color={SeerrIssueColors.border}
          />
        </TouchableOpacity>
      )}
      {trailerLink && (
        <TouchableOpacity onPress={openTrailer}>
          <HeaderIcon name='trailer' />
        </TouchableOpacity>
      )}
      {target && (
        <ReportIssueModal
          ref={reportModalRef}
          mediaId={target.mediaId}
          mediaType={target.mediaType}
          title={target.title}
          seasonNumber={target.seasonNumber}
          episodeNumber={target.episodeNumber}
          seasons={target.seasons}
        />
      )}
    </View>
  );
};
