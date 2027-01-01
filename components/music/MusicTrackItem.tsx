import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import React, { useCallback, useMemo } from "react";
import { ActivityIndicator, TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { AnimatedEqualizer } from "@/components/music/AnimatedEqualizer";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { DownloadRing } from "@/components/music/DownloadRing";
import { useHaptic } from "@/hooks/useHaptic";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useSongsDownloadState } from "@/hooks/useSongsDownloadState";
import { getLocalPath } from "@/providers/AudioStorage";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { formatDuration } from "@/utils/time";

const ARTWORK_SIZE = 44;
const DOWNLOAD_RING_SIZE = 16;

interface Props {
  track: BaseItemDto;
  index?: number;
  queue?: BaseItemDto[];
  /** Plays the song in place of `queue`, for a list that is not all loaded. */
  onPlay?: (track: BaseItemDto) => void;
  showArtwork?: boolean;
  onOptionsPress?: (track: BaseItemDto) => void;
}

export const MusicTrackItem: React.FC<Props> = ({
  track,
  index: _index,
  queue,
  onPlay,
  showArtwork = true,
  onOptionsPress,
}) => {
  const [api] = useAtom(apiAtom);
  const { playTrack, currentTrack, isPlaying, loadingTrackId } =
    useMusicPlayer();
  const { isConnected, serverConnected } = useNetworkStatus();
  const haptic = useHaptic("light");

  const imageUrl = useMemo(
    () =>
      getItemImageUrl(api, track, "album", {
        width: ARTWORK_SIZE,
        height: ARTWORK_SIZE,
      }),
    [api, track],
  );

  const isCurrentTrack = currentTrack?.Id === track.Id;
  const isTrackLoading = loadingTrackId === track.Id;

  const { isDownloaded, isDownloading, percent } = useSongsDownloadState(
    track.Id,
  );

  // Check if available locally (either cached or permanently downloaded)
  const isAvailableLocally = !!getLocalPath(track.Id);
  // Consider offline if either no network connection OR server is unreachable
  const isOffline = !isConnected || serverConnected === false;
  const isUnavailableOffline = isOffline && !isAvailableLocally;

  const duration = useMemo(() => {
    if (!track.RunTimeTicks) return "";
    return formatDuration(track.RunTimeTicks);
  }, [track.RunTimeTicks]);

  const handlePress = useCallback(() => {
    if (isUnavailableOffline) return;
    if (onPlay) onPlay(track);
    else playTrack(track, queue);
  }, [playTrack, onPlay, track, queue, isUnavailableOffline]);

  const handleLongPress = useCallback(() => {
    onOptionsPress?.(track);
  }, [onOptionsPress, track]);

  const handleOptionsPress = useCallback(() => {
    haptic();
    onOptionsPress?.(track);
  }, [haptic, onOptionsPress, track]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      onLongPress={handleLongPress}
      delayLongPress={300}
      disabled={isUnavailableOffline}
      className={`flex-row items-center py-1.5 pl-4 pr-3 ${isCurrentTrack ? "bg-purple-600/10" : ""}`}
      style={isUnavailableOffline ? { opacity: 0.5 } : undefined}
    >
      {/* Album artwork */}
      {showArtwork && (
        <View
          style={{
            width: ARTWORK_SIZE,
            height: ARTWORK_SIZE,
            borderRadius: 4,
            overflow: "hidden",
            backgroundColor: "#1a1a1a",
            marginRight: 12,
          }}
        >
          {imageUrl ? (
            <ArtworkImage
              source={{ uri: imageUrl }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              cachePolicy='memory-disk'
            />
          ) : (
            <View className='flex-1 items-center justify-center bg-neutral-800'>
              <Ionicons name='musical-note' size={18} color='#737373' />
            </View>
          )}
          {isTrackLoading && (
            <View
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: "rgba(0, 0, 0, 0.6)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <ActivityIndicator size='small' color='white' />
            </View>
          )}
        </View>
      )}

      {/* Track info */}
      <View className='flex-1 mr-3'>
        <View className='flex-row items-center'>
          {isCurrentTrack && isPlaying && <AnimatedEqualizer />}
          <Text
            numberOfLines={1}
            className={`flex-1 text-sm ${isCurrentTrack ? "text-purple-400 font-medium" : "text-white"}`}
          >
            {track.Name}
          </Text>
        </View>
        <Text numberOfLines={1} className='text-neutral-500 text-xs mt-0.5'>
          {track.Artists?.join(", ") || track.AlbumArtist}
        </Text>
      </View>

      {/* Download status indicator */}
      {isDownloading && (
        <View style={{ marginRight: 8 }}>
          <DownloadRing size={DOWNLOAD_RING_SIZE} percent={percent} />
        </View>
      )}
      {isDownloaded && (
        <Ionicons
          name='checkmark-circle'
          size={14}
          color='#22c55e'
          style={{ marginRight: 8 }}
        />
      )}

      {/* Duration */}
      <Text className='text-neutral-500 text-xs'>{duration}</Text>

      {/* Options button */}
      {onOptionsPress && (
        <TouchableOpacity
          onPress={handleOptionsPress}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          className='pl-3 py-1'
        >
          <Ionicons name='ellipsis-vertical' size={16} color='#737373' />
        </TouchableOpacity>
      )}
    </TouchableOpacity>
  );
};
