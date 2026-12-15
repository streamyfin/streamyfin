import { useEffect, useRef } from "react";
import TrackPlayer, {
  Event,
  type PlaybackActiveTrackChangedEvent,
  useActiveTrack,
  useIsPlaying,
  useProgress,
} from "react-native-track-player";
import { PROGRESS_REPORT_INTERVAL } from "@/constants/Playback";
import { remoteTarget } from "@/modules/mpv-player/src/cast";
import {
  audioStorageEvents,
  deleteTrack,
  getLocalPath,
} from "@/providers/AudioStorage";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { audioSessionRouted } from "@/services/audio/gate";
import { getAudioOwner } from "@/services/audioOwner";
import { writeErrorLog } from "@/utils/log";
import { editNativeQueue } from "@/utils/music/nativeQueue";

// The native player is shared with audiobooks (services/audioOwner.ts): while
// a book has it, its tracks and events are none of music's business. A book
// can take it while a handler waits on a native read, so the handlers edit
// the queue in turn with the book's loads (editNativeQueue) and ask again,
// with no wait in between, before each change or command.
const audiobookOwnsPlayer = () => getAudioOwner() === "audiobook";

// A Cast session connecting or connected takes the queue from the phone. Read
// from the module, not a render: the tap can land while an error is read.
const castTakesQueue = () => {
  const { state, target } = remoteTarget();
  return (
    target?.kind === "cast" && (state === "connecting" || state === "connected")
  );
};

// Mounted once the player is ready: these hooks read the native state a single
// time on mount and swallow the rejection when there is no player.
const MusicPlaybackPolling: React.FC = () => {
  const { position, duration } = useProgress(1000);
  const { playing } = useIsPlaying();
  const activeTrack = useActiveTrack();
  const {
    setProgress,
    setDuration,
    setIsPlaying,
    reportProgress,
    syncFromTrackPlayer,
  } = useMusicPlayer();

  const lastReportedProgressRef = useRef(0);
  // A read is the book's while it has the player, and while its track is still
  // the native one after music claimed it: the claim comes before music's queue.
  const readsBook =
    audiobookOwnsPlayer() || activeTrack?.audiobookId !== undefined;
  // The book's last read: music taking the player back sees that one until
  // the next read, and it is not the track's.
  const bookPositionRef = useRef<number | null>(null);
  // Music's track at the last read. After a book, a read that comes in with
  // a new track may have been made before it, in the same render.
  const musicTrackRef = useRef<string | undefined>(undefined);
  const trackId = activeTrack?.id;

  // Sync progress from TrackPlayer to our state
  useEffect(() => {
    const settled = trackId !== undefined && trackId === musicTrackRef.current;
    musicTrackRef.current = readsBook ? undefined : trackId;
    if (readsBook || (bookPositionRef.current !== null && !settled)) {
      bookPositionRef.current = position;
      return;
    }
    if (position === bookPositionRef.current) return;
    if (position > 0) {
      setProgress(position);
    }
  }, [position, readsBook, trackId, setProgress]);

  // Sync duration from TrackPlayer to our state
  useEffect(() => {
    if (audiobookOwnsPlayer()) return;
    if (duration > 0) {
      setDuration(duration);
    }
  }, [duration, setDuration]);

  // Playing while the player wants to play: a track it loads at a change of
  // track (iOS reloads at each one) is no pause, and reported as one it reached
  // the server. Not known yet on mount: the state stands.
  useEffect(() => {
    if (audiobookOwnsPlayer()) return;
    if (playing === undefined) return;
    setIsPlaying(playing);
  }, [playing, setIsPlaying]);

  // Sync active track changes
  useEffect(() => {
    if (activeTrack && !audiobookOwnsPlayer()) {
      syncFromTrackPlayer();
    }
  }, [activeTrack?.id, syncFromTrackPlayer]);

  // Report progress every ~10 seconds
  useEffect(() => {
    if (readsBook || position === bookPositionRef.current) return;
    // Back from a book: the heartbeat counts from the track's own position.
    if (bookPositionRef.current !== null) {
      bookPositionRef.current = null;
      lastReportedProgressRef.current = position;
      return;
    }
    // A position behind the last report is the next track, a replay or a seek
    // back: count from there, or no heartbeat goes out until it passes it.
    if (position < lastReportedProgressRef.current) {
      lastReportedProgressRef.current = position;
    }
    // Counted from a heartbeat that went out: the provider drops one that
    // comes too soon after the last, and the next read offers it again.
    if (
      Math.floor(position) - Math.floor(lastReportedProgressRef.current) >=
        PROGRESS_REPORT_INTERVAL / 1000 &&
      reportProgress()
    ) {
      lastReportedProgressRef.current = position;
    }
  }, [position, readsBook, reportProgress]);

  return null;
};

// The listeners need no player and must exist before the first track is added,
// or the first track change is missed.
const TrackPlayerEngine: React.FC = () => {
  const { isPlayerReady, onTrackEnd, triggerLookahead } = useMusicPlayer();
  // Each track load bumps it: a stream is played again once per load.
  const trackLoadRef = useRef(0);
  const replayedLoadRef = useRef(-1);

  // Listen for track changes (native -> JS)
  // This triggers look-ahead caching, checks for cached versions, and handles track end
  useEffect(() => {
    const subscription =
      TrackPlayer.addEventListener<PlaybackActiveTrackChangedEvent>(
        Event.PlaybackActiveTrackChanged,
        async (event) => {
          trackLoadRef.current += 1;
          if (audiobookOwnsPlayer()) return;
          // Trigger look-ahead caching when a new track starts playing
          if (event.track) {
            triggerLookahead();

            // Check if there's a cached version we should use instead
            const trackId = event.track.id;
            const currentUrl = event.track.url as string;

            // Only check if currently using a remote URL
            if (trackId && currentUrl && !currentUrl.startsWith("file://")) {
              const cachedPath = getLocalPath(trackId);
              if (cachedPath) {
                console.log(
                  `[AudioCache] Switching to cached version for ${trackId}`,
                );
                try {
                  // Load the cached version, preserving position if any
                  await editNativeQueue(async () => {
                    const currentIndex =
                      await TrackPlayer.getActiveTrackIndex();
                    if (currentIndex === undefined || currentIndex < 0) return;
                    const queue = await TrackPlayer.getQueue();
                    const track = queue[currentIndex];
                    // The player may have moved on while this waited its turn:
                    // the cached file is this track's, not the one playing now.
                    if (track?.id !== trackId) return;
                    // Remove and re-add with cached URL
                    if (audiobookOwnsPlayer()) return;
                    await TrackPlayer.remove(currentIndex);
                    if (audiobookOwnsPlayer()) return;
                    await TrackPlayer.add(
                      { ...track, url: cachedPath },
                      currentIndex,
                    );
                    if (audiobookOwnsPlayer()) return;
                    await TrackPlayer.skip(currentIndex);
                    if (audiobookOwnsPlayer()) return;
                    await TrackPlayer.play();
                  });
                } catch (error) {
                  console.warn(
                    "[AudioCache] Failed to switch to cached version:",
                    error,
                  );
                }
              }
            }
          }

          // If there's no next track and the previous track ended, call onTrackEnd
          if (event.lastTrack && !event.track) {
            onTrackEnd();
          }
        },
      );

    return () => subscription.remove();
  }, [onTrackEnd, triggerLookahead]);

  // Listen for audio cache download completion and update queue URLs
  useEffect(() => {
    const onComplete = async ({
      itemId,
      localPath,
    }: {
      itemId: string;
      localPath: string;
    }) => {
      console.log(`[AudioCache] Track ${itemId} cached successfully`);
      if (audiobookOwnsPlayer()) return;

      try {
        await editNativeQueue(async () => {
          const queue = await TrackPlayer.getQueue();
          const currentIndex = await TrackPlayer.getActiveTrackIndex();

          // Find the track in the queue
          const trackIndex = queue.findIndex((t) => t.id === itemId);

          // Only update if track is in queue and not currently playing
          if (trackIndex < 0 || trackIndex === currentIndex) return;
          const track = queue[trackIndex];
          const localUrl = localPath.startsWith("file://")
            ? localPath
            : `file://${localPath}`;

          // Skip if already using local URL
          if (track.url === localUrl) return;

          console.log(
            `[AudioCache] Updating queue track ${trackIndex} to use cached file`,
          );

          // Remove old track and insert updated one at same position
          if (audiobookOwnsPlayer()) return;
          await TrackPlayer.remove(trackIndex);
          if (audiobookOwnsPlayer()) return;
          await TrackPlayer.add({ ...track, url: localUrl }, trackIndex);
        });
      } catch (error) {
        console.warn("[AudioCache] Failed to update queue:", error);
      }
    };

    audioStorageEvents.on("complete", onComplete);
    return () => {
      audioStorageEvents.off("complete", onComplete);
    };
  }, []);

  // Listen for playback errors: replay a stream once, drop a corrupted cache file
  useEffect(() => {
    const subscription = TrackPlayer.addEventListener(
      Event.PlaybackError,
      async (event) => {
        if (audiobookOwnsPlayer()) return;
        const load = trackLoadRef.current;
        const activeTrack = await TrackPlayer.getActiveTrack();
        // Read after a book took the player, the track may be one of its
        // downloaded parts: none of it is deleted.
        if (audiobookOwnsPlayer() || !activeTrack?.url) return;

        const url = activeTrack.url as string;
        if (!url.startsWith("file://")) {
          const playWhenReady = await TrackPlayer.getPlayWhenReady();
          writeErrorLog("[MusicPlayer] Playback error for stream", {
            trackId: activeTrack.id,
            playWhenReady,
            event,
          });
          // A seek right after a load can fail the decoding (FLAC LOST_SYNC).
          // retry() reloads a failed item at its position, as a second tap does;
          // a paused track stays paused, and a track loaded meanwhile is not
          // this error's. Unlike play(), retry() keeps a pause that reaches
          // the player meanwhile (a hand-off to Cast), and a Cast session
          // gets the queue: the phone stays silent for it. Music claims the
          // player before its queue replaces the book's: a book's track is not
          // music's to play again.
          if (
            audiobookOwnsPlayer() ||
            activeTrack.audiobookId !== undefined ||
            castTakesQueue() ||
            !playWhenReady ||
            load !== trackLoadRef.current ||
            replayedLoadRef.current === load
          )
            return;
          replayedLoadRef.current = load;
          await TrackPlayer.retry().catch((error) =>
            writeErrorLog(
              "[MusicPlayer] Replay after a playback error failed",
              error,
            ),
          );
          return;
        }

        console.warn(
          `[MusicPlayer] Playback error for cached file: ${activeTrack.id}`,
          event,
        );

        // Delete corrupted cache file
        if (activeTrack.id) {
          try {
            await deleteTrack(activeTrack.id);
            console.log(
              `[MusicPlayer] Deleted corrupted cache file: ${activeTrack.id}`,
            );
          } catch (error) {
            console.warn(
              "[MusicPlayer] Failed to delete corrupted file:",
              error,
            );
          }
        }

        // Skip to next track
        if (audiobookOwnsPlayer()) return;
        try {
          await TrackPlayer.skipToNext();
        } catch {
          // No next track available, stop playback
          if (!audiobookOwnsPlayer()) await TrackPlayer.stop();
        }
      },
    );

    return () => subscription.remove();
  }, []);

  // No visual component needed - TrackPlayer is headless
  return isPlayerReady ? <MusicPlaybackPolling /> : null;
};

/**
 * The old player's engine. Behind the development gate the audio session
 * plays music and answers its own engine: this one renders nothing then.
 */
export const MusicPlaybackEngine: React.FC = () =>
  audioSessionRouted() ? null : <TrackPlayerEngine />;
