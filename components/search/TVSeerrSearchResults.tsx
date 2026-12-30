import { Ionicons } from "@expo/vector-icons";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  FlatList,
  type ListRenderItem,
  Pressable,
  View,
} from "react-native";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { useTVFocusAnimation } from "@/components/tv/hooks/useTVFocusAnimation";
import { TVButton } from "@/components/tv/TVButton";
import { TVSeerrPosterCard } from "@/components/tv/TVSeerrPosterCard";
import { SEERR_BLOCKED_OPACITY } from "@/constants/Seerr";
import {
  TVHorizontalListBatching,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import type { SeerrApi } from "@/hooks/useSeerr";
import type { MovieResult, PersonResult, TvResult } from "@/utils/seerr/types";

const SCALE_PADDING = 20;

interface TVSeerrPersonPosterProps {
  item: PersonResult;
  posterUrl?: string;
  onPress: (item: PersonResult) => void;
  hasTVPreferredFocus?: boolean;
}

const TVSeerrPersonPoster: React.FC<TVSeerrPersonPosterProps> = ({
  item,
  posterUrl,
  onPress,
  hasTVPreferredFocus = false,
}) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation();

  const handlePress = useCallback(() => onPress(item), [item, onPress]);

  return (
    <Pressable
      onPress={handlePress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            width: 160,
            alignItems: "center",
            shadowColor: "#fff",
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: focused ? 0.4 : 0,
            shadowRadius: focused ? 12 : 0,
          },
        ]}
      >
        <View
          style={{
            width: 140,
            height: 140,
            borderRadius: 70,
            overflow: "hidden",
            backgroundColor: "rgba(255,255,255,0.1)",
            borderWidth: focused ? 3 : 0,
            borderColor: "#fff",
          }}
        >
          {posterUrl ? (
            <Image
              source={{ uri: posterUrl }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              cachePolicy='memory-disk'
            />
          ) : (
            <View
              style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Ionicons name='person' size={56} color='rgba(255,255,255,0.4)' />
            </View>
          )}
        </View>
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? "#fff" : "rgba(255,255,255,0.9)",
            fontWeight: "600",
            marginTop: 12,
            textAlign: "center",
          }}
          numberOfLines={2}
        >
          {item.name}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

interface TVSeerrTitleSectionProps<T> {
  seerrApi?: SeerrApi;
  permissions: number;
  title: string;
  items: T[];
  isFirstSection?: boolean;
  onItemPress: (item: T) => void;
}

const TVSeerrTitleSection = <T extends MovieResult | TvResult>({
  seerrApi,
  permissions,
  title,
  items,
  isFirstSection = false,
  onItemPress,
}: TVSeerrTitleSectionProps<T>) => {
  const typography = useScaledTVTypography();
  const sizes = useScaledTVSizes();
  const renderItem = useCallback<ListRenderItem<T>>(
    ({ item, index }) => (
      <TVSeerrPosterCard
        item={item}
        seerrApi={seerrApi}
        permissions={permissions}
        onPress={onItemPress}
        hasTVPreferredFocus={isFirstSection && index === 0}
      />
    ),
    [seerrApi, permissions, onItemPress, isFirstSection],
  );
  if (!items || items.length === 0) return null;

  return (
    <View style={{ marginBottom: 24 }}>
      <Text
        style={{
          fontSize: typography.heading,
          fontWeight: "bold",
          color: "#FFFFFF",
          marginBottom: 16,
          marginLeft: sizes.padding.horizontal,
        }}
      >
        {title}
      </Text>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => item.id.toString()}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: sizes.padding.horizontal,
          paddingVertical: SCALE_PADDING,
          gap: 20,
        }}
        style={{ overflow: "visible" }}
        {...TVHorizontalListBatching}
        removeClippedSubviews={false}
        renderItem={renderItem}
      />
    </View>
  );
};

interface TVSeerrPersonSectionProps {
  seerrApi?: SeerrApi;
  title: string;
  items: PersonResult[];
  isFirstSection?: boolean;
  onItemPress: (item: PersonResult) => void;
}

const TVSeerrPersonSection: React.FC<TVSeerrPersonSectionProps> = ({
  seerrApi,
  title,
  items,
  isFirstSection = false,
  onItemPress,
}) => {
  const typography = useScaledTVTypography();
  const sizes = useScaledTVSizes();
  const renderItem = useCallback<ListRenderItem<PersonResult>>(
    ({ item, index }) => (
      <TVSeerrPersonPoster
        item={item}
        posterUrl={
          item.profilePath
            ? seerrApi?.imageProxy(item.profilePath, "w185")
            : undefined
        }
        onPress={onItemPress}
        hasTVPreferredFocus={isFirstSection && index === 0}
      />
    ),
    [seerrApi, onItemPress, isFirstSection],
  );
  if (!items || items.length === 0) return null;

  return (
    <View style={{ marginBottom: 24 }}>
      <Text
        style={{
          fontSize: typography.heading,
          fontWeight: "bold",
          color: "#FFFFFF",
          marginBottom: 16,
          marginLeft: sizes.padding.horizontal,
        }}
      >
        {title}
      </Text>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => item.id.toString()}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: sizes.padding.horizontal,
          paddingVertical: SCALE_PADDING,
          gap: 20,
        }}
        style={{ overflow: "visible" }}
        {...TVHorizontalListBatching}
        removeClippedSubviews={false}
        renderItem={renderItem}
      />
    </View>
  );
};

export interface TVSeerrSearchResultsProps {
  seerrApi?: SeerrApi;
  permissions: number;
  movieResults: MovieResult[];
  tvResults: TvResult[];
  personResults: PersonResult[];
  loading: boolean;
  failed: boolean;
  /** A retry of the failed search is on its way. */
  retrying: boolean;
  /** The results are those of a retry, whose button had the focus. */
  retried: boolean;
  onRetry: () => void;
  onMoviePress: (item: MovieResult) => void;
  onTvPress: (item: TvResult) => void;
  onPersonPress: (item: PersonResult) => void;
}

export const TVSeerrSearchResults: React.FC<TVSeerrSearchResultsProps> = ({
  seerrApi,
  permissions,
  movieResults,
  tvResults,
  personResults,
  loading,
  failed,
  retrying,
  retried,
  onRetry,
  onMoviePress,
  onTvPress,
  onPersonPress,
}) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();

  if (loading) {
    return null;
  }

  // Never asks for the focus: the native search field has it while typing. A
  // retry only dims the button: disabled, it would send the focus away.
  if (failed) {
    return (
      <View style={{ alignItems: "center", paddingTop: 40, gap: 16 }}>
        <Text style={{ fontSize: typography.body, color: "#9CA3AF" }}>
          {t("seerr.search_unavailable")}
        </Text>
        <TVButton
          variant='secondary'
          onPress={() => {
            if (!retrying) onRetry();
          }}
          style={retrying ? { opacity: SEERR_BLOCKED_OPACITY } : undefined}
        >
          <Text
            style={{
              fontSize: typography.callout,
              fontWeight: "bold",
              color: "#FFFFFF",
            }}
          >
            {t("home.retry")}
          </Text>
        </TVButton>
      </View>
    );
  }

  return (
    <View>
      {/* No section requests `hasTVPreferredFocus` while typing: the native
          search field keeps the focus, otherwise the first result would re-grab
          it on every keystroke as results re-render. The user navigates down to
          the grid manually. After a retry, the first result takes the focus its
          button had. */}
      <TVSeerrTitleSection
        seerrApi={seerrApi}
        permissions={permissions}
        title={t("search.request_movies")}
        items={movieResults}
        isFirstSection={retried}
        onItemPress={onMoviePress}
      />
      <TVSeerrTitleSection
        seerrApi={seerrApi}
        permissions={permissions}
        title={t("search.request_series")}
        items={tvResults}
        isFirstSection={retried && movieResults.length === 0}
        onItemPress={onTvPress}
      />
      <TVSeerrPersonSection
        seerrApi={seerrApi}
        title={t("search.actors")}
        items={personResults}
        isFirstSection={
          retried && movieResults.length === 0 && tvResults.length === 0
        }
        onItemPress={onPersonPress}
      />
    </View>
  );
};
