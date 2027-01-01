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
import { HeaderButtonGroup } from "@/components/common/HeaderButton";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { CoverPageTop } from "@/components/music/CoverPageTop";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { PlaylistPickerSheet } from "@/components/music/PlaylistPickerSheet";
import { TrackOptionsSheet } from "@/components/music/TrackOptionsSheet";
import { useAlbumDownloads } from "@/hooks/useAlbumDownloads";
import useRouter from "@/hooks/useAppRouter";
import { useCoverPage } from "@/hooks/useCoverPage";
import { useHeaderHasButtons } from "@/hooks/useHeaderHasButtons";
import { useLeaveWhenGone } from "@/hooks/useLeaveWhenGone";
import { useTracksDownload } from "@/hooks/useTracksDownload";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { OfflineModeProvider } from "@/providers/OfflineModeProvider";
import { trackArtistId } from "@/utils/music/trackDownloads";
import { runtimeTicksToMinutes } from "@/utils/time";

export default function AlbumDetailScreen() {
  const { albumId, offline } = useLocalSearchParams<{
    albumId: string;
    offline?: string;
  }>();
  // From the downloads screen: the album is its downloaded songs.
  const isOffline = offline === "true";
  const downloads = useAlbumDownloads();
  const downloaded = isOffline
    ? downloads.find(({ id, songs }) => id === albumId && songs.length > 0)
    : undefined;
  useLeaveWhenGone(isOffline && !downloaded);
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const navigation = useNavigation();
  const router = useRouter();
  const { t } = useTranslation();
  const { playQueue } = useMusicPlayer();

  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);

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

  const { data: serverAlbum, isLoading: loadingAlbum } = useQuery({
    queryKey: ["music-album", albumId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItem({
        userId: user?.Id,
        itemId: albumId!,
      });
      return response.data;
    },
    enabled: !isOffline && !!api && !!user?.Id && !!albumId,
  });

  const { data: serverTracks, isLoading: loadingTracks } = useQuery({
    queryKey: ["music-album-tracks", albumId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: albumId,
        sortBy: ["IndexNumber"],
        sortOrder: ["Ascending"],
      });
      return response.data.Items || [];
    },
    enabled: !isOffline && !!api && !!user?.Id && !!albumId,
  });

  const album = isOffline ? downloaded?.album : serverAlbum;
  const tracks = isOffline ? downloaded?.songs : serverTracks;

  const headerHasButtons = useHeaderHasButtons(!!album);
  const { headerOptions, listProps, topProps } = useCoverPage(album);

  useEffect(() => {
    navigation.setOptions({
      ...headerOptions,
      headerRight:
        Platform.isTV || !headerHasButtons
          ? undefined
          : () => (
              <HeaderButtonGroup>
                <OutputButton />
                {album && <AddToFavorites item={album} />}
              </HeaderButtonGroup>
            ),
    });
  }, [headerOptions, headerHasButtons, navigation, album]);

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
      playQueue(tracks, 0);
    }
  }, [playQueue, tracks]);

  const handleShuffle = useCallback(() => {
    if (tracks && tracks.length > 0) {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5);
      playQueue(shuffled, 0);
    }
  }, [playQueue, tracks]);

  // The same artist whose name is shown. Undefined when the server has no page for them.
  const artistId = album
    ? album.AlbumArtist
      ? album.AlbumArtists?.[0]?.Id
      : trackArtistId(album)
    : undefined;

  const handleArtistPress = useCallback(() => {
    if (!artistId) return;
    router.push({
      pathname: "/music/artist/[artistId]",
      params: { artistId },
    });
  }, [artistId, router]);

  const { isDownloaded, isDownloading, percent, download } =
    useTracksDownload(tracks);

  const isLoading = loadingAlbum || loadingTracks;

  // Only show loading if we have no cached data to display
  if (isLoading && !album) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (!album) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.album_not_found")}</Text>
      </View>
    );
  }

  // The sheets of the songs lead on from here: they keep the album offline.
  return (
    <OfflineModeProvider isOffline={isOffline}>
      <FlashList
        data={tracks || []}
        {...listProps}
        ListHeaderComponent={
          <CoverPageTop
            {...topProps}
            placeholderIcon='disc'
            artist={album.AlbumArtist || album.Artists?.join(", ")}
            onArtistPress={artistId ? handleArtistPress : undefined}
            details={[
              album.ProductionYear,
              tracks && t("music.song_count", { count: tracks.length }),
              totalDuration,
            ]
              .filter(Boolean)
              .join(" · ")}
            onPlay={handlePlayAll}
            onShuffle={handleShuffle}
            onDownload={isOffline ? undefined : download}
            isDownloading={isDownloading}
            downloadPercent={percent}
            isDownloaded={isDownloaded}
          />
        }
        renderItem={({ item, index }) => (
          <MusicTrackItem
            track={item}
            index={index + 1}
            queue={tracks}
            showArtwork={false}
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
          </>
        }
      />
    </OfflineModeProvider>
  );
}
