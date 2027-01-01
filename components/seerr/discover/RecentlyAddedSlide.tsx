import type React from "react";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import SeerrPoster from "@/components/posters/SeerrPoster";
import Slide, { type SlideProps } from "@/components/seerr/discover/Slide";
import type { SeerrApi } from "@/hooks/useSeerr";
import {
  useSeerrRecentlyAdded,
  useSeerrTitleDetails,
} from "@/hooks/useSeerrDiscoverData";
import { type MediaInfo } from "@/utils/seerr/types";

/** A title the library gained, as a poster like the other rows draw. */
const RecentlyAddedPoster: React.FC<{
  media: MediaInfo;
  seerrApi?: SeerrApi;
}> = ({ media, seerrApi }) => {
  const { data: details } = useSeerrTitleDetails(
    seerrApi,
    media.mediaType,
    media.tmdbId,
  );

  // The poster's own width while its title loads, so the row does not jump.
  if (!details) return <View className='w-28 mr-2' />;
  return <SeerrPoster item={details} />;
};

/**
 * Seerr's recently added row (RecentlyAddedSlider): the twenty titles the
 * library gained last, as posters with their type and their status, for
 * those who manage requests or may see what was added.
 */
const RecentlyAddedSlide: React.FC<SlideProps & ViewProps> = ({
  slide,
  ...props
}) => {
  const { visible, media, seerrApi } = useSeerrRecentlyAdded();

  if (!visible || !media?.results?.length) return null;

  return (
    <Slide
      {...props}
      slide={slide}
      data={media.results}
      keyExtractor={(item) => item.id.toString()}
      renderItem={(item: MediaInfo) => (
        <RecentlyAddedPoster media={item} seerrApi={seerrApi} />
      )}
    />
  );
};

export default RecentlyAddedSlide;
