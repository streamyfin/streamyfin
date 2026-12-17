import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import React, { useCallback, useMemo } from "react";
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { TVSeerrBadges } from "@/components/tv/TVSeerrBadges";
import { titleOf, yearOf } from "@/utils/seerr/media";
import type {
  MovieDetails,
  MovieResult,
  PersonCreditCast,
  TvDetails,
  TvResult,
} from "@/utils/seerr/types";

/** A search or Discover result, a person's role, or details with a type. */
type PosterItem =
  | MovieResult
  | TvResult
  | PersonCreditCast
  | ((MovieDetails | TvDetails) & { mediaType: "movie" | "tv" });

export interface TVSeerrPosterCardProps<T extends PosterItem = PosterItem> {
  item: T;
  posterUrl?: string;
  canRequest: boolean;
  onPress: (item: T) => void;
  hasTVPreferredFocus?: boolean;
}

/**
 * Seerr movie/TV poster rendered through the standard TVPosterCard so
 * search and discover share the interface-wide focus style instead of a
 * bespoke glow. The TMDB result is adapted to a minimal BaseItemDto, and
 * Seerr's own badges sit over the poster, as on the phone: the type at the
 * top left, where the title stands at the top right.
 */
function SeerrPosterCard<T extends PosterItem>({
  item,
  posterUrl,
  canRequest,
  onPress,
  hasTVPreferredFocus = false,
}: TVSeerrPosterCardProps<T>) {
  const dtoItem = useMemo<BaseItemDto>(() => {
    const year = yearOf(item);
    return {
      Id: String(item.id),
      Name: titleOf(item),
      Type: item.mediaType === "movie" ? "Movie" : "Series",
      ProductionYear: Number.isNaN(year) ? undefined : year,
    };
  }, [item]);
  const handlePress = useCallback(() => onPress(item), [item, onPress]);
  const imageUrlGetter = useCallback(() => posterUrl, [posterUrl]);
  const overlay = useMemo(
    () => (
      <TVSeerrBadges
        mediaType={item.mediaType}
        status={item.mediaInfo?.status}
        canRequest={canRequest}
      />
    ),
    [item.mediaType, item.mediaInfo?.status, canRequest],
  );

  return (
    <TVPosterCard
      item={dtoItem}
      onPress={handlePress}
      hasTVPreferredFocus={hasTVPreferredFocus}
      imageUrlGetter={imageUrlGetter}
      showProgress={false}
      showWatchedIndicator={false}
      // One line, as on the phone: a row takes the height of its tallest
      // card, so one long name spread the rows apart.
      titleLines={1}
      overlay={overlay}
    />
  );
}

export const TVSeerrPosterCard = React.memo(
  SeerrPosterCard,
) as typeof SeerrPosterCard;
