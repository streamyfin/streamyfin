import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getShowApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useMemo } from "react";
import { View, type ViewStyle } from "react-native";
import type { CardData } from "@/components/cards/CardData";
import { CardPill } from "@/components/cards/CardPill";
import { CardRow } from "@/components/cards/CardRow";
import useRouter from "@/hooks/useAppRouter";
import { useEpisodeAirLabels } from "@/hooks/useEpisodeAirLabels";
import { seasonEpisodesKey } from "@/hooks/useItemQuery";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { getDownloadedEpisodesBySeasonId } from "@/utils/downloads/offline-series";
import { queryResultItems } from "@/utils/jellyfin/queryResult";

interface Props {
  item?: BaseItemDto | null;
  loading?: boolean;
  title?: string;
  style?: ViewStyle;
  containerStyle?: ViewStyle;
}

export const SeasonEpisodesCarousel: React.FC<Props> = ({
  item,
  loading,
  title,
  style,
  containerStyle,
}) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const router = useRouter();
  const isOffline = useOfflineMode();
  // Read the live (cached) downloads DB inside the query rather than the
  // provider's downloadedItems snapshot, so refetches after
  // updateDownloadedItem() reflect the latest state instead of a stale
  // refreshKey-gated snapshot. getAllDownloadedItems() is cached, so this stays cheap.
  const { getDownloadedItems } = useDownload();

  const seasonId = useMemo(() => {
    return item?.SeasonId;
  }, [item]);

  const { data: episodes, isPending } = useQuery({
    queryKey: seasonEpisodesKey(seasonId, isOffline),
    queryFn: async () => {
      if (isOffline) {
        return getDownloadedEpisodesBySeasonId(getDownloadedItems(), seasonId!);
      }
      if (!api || !user?.Id || !item?.SeriesId) return [];
      const response = await getShowApi(api).getEpisodes({
        userId: user.Id,
        seasonId: seasonId || undefined,
        seriesId: item.SeriesId,
        enableUserData: true,
        fields: [
          "ItemCounts",
          "PrimaryImageAspectRatio",
          "CanDelete",
          "MediaSourceCount",
          "Overview",
        ],
      });
      // An answer without the list (a proxy's page, an empty body) fails the
      // query rather than emptying it: a refetch keeps the episodes shown.
      return queryResultItems(response);
    },
    enabled: !!seasonId && (isOffline || (!!api && !!user?.Id)),
  });

  // An episode the library has no file for says so, rather than looking like
  // one that plays.
  const { availabilityLabel } = useEpisodeAirLabels();
  const slots = useMemo(() => {
    const episodeById = new Map(episodes?.map((e) => [e.Id, e]));
    return {
      overlay: (card: CardData) => {
        const label = availabilityLabel(episodeById.get(card.id));
        return label ? <CardPill label={label} /> : null;
      },
    };
  }, [episodes, availabilityLabel]);

  return (
    <View style={[containerStyle, style]}>
      <CardRow
        kind='wide'
        title={title}
        items={episodes ?? []}
        slots={slots}
        useEpisodePoster
        loading={loading || isPending}
        // Everything but the episode being viewed is faded back.
        selectedId={item?.Id}
        scrollToId={item?.Type === "Episode" ? item?.Id : null}
        // Swaps the item shown by the page rather than navigating.
        onPressItem={(episode) => router.setParams({ id: episode.Id })}
      />
    </View>
  );
};
