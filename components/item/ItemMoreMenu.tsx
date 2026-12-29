import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, View } from "react-native";
import { HEADER_ICON_SIZE } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import {
  type ActionOption,
  type OptionGroup,
  PlatformDropdown,
} from "@/components/PlatformDropdown";
import { PlayInRemoteSessionModal } from "@/components/PlayInRemoteSession";
import {
  WatchlistSheet,
  type WatchlistSheetRef,
} from "@/components/watchlists/WatchlistSheet";
import { useFavorite } from "@/hooks/useFavorite";
import { useSyncPlaySheet } from "@/hooks/useSyncPlaySheet";
import { useStreamystatsEnabled } from "@/hooks/useWatchlists";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { syncPlayQueueIds } from "@/utils/syncplay/queueItems";

interface Props {
  item: BaseItemDto;
  /** A downloaded copy has nothing to start a group with. */
  canSyncPlay: boolean;
  /** What a group started here plays, when that is not the item itself. */
  syncPlayItems?: BaseItemDto[];
  /** Without it there is nothing to shuffle. */
  onShuffle?: () => void;
  canPlayRemotely: boolean;
  canAddToWatchlist: boolean;
}

const TRIGGER = (
  <View style={{ width: HEADER_ICON_SIZE, height: HEADER_ICON_SIZE }}>
    <HeaderIcon name='more' />
  </View>
);

/** The header menu of a movie or an episode: what it does not take a button for. */
export const ItemMoreMenu: React.FC<Props> = ({
  item,
  canSyncPlay,
  syncPlayItems,
  onShuffle,
  canPlayRemotely,
  canAddToWatchlist,
}) => {
  const { t } = useTranslation();
  const { isFavorite, toggleFavorite } = useFavorite(item);
  const openSyncPlay = useSyncPlaySheet();
  const { available: syncPlayAvailable } = useSyncPlay();
  const hasStreamystats = useStreamystatsEnabled();
  const watchlistSheet = useRef<WatchlistSheetRef>(null);
  const [isPickingDevice, setIsPickingDevice] = useState(false);
  const [open, setOpen] = useState(false);
  const hasWatchlists = canAddToWatchlist && hasStreamystats;
  const trailerUrl = item.RemoteTrailers?.[0]?.Url;

  const groups = useMemo<OptionGroup[]>(() => {
    const options: ActionOption[] = [
      {
        type: "action",
        label: t(
          isFavorite
            ? "music.track_options.remove_from_favorites"
            : "music.track_options.add_to_favorites",
        ),
        systemImage: isFavorite ? "heart.fill" : "heart",
        onPress: toggleFavorite,
      },
    ];
    if (hasWatchlists)
      options.push({
        type: "action",
        label: t("watchlists.add_to_watchlist"),
        systemImage: "bookmark",
        onPress: () => watchlistSheet.current?.open(item),
      });
    if (onShuffle)
      options.push({
        type: "action",
        label: t("player.shuffle"),
        systemImage: "shuffle",
        onPress: onShuffle,
      });
    if (canSyncPlay && syncPlayAvailable)
      options.push({
        type: "action",
        label: t("syncplay.title"),
        systemImage: "person.2",
        onPress: () => {
          const ids = syncPlayQueueIds(syncPlayItems ?? [item]);
          openSyncPlay(
            ids.length ? { ids, title: item.Name ?? "" } : undefined,
          );
        },
      });
    if (canPlayRemotely)
      options.push({
        type: "action",
        label: t("item_card.play_on_another_device"),
        systemImage: "play.rectangle",
        onPress: () => setIsPickingDevice(true),
      });
    if (trailerUrl)
      options.push({
        type: "action",
        label: t("item_card.play_trailer"),
        systemImage: "film",
        onPress: () => void Linking.openURL(trailerUrl).catch(() => undefined),
      });
    return [{ options }];
  }, [
    t,
    item,
    isFavorite,
    toggleFavorite,
    hasWatchlists,
    canSyncPlay,
    syncPlayItems,
    onShuffle,
    syncPlayAvailable,
    openSyncPlay,
    canPlayRemotely,
    trailerUrl,
  ]);

  return (
    <>
      <PlatformDropdown
        trigger={TRIGGER}
        groups={groups}
        title={item.Name ?? undefined}
        open={open}
        onOpenChange={setOpen}
        accessibilityLabel={t("item_card.more_options")}
        accessibilityRole='button'
      />
      {hasWatchlists && <WatchlistSheet ref={watchlistSheet} />}
      {canPlayRemotely && isPickingDevice && (
        <PlayInRemoteSessionModal
          item={item}
          visible
          onClose={() => setIsPickingDevice(false)}
        />
      )}
    </>
  );
};
