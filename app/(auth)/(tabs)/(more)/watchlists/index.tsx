import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useAtomValue } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, RefreshControl, TouchableOpacity, View } from "react-native";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { watchlistTypeLabel } from "@/components/watchlists/watchlistOptions";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  useStreamystatsEnabled,
  useWatchlistsQuery,
} from "@/hooks/useWatchlists";
import { userAtom } from "@/providers/JellyfinProvider";
import type { StreamystatsWatchlist } from "@/utils/streamystats/types";

interface WatchlistCardProps {
  watchlist: StreamystatsWatchlist;
  isOwner: boolean;
  onPress: () => void;
}

const WatchlistCard: React.FC<WatchlistCardProps> = ({
  watchlist,
  isOwner,
  onPress,
}) => {
  const { t } = useTranslation();

  return (
    <TouchableOpacity
      onPress={onPress}
      className='bg-surface rounded-xl p-4 mx-4 mb-3'
      activeOpacity={0.7}
    >
      <View className='flex-row items-center justify-between mb-2'>
        <Text className='text-lg font-semibold flex-1' numberOfLines={1}>
          {watchlist.name}
        </Text>
        <View className='flex-row items-center gap-2'>
          {isOwner && (
            <View className='bg-primary-subtle px-2 py-1 rounded'>
              <Text className='text-accent text-xs'>{t("watchlists.you")}</Text>
            </View>
          )}
          <Ionicons
            name={watchlist.isPublic ? "globe-outline" : "lock-closed-outline"}
            size={16}
            color={Colors.foregroundMuted}
          />
        </View>
      </View>

      {watchlist.description && (
        <Text className='text-foreground-muted text-sm mb-2' numberOfLines={2}>
          {watchlist.description}
        </Text>
      )}

      <View className='flex-row items-center gap-4'>
        <View className='flex-row items-center gap-1'>
          <Ionicons
            name='film-outline'
            size={14}
            color={Colors.foregroundMuted}
          />
          <Text className='text-foreground-muted text-sm'>
            {t("watchlists.item_count", { count: watchlist.itemCount ?? 0 })}
          </Text>
        </View>
        {watchlist.allowedItemType && (
          <View className='bg-surface-raised px-2 py-0.5 rounded'>
            <Text className='text-foreground-muted text-xs'>
              {watchlistTypeLabel(t, watchlist.allowedItemType)}
            </Text>
          </View>
        )}
      </View>
    </TouchableOpacity>
  );
};

const EmptyState: React.FC<{ onCreatePress: () => void }> = ({
  onCreatePress: _onCreatePress,
}) => {
  const { t } = useTranslation();

  return (
    <View className='flex-1 items-center justify-center px-8'>
      <Ionicons
        name='list-outline'
        size={64}
        color={Colors.foregroundDisabled}
      />
      <Text className='text-xl font-semibold mt-4 text-center'>
        {t("watchlists.empty_title")}
      </Text>
      <Text className='text-foreground-muted text-center mt-2 mb-6'>
        {t("watchlists.empty_description")}
      </Text>
    </View>
  );
};

const NotConfiguredState: React.FC = () => {
  const { t } = useTranslation();
  const router = useRouter();

  return (
    <View className='flex-1 items-center justify-center px-8'>
      <Ionicons
        name='settings-outline'
        size={64}
        color={Colors.foregroundDisabled}
      />
      <Text className='text-xl font-semibold mt-4 text-center'>
        {t("watchlists.not_configured_title")}
      </Text>
      <Text className='text-foreground-muted text-center mt-2 mb-6'>
        {t("watchlists.not_configured_description")}
      </Text>
      <Button
        onPress={() =>
          router.push({
            pathname: "/settings/integrations",
            params: { group: "streamystats" },
          })
        }
        className='px-6'
      >
        <Text className='text-white font-semibold'>
          {t("watchlists.go_to_settings")}
        </Text>
      </Button>
    </View>
  );
};

const LoadFailedState: React.FC<{
  onRetry: () => void;
  retrying: boolean;
}> = ({ onRetry, retrying }) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  // docs/conventions/tv.md: no purple accent on TV, and TV text follows the
  // TV type scale. The TV home's own Retry is drawn the same way.
  const isTV = Platform.isTV;

  return (
    <View className='flex-1 items-center justify-center px-8'>
      <Ionicons
        name='cloud-offline-outline'
        size={64}
        color={Colors.foregroundDisabled}
      />
      <Text
        className='text-xl font-semibold mt-4 text-center'
        style={isTV ? { fontSize: typography.title } : undefined}
      >
        {t("watchlists.load_failed_title")}
      </Text>
      <Text
        className='text-foreground-muted text-center mt-2 mb-6'
        style={isTV ? { fontSize: typography.body } : undefined}
      >
        {t("watchlists.load_failed_description")}
      </Text>
      {/* Stays mounted while the lists are asked for again, so the focus
          a TV gave it stays on it. */}
      <Button
        onPress={onRetry}
        loading={retrying}
        color={isTV ? "black" : undefined}
        className='px-6'
      >
        {isTV && retrying ? (
          <Loader />
        ) : (
          <Text
            className={`font-semibold ${isTV ? "text-foreground" : "text-white"}`}
          >
            {t("home.retry")}
          </Text>
        )}
      </Button>
    </View>
  );
};

export default function WatchlistsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const user = useAtomValue(userAtom);
  const streamystatsEnabled = useStreamystatsEnabled();
  const {
    data: watchlists,
    isLoading,
    isFetching,
    errorUpdateCount,
    refetch,
  } = useWatchlistsQuery();
  // A query that failed with no list stays failed while it is asked for
  // again: query-core puts it back to pending meanwhile, and swapping the
  // page for the loader unmounted the Retry a TV had focused.
  const failed = !watchlists && errorUpdateCount > 0;
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const handleCreatePress = useCallback(() => {
    router.push("/watchlists/create");
  }, [router]);

  const handleWatchlistPress = useCallback(
    (watchlistId: number) => {
      router.push(`/watchlists/${watchlistId}`);
    },
    [router],
  );

  // Separate watchlists into "mine" and "public"
  const { myWatchlists, publicWatchlists } = useMemo(() => {
    if (!watchlists) return { myWatchlists: [], publicWatchlists: [] };

    const mine: StreamystatsWatchlist[] = [];
    const pub: StreamystatsWatchlist[] = [];

    for (const w of watchlists) {
      if (w.userId === user?.Id) {
        mine.push(w);
      } else {
        pub.push(w);
      }
    }

    return { myWatchlists: mine, publicWatchlists: pub };
  }, [watchlists, user?.Id]);

  // Combine into sections for FlashList
  const sections = useMemo(() => {
    const result: Array<
      | { type: "header"; title: string }
      | { type: "watchlist"; data: StreamystatsWatchlist; isOwner: boolean }
    > = [];

    if (myWatchlists.length > 0) {
      result.push({ type: "header", title: t("watchlists.my_watchlists") });
      for (const w of myWatchlists) {
        result.push({ type: "watchlist", data: w, isOwner: true });
      }
    }

    if (publicWatchlists.length > 0) {
      result.push({ type: "header", title: t("watchlists.public_watchlists") });
      for (const w of publicWatchlists) {
        result.push({ type: "watchlist", data: w, isOwner: false });
      }
    }

    return result;
  }, [myWatchlists, publicWatchlists, t]);

  if (!streamystatsEnabled) {
    return <NotConfiguredState />;
  }

  // A query that gave up has no list either: without this the page said the
  // server had none. Covered by components/watchlists/watchlistsPage.test.tsx.
  if (failed) {
    return (
      <LoadFailedState onRetry={() => void refetch()} retrying={isFetching} />
    );
  }

  // The list is empty until the Streamystats server answers, which left a
  // blank page. Covered by components/watchlists/watchlistsPage.test.tsx.
  if (isLoading && !watchlists) {
    return (
      <View
        testID='watchlists-loading'
        className='flex-1 items-center justify-center'
      >
        <Loader />
      </View>
    );
  }

  if (!isLoading && (!watchlists || watchlists.length === 0)) {
    return <EmptyState onCreatePress={handleCreatePress} />;
  }

  return (
    <FlashList
      data={sections}
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingTop: Platform.OS === "android" ? 10 : 0,
        paddingBottom: 100,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
      }
      renderItem={({ item }) => {
        if (item.type === "header") {
          return (
            <Text className='text-lg font-bold px-4 pt-4 pb-2'>
              {item.title}
            </Text>
          );
        }

        return (
          <WatchlistCard
            watchlist={item.data}
            isOwner={item.isOwner}
            onPress={() => handleWatchlistPress(item.data.id)}
          />
        );
      }}
      getItemType={(item) => item.type}
    />
  );
}
