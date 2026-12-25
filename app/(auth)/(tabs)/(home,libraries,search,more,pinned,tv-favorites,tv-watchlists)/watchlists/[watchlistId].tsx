import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  Platform,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import {
  HeaderButton,
  HeaderButtonGroup,
} from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { Colors } from "@/constants/Colors";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { getTVContentTop } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useOrientation } from "@/hooks/useOrientation";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import {
  useDeleteWatchlist,
  useRemoveFromWatchlist,
} from "@/hooks/useWatchlistMutations";
import {
  useWatchlistDetailQuery,
  useWatchlistItemsQuery,
} from "@/hooks/useWatchlists";
import { userAtom } from "@/providers/JellyfinProvider";

const TV_ITEM_GAP = 20;
const TV_HORIZONTAL_PADDING = 60;

export default function WatchlistDetailScreen() {
  const typography = useScaledTVTypography();
  const posterSizes = useScaledTVPosterSizes();
  const { t } = useTranslation();
  const router = useRouter();
  const { showItemActions } = useTVItemActionModal();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { watchlistId } = useLocalSearchParams<{ watchlistId: string }>();
  const user = useAtomValue(userAtom);
  const { width: windowWidth } = usePageDimensions();
  const { orientation } = useOrientation();

  const watchlistIdNum = watchlistId
    ? Number.parseInt(watchlistId, 10)
    : undefined;

  const nrOfCols = useMemo(() => {
    // TV uses flexWrap, so nrOfCols is just for mobile
    if (Platform.isTV) return 1;
    return posterGridColumns(windowWidth);
  }, [windowWidth]);

  const {
    data: watchlist,
    isLoading: watchlistLoading,
    refetch: refetchWatchlist,
  } = useWatchlistDetailQuery(watchlistIdNum);

  const {
    data: items,
    isLoading: itemsLoading,
    refetch: refetchItems,
  } = useWatchlistItemsQuery(watchlistIdNum);

  const deleteWatchlist = useDeleteWatchlist();
  const removeFromWatchlist = useRemoveFromWatchlist();
  const [refreshing, setRefreshing] = useState(false);

  const isOwner = useMemo(
    () => watchlist?.userId === user?.Id,
    [watchlist?.userId, user?.Id],
  );

  // Set up header
  useEffect(() => {
    navigation.setOptions({
      headerTitle: watchlist?.name || "",
      headerRight: isOwner
        ? () => (
            <HeaderButtonGroup>
              <HeaderButton
                onPress={() => router.push(`/watchlists/edit/${watchlistId}`)}
              >
                <HeaderIcon name='edit' />
              </HeaderButton>
              <HeaderButton onPress={handleDelete}>
                <HeaderIcon name='delete' tintColor={Colors.danger} />
              </HeaderButton>
            </HeaderButtonGroup>
          )
        : undefined,
    });
  }, [navigation, watchlist?.name, isOwner, watchlistId]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refetchWatchlist(), refetchItems()]);
    setRefreshing(false);
  }, [refetchWatchlist, refetchItems]);

  const handleDelete = useCallback(() => {
    Alert.alert(
      t("watchlists.delete_confirm_title"),
      t("watchlists.delete_confirm_message", { name: watchlist?.name }),
      [
        { text: t("watchlists.cancel_button"), style: "cancel" },
        {
          text: t("watchlists.delete_button"),
          style: "destructive",
          onPress: async () => {
            if (watchlistIdNum) {
              await deleteWatchlist.mutateAsync(watchlistIdNum);
              router.back();
            }
          },
        },
      ],
    );
  }, [deleteWatchlist, watchlistIdNum, watchlist?.name, router, t]);

  const handleRemoveItem = useCallback(
    (item: BaseItemDto) => {
      if (!watchlistIdNum || !item.Id) return;

      Alert.alert(
        t("watchlists.remove_item_title"),
        t("watchlists.remove_item_message", { name: item.Name }),
        [
          { text: t("watchlists.cancel_button"), style: "cancel" },
          {
            text: t("watchlists.remove_button"),
            style: "destructive",
            onPress: async () => {
              await removeFromWatchlist.mutateAsync({
                watchlistId: watchlistIdNum,
                itemId: item.Id!,
                watchlistName: watchlist?.name,
              });
            },
          },
        ],
      );
    },
    [removeFromWatchlist, watchlistIdNum, watchlist?.name, t],
  );

  const renderTVItem = useCallback(
    (item: BaseItemDto, index: number) => {
      const handlePress = () => {
        const navigation = getItemNavigation(item, "(home)");
        router.push(navigation as any);
      };

      return (
        <TVPosterCard
          key={item.Id}
          item={item}
          orientation='vertical'
          onPress={handlePress}
          onLongPress={() => showItemActions(item)}
          hasTVPreferredFocus={index === 0}
          width={posterSizes.poster}
        />
      );
    },
    [router, showItemActions, posterSizes.poster],
  );

  // The owner's long press removes the item from the watchlist rather than
  // opening the played/favorite sheet.
  const grid = useCardGrid({
    items: items ?? [],
    columns: nrOfCols,
    onLongPressItem: isOwner ? handleRemoveItem : undefined,
    enableActionSheet: !isOwner,
  });

  const ListHeader = useMemo(
    () =>
      watchlist ? (
        <View className='px-4 pt-4 pb-6 mb-4 border-b border-surface-raised'>
          {watchlist.description && (
            <Text className='text-foreground-muted mb-2'>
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
                {t("watchlists.item_count", { count: items?.length ?? 0 })}
              </Text>
            </View>
            <View className='flex-row items-center gap-1'>
              <Ionicons
                name={
                  watchlist.isPublic ? "globe-outline" : "lock-closed-outline"
                }
                size={14}
                color={Colors.foregroundMuted}
              />
              <Text className='text-foreground-muted text-sm'>
                {watchlist.isPublic
                  ? t("watchlists.public")
                  : t("watchlists.private")}
              </Text>
            </View>
            {!isOwner && (
              <Text className='text-foreground-disabled text-sm'>
                {t("watchlists.by_owner")}
              </Text>
            )}
          </View>
        </View>
      ) : null,
    [watchlist, items?.length, isOwner, t],
  );

  const EmptyComponent = useMemo(
    () => (
      <View className='flex-1 items-center justify-center px-8 py-16'>
        <Ionicons
          name='film-outline'
          size={48}
          color={Colors.foregroundDisabled}
        />
        <Text className='text-foreground-muted text-center mt-4'>
          {t("watchlists.empty_watchlist")}
        </Text>
        {isOwner && (
          <Text className='text-foreground-disabled text-center mt-2 text-sm'>
            {t("watchlists.empty_watchlist_hint")}
          </Text>
        )}
      </View>
    ),
    [isOwner, t],
  );

  if (watchlistLoading || itemsLoading) {
    return (
      <View className='flex-1 items-center justify-center'>
        <ActivityIndicator size='large' />
      </View>
    );
  }

  if (!watchlist) {
    return (
      <View className='flex-1 items-center justify-center px-8'>
        <Text className='text-lg text-foreground-muted'>
          {t("watchlists.not_found")}
        </Text>
      </View>
    );
  }

  // TV layout with ScrollView + flexWrap
  if (Platform.isTV) {
    return (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: getTVContentTop(insets.top),
          paddingBottom: insets.bottom + 60,
          paddingHorizontal: insets.left + TV_HORIZONTAL_PADDING,
        }}
      >
        {/* Header */}
        <View
          style={{
            alignItems: "center",
            marginBottom: 32,
            paddingBottom: 24,
            borderBottomWidth: 1,
            borderBottomColor: Colors.white10,
          }}
        >
          {watchlist.description && (
            <Text
              style={{
                fontSize: typography.body,
                color: Colors.foregroundMuted,
                marginBottom: 16,
                textAlign: "center",
              }}
            >
              {watchlist.description}
            </Text>
          )}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 24,
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Ionicons
                name='film-outline'
                size={20}
                color={Colors.foregroundMuted}
              />
              <Text
                style={{
                  fontSize: typography.callout,
                  color: Colors.foregroundMuted,
                }}
              >
                {t("watchlists.item_count", { count: items?.length ?? 0 })}
              </Text>
            </View>
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Ionicons
                name={
                  watchlist.isPublic ? "globe-outline" : "lock-closed-outline"
                }
                size={20}
                color={Colors.foregroundMuted}
              />
              <Text
                style={{
                  fontSize: typography.callout,
                  color: Colors.foregroundMuted,
                }}
              >
                {watchlist.isPublic
                  ? t("watchlists.public")
                  : t("watchlists.private")}
              </Text>
            </View>
            {!isOwner && (
              <Text
                style={{
                  fontSize: typography.callout,
                  color: Colors.foregroundDisabled,
                }}
              >
                {t("watchlists.by_owner")}
              </Text>
            )}
          </View>
        </View>

        {/* Grid with flexWrap */}
        {!items || items.length === 0 ? (
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
              paddingTop: 100,
            }}
          >
            <Ionicons
              name='film-outline'
              size={48}
              color={Colors.foregroundDisabled}
            />
            <Text
              style={{
                fontSize: typography.body,
                color: Colors.foregroundMuted,
                textAlign: "center",
                marginTop: 16,
              }}
            >
              {t("watchlists.empty_watchlist")}
            </Text>
          </View>
        ) : (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: TV_ITEM_GAP,
            }}
          >
            {items.map((item, index) => renderTVItem(item, index))}
          </View>
        )}
      </ScrollView>
    );
  }

  // Mobile layout with FlashList
  return (
    <>
      <FlashList
        data={grid.data}
        numColumns={nrOfCols}
        contentInsetAdjustmentBehavior='automatic'
        ListHeaderComponent={ListHeader}
        ListEmptyComponent={EmptyComponent}
        extraData={[orientation, nrOfCols]}
        keyExtractor={grid.keyExtractor}
        contentContainerStyle={{
          paddingBottom: 24,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
        }
        renderItem={grid.renderItem}
        ItemSeparatorComponent={() => <View style={{ height: grid.rowGap }} />}
      />
      {grid.actionSheet}
    </>
  );
}
