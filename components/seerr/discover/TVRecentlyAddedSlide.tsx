import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { TVSeerrRow } from "@/components/seerr/discover/TVSeerrRow";
import {
  TVSeerrPosterCard,
  type TVSeerrPosterCardProps,
} from "@/components/tv/TVSeerrPosterCard";
import { useScaledTVSizes } from "@/constants/TVSizes";
import useRouter from "@/hooks/useAppRouter";
import type { SeerrApi } from "@/hooks/useSeerr";
import {
  useSeerrRecentlyAdded,
  useSeerrTitleDetails,
} from "@/hooks/useSeerrDiscoverData";
import { canRequest } from "@/utils/seerr/requests";
import {
  type DiscoverSlider,
  DiscoverSliderType,
  type MediaInfo,
} from "@/utils/seerr/types";

/** A title the library gained, as a poster like the other rows draw. */
const TVRecentlyAddedCard: React.FC<{
  media: MediaInfo;
  seerrApi?: SeerrApi;
  permissions: number;
  onPress: TVSeerrPosterCardProps["onPress"];
  hasTVPreferredFocus: boolean;
}> = ({ media, seerrApi, permissions, onPress, hasTVPreferredFocus }) => {
  const sizes = useScaledTVSizes();

  const { data: details } = useSeerrTitleDetails(
    seerrApi,
    media.mediaType,
    media.tmdbId,
  );
  const item = useMemo(
    () =>
      details && { ...details, mediaType: media.mediaType, id: media.tmdbId },
    [details, media.mediaType, media.tmdbId],
  );

  // The poster's own width while its title loads, so the row does not jump.
  if (!item) return <View style={{ width: sizes.posters.poster }} />;
  return (
    <TVSeerrPosterCard
      item={item}
      posterUrl={
        item.posterPath
          ? seerrApi?.imageProxy(item.posterPath, "w342")
          : undefined
      }
      canRequest={canRequest(item, permissions)}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onPress={onPress}
    />
  );
};

/**
 * Seerr's recently added row (RecentlyAddedSlider) on the TV, as the phone
 * has it: the twenty titles the library gained last, for those who manage
 * requests or may see what was added.
 */
export const TVRecentlyAddedSlide: React.FC<{
  slide: DiscoverSlider;
  isFirstSlide?: boolean;
}> = ({ slide, isFirstSlide = false }) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { visible, media, seerrApi, seerrUser } = useSeerrRecentlyAdded();
  const permissions = seerrUser?.permissions ?? 0;
  const handleItemPress = useCallback<TVSeerrPosterCardProps["onPress"]>(
    (item) =>
      router.push({
        pathname: "/(auth)/(tabs)/(search)/seerr/page",
        params: { id: String(item.id), mediaType: item.mediaType },
      }),
    [router],
  );
  const renderItem = useCallback(
    (item: MediaInfo, index: number) => (
      <TVRecentlyAddedCard
        media={item}
        seerrApi={seerrApi}
        permissions={permissions}
        onPress={handleItemPress}
        hasTVPreferredFocus={isFirstSlide && index === 0}
      />
    ),
    [seerrApi, permissions, handleItemPress, isFirstSlide],
  );

  if (!visible || !media?.results?.length) return null;

  return (
    <TVSeerrRow
      title={t(
        `search.${DiscoverSliderType[slide.type].toString().toLowerCase()}`,
      )}
      data={media.results}
      keyExtractor={(item) => item.id.toString()}
      renderItem={renderItem}
    />
  );
};
