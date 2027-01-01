import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { Image } from "expo-image";
import type React from "react";
import { Fragment, type ReactNode, useState } from "react";
import { TouchableOpacity, View } from "react-native-css/components";
import { AwardsBadge } from "@/components/AwardsBadge";
import { Image as ServerImage } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { TITLE_BLOCK_HEIGHT } from "@/constants/TintedPage";
import useRouter from "@/hooks/useAppRouter";
import { useLogoReadable } from "@/hooks/useLogoReadable";
import { episodeCode } from "@/utils/episodeLabel";
import { runtimeTicksToMinutes } from "@/utils/time";

/** From this critic score on, Rotten Tomatoes calls a title fresh. */
const FRESH_MIN_SCORE = 60;

/** The box a logo is fitted in: a wide one stops at its width, a tall one at its height. */
const LOGO_MAX_WIDTH = 270;
const LOGO_MAX_HEIGHT = 96;

interface Props {
  item: BaseItemDto;
  /** Drawn in place of the name, unless it is too close to the page's color. */
  logoUrl?: string | null;
  /** The page's color behind the title; null until it is read. */
  pageColor?: string | null;
  /** In place of the year the item came out. */
  years?: string;
}

/** The name of a movie or an episode, centered like an album's, with one line of facts under it. */
export const ItemHeader: React.FC<Props> = ({
  item,
  logoUrl,
  pageColor = null,
  years,
}) => {
  const router = useRouter();
  // A logo that does not load leaves the name.
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  // A low, wide logo would leave a gap in a box as high as the highest.
  const [logoHeight, setLogoHeight] = useState(LOGO_MAX_HEIGHT);
  const isReadable = useLogoReadable(item, !!logoUrl, pageColor);
  const logo =
    logoUrl && logoUrl !== failedLogo && isReadable !== false ? logoUrl : null;
  const isEpisode = item.Type === "Episode";

  const facts: ReactNode[] = [];
  const code = isEpisode ? episodeCode(item, " ") : "";
  if (code) facts.push(code);
  const year = years ?? item.ProductionYear?.toString();
  if (year) facts.push(year);
  if (item.Type !== "Series" && item.RunTimeTicks)
    facts.push(runtimeTicksToMinutes(item.RunTimeTicks));
  if (item.OfficialRating) facts.push(item.OfficialRating);
  if (item.CommunityRating)
    facts.push(
      <>
        <Ionicons name='star' size={13} color={Colors.warningLight} />{" "}
        {item.CommunityRating.toFixed(1)}
      </>,
    );

  return (
    <View
      testID='item-header'
      className='items-center justify-end px-2'
      style={{ height: TITLE_BLOCK_HEIGHT }}
    >
      {logo ? (
        <ServerImage
          source={{ uri: logo }}
          accessible
          accessibilityRole='header'
          accessibilityLabel={item.Name ?? undefined}
          style={{
            width: LOGO_MAX_WIDTH,
            height: logoHeight,
            marginBottom: 8,
            // Loads meanwhile, and does not turn into the name in view.
            opacity: isReadable ? 1 : 0,
          }}
          contentFit='contain'
          onLoad={({ source }) =>
            setLogoHeight(
              Math.min(
                LOGO_MAX_HEIGHT,
                (LOGO_MAX_WIDTH * source.height) / source.width,
              ),
            )
          }
          onError={() => setFailedLogo(logo)}
        />
      ) : (
        <Text
          selectable
          accessibilityRole='header'
          className='text-white text-2xl font-bold text-center'
        >
          {item.Name}
        </Text>
      )}
      {isEpisode && item.SeriesName ? (
        <TouchableOpacity
          className='mt-1'
          accessibilityRole='button'
          onPress={() =>
            router.push(
              `/(auth)/series/${item.SeriesId}?seasonIndex=${item.ParentIndexNumber}`,
            )
          }
        >
          <Text className='text-white text-base font-medium text-center'>
            {item.SeriesName}
          </Text>
        </TouchableOpacity>
      ) : null}
      <View className='flex-row items-center justify-center mt-1'>
        <Text className='text-white/90 text-sm text-center'>
          {facts.map((fact, index) => (
            <Fragment key={index}>
              {index > 0 && " · "}
              {fact}
            </Fragment>
          ))}
        </Text>
        {item.CriticRating ? (
          <>
            <Text className='text-white/90 text-sm'>{" · "}</Text>
            <Image
              source={
                item.CriticRating < FRESH_MIN_SCORE
                  ? require("@/assets/images/rt_rotten.svg")
                  : require("@/assets/images/rt_fresh.svg")
              }
              style={{ width: 13, height: 13, marginRight: 4 }}
            />
            <Text className='text-white/90 text-sm'>{item.CriticRating}</Text>
          </>
        ) : null}
      </View>
      <AwardsBadge item={item} plain />
    </View>
  );
};
