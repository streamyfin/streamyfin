import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useAtom } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { AddToFavorites } from "@/components/AddToFavorites";
import { OutputButton } from "@/components/cast/OutputButton";
import {
  HeaderButton,
  HeaderButtonGroup,
  headerKeepsTwo,
} from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { CoverPageTop } from "@/components/music/CoverPageTop";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { PlaylistOptionsSheet } from "@/components/music/PlaylistOptionsSheet";
import { PlaylistPickerSheet } from "@/components/music/PlaylistPickerSheet";
import { TrackOptionsSheet } from "@/components/music/TrackOptionsSheet";
import { useCoverPage } from "@/hooks/useCoverPage";
import { useRemoveFromPlaylist } from "@/hooks/usePlaylistMutations";
import { useStampPlaylistPlayed } from "@/hooks/useStampPlaylistPlayed";
import { useTracksDownload } from "@/hooks/useTracksDownload";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { runtimeTicksToMinutes } from "@/utils/time";

export default function PlaylistDetailScreen() {
  const { playlistId } = useLocalSearchParams<{ playlistId: string }>();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const navigation = useNavigation();
  const { t } = useTranslation();
  const { playQueue, playTrack } = useMusicPlayer();
  const stampPlayed = useStampPlaylistPlayed();

  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [playlistOptionsOpen, setPlaylistOptionsOpen] = useState(false);

  const removeFromPlaylist = useRemoveFromPlaylist();

  const handleTrackOptionsPress = useCallback((track: BaseItemDto) => {
    setSelectedTrack(track);
    setTrackOptionsOpen(true);
  }, []);

  const handleAddToPlaylist = useCallback(() => {
    setPlaylistPickerOpen(true);
  }, []);

  const handleCreateNewPlaylist = useCallback(() => {
    setCreatePlaylistOpen(true);
  }, []);

  const handleRemoveFromPlaylist = useCallback(() => {
    if (selectedTrack?.Id && playlistId) {
      removeFromPlaylist.mutate({
        playlistId,
        entryIds: [selectedTrack.PlaylistItemId ?? selectedTrack.Id],
      });
    }
  }, [selectedTrack, playlistId, removeFromPlaylist]);

  const { data: playlist, isLoading: loadingPlaylist } = useQuery({
    queryKey: ["music-playlist", playlistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItem({
        userId: user?.Id,
        itemId: playlistId!,
      });
      return response.data;
    },
    enabled: !!api && !!user?.Id && !!playlistId,
  });

  const { data: tracks, isLoading: loadingTracks } = useQuery({
    queryKey: ["music-playlist-tracks", playlistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: playlistId,
      });
      return response.data.Items || [];
    },
    enabled: !!api && !!user?.Id && !!playlistId,
  });

  const { headerOptions, listProps, topProps } = useCoverPage(playlist);

  useEffect(() => {
    navigation.setOptions({
      ...headerOptions,
      headerRight: () => (
        <HeaderButtonGroup>
          {!Platform.isTV && <OutputButton />}
          {!Platform.isTV && !headerKeepsTwo() && playlist && (
            <AddToFavorites item={playlist} />
          )}
          <HeaderButton onPress={() => setPlaylistOptionsOpen(true)}>
            <HeaderIcon name='more' />
          </HeaderButton>
        </HeaderButtonGroup>
      ),
    });
  }, [headerOptions, navigation, playlist]);

  const totalDuration = useMemo(() => {
    if (!tracks) return "";
    const totalTicks = tracks.reduce(
      (acc, track) => acc + (track.RunTimeTicks || 0),
      0,
    );
    return runtimeTicksToMinutes(totalTicks);
  }, [tracks]);

  const handlePlayAll = useCallback(() => {
    if (tracks && tracks.length > 0) {
      if (playQueue(tracks, 0)) stampPlayed(playlistId);
    }
  }, [playQueue, tracks, stampPlayed, playlistId]);

  const handlePlayTrack = useCallback(
    (track: BaseItemDto) => {
      if (playTrack(track, tracks)) stampPlayed(playlistId);
    },
    [playTrack, tracks, stampPlayed, playlistId],
  );

  const handleShuffle = useCallback(() => {
    if (tracks && tracks.length > 0) {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5);
      if (playQueue(shuffled, 0)) stampPlayed(playlistId);
    }
  }, [playQueue, tracks, stampPlayed, playlistId]);

  const { isDownloaded, isDownloading, download } = useTracksDownload(tracks);

  const isLoading = loadingPlaylist || loadingTracks;

  // Only show loading if we have no cached data to display
  if (isLoading && !playlist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (!playlist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>
          {t("music.playlist_not_found")}
        </Text>
      </View>
    );
  }

  return (
    <FlashList
      data={tracks || []}
      {...listProps}
      ListHeaderComponent={
        <CoverPageTop
          {...topProps}
          placeholderIcon='list'
          details={
            tracks
              ? `${t("music.song_count", { count: tracks.length })} · ${totalDuration}`
              : ""
          }
          onPlay={handlePlayAll}
          onShuffle={handleShuffle}
          onDownload={download}
          isDownloading={isDownloading}
          isDownloaded={isDownloaded}
        />
      }
      renderItem={({ item, index }) => (
        <MusicTrackItem
          track={item}
          index={index + 1}
          onPlay={handlePlayTrack}
          onOptionsPress={handleTrackOptionsPress}
        />
      )}
      keyExtractor={(item) => item.Id!}
      ListFooterComponent={
        <>
          <TrackOptionsSheet
            open={trackOptionsOpen}
            setOpen={setTrackOptionsOpen}
            track={selectedTrack}
            onAddToPlaylist={handleAddToPlaylist}
            playlistId={playlistId}
            onRemoveFromPlaylist={handleRemoveFromPlaylist}
          />
          <PlaylistPickerSheet
            open={playlistPickerOpen}
            setOpen={setPlaylistPickerOpen}
            trackToAdd={selectedTrack}
            onCreateNew={handleCreateNewPlaylist}
          />
          <CreatePlaylistModal
            open={createPlaylistOpen}
            setOpen={setCreatePlaylistOpen}
            initialTrackId={selectedTrack?.Id}
          />
          <PlaylistOptionsSheet
            open={playlistOptionsOpen}
            setOpen={setPlaylistOptionsOpen}
            playlist={playlist}
            hasFavorite={headerKeepsTwo()}
          />
        </>
      }
    />
  );
}
