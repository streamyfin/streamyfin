import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { Image } from "expo-image";
import type React from "react";
import { Fragment, type ReactNode } from "react";
import { TouchableOpacity, View } from "react-native";
import { AwardsBadge } from "@/components/AwardsBadge";
import { Text } from "@/components/common/Text";
import useRouter from "@/hooks/useAppRouter";
import { runtimeTicksToMinutes } from "@/utils/time";

/** From this critic score on, Rotten Tomatoes calls a title fresh. */
const FRESH_MIN_SCORE = 60;

interface Props {
  item: BaseItemDto;
}

/** The name of a movie or an episode, centered like an album's, with one line of facts under it. */
export const ItemHeader: React.FC<Props> = ({ item }) => {
  const router = useRouter();
  const isEpisode = item.Type === "Episode";

  const facts: ReactNode[] = [];
  if (isEpisode && item.ParentIndexNumber != null && item.IndexNumber != null)
    facts.push(`S${item.ParentIndexNumber} E${item.IndexNumber}`);
  if (item.ProductionYear) facts.push(String(item.ProductionYear));
  if (item.RunTimeTicks) facts.push(runtimeTicksToMinutes(item.RunTimeTicks));
  if (item.OfficialRating) facts.push(item.OfficialRating);
  if (item.CommunityRating)
    facts.push(
      <>
        <Ionicons name='star' size={13} color='gold' />{" "}
        {item.CommunityRating.toFixed(1)}
      </>,
    );

  return (
    <View className='items-center px-2'>
      <Text
        selectable
        accessibilityRole='header'
        className='text-white text-2xl font-bold text-center'
      >
        {item.Name}
      </Text>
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
        <Text className='text-white/70 text-sm text-center'>
          {facts.map((fact, index) => (
            <Fragment key={index}>
              {index > 0 && " · "}
              {fact}
            </Fragment>
          ))}
        </Text>
        {item.CriticRating ? (
          <>
            <Text className='text-white/70 text-sm'>{" · "}</Text>
            <Image
              source={
                item.CriticRating < FRESH_MIN_SCORE
                  ? require("@/assets/images/rt_rotten.svg")
                  : require("@/assets/images/rt_fresh.svg")
              }
              style={{ width: 13, height: 13, marginRight: 4 }}
            />
            <Text className='text-white/70 text-sm'>{item.CriticRating}</Text>
          </>
        ) : null}
      </View>
      <AwardsBadge item={item} style={{ alignSelf: "center", marginTop: 8 }} />
    </View>
  );
};
