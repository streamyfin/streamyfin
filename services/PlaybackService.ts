import TrackPlayer, { Event, State } from "react-native-track-player";
import {
  getAudiobookJumpSeconds,
  handleAudiobookPlaybackState,
  handleAudiobookProgress,
  handleAudiobookRemoteJump,
  handleAudiobookRemotePause,
  handleAudiobookRemotePlay,
  handleAudiobookRemoteSeek,
  handleAudiobookRemoteSkip,
  handleAudiobookRemoteStop,
  handleAudiobookTrackChanged,
} from "@/services/AudiobookPlayback";
import {
  getAudioOwner,
  getAudioPlaybackGeneration,
  notePendingAudioPlay,
} from "@/services/audioOwner";
import {
  applyMusicNormalization,
  setMusicNormalizationTrack,
} from "@/services/MusicNormalization";
import {
  noteNativeQueueRanOut,
  pauseNative,
  playNative,
} from "@/utils/music/nativePlay";
import { onVideoSessionEnter } from "@/utils/videoSession";

// A spec's double of the module may not carry the enum.
const PLAYING = State?.Playing ?? "playing";
const STALLED = [State?.Buffering ?? "buffering", State?.Loading ?? "loading"];

const playingBook = () => getAudioOwner() === "audiobook";

// The lock screen's Pause, through the book while one has the player.
const pauseOwner = () =>
  playingBook() ? handleAudiobookRemotePause() : pauseNative();

// A video starting pauses the music or the book that plays, as that Pause
// does: the two would play together, and the mini player, hidden while the
// video is on screen, resumes it after. A paused player is left alone: a
// book's Pause reports to the server, and would put it in place of the video.
// The read belongs to this video and the audio that played as it entered.
onVideoSessionEnter((isOpen) => {
  const generation = getAudioPlaybackGeneration();
  TrackPlayer.getPlaybackState()
    .then(({ state }) => {
      if (!isOpen() || generation !== getAudioPlaybackGeneration()) return;
      if (state === PLAYING || STALLED.includes(state)) return pauseOwner();
    })
    .catch(() => {});
});

export const PlaybackService = async () => {
  TrackPlayer.addEventListener(Event.RemotePlay, () => {
    notePendingAudioPlay();
    return playingBook() ? handleAudiobookRemotePlay() : playNative();
  });

  TrackPlayer.addEventListener(Event.RemotePause, pauseOwner);

  // A book's parts are queued natively, so next and previous would jump a
  // whole file: they move by chapter instead.
  TrackPlayer.addEventListener(Event.RemoteNext, () =>
    playingBook()
      ? handleAudiobookRemoteSkip("next")
      : TrackPlayer.skipToNext(),
  );

  TrackPlayer.addEventListener(Event.RemotePrevious, () =>
    playingBook()
      ? handleAudiobookRemoteSkip("previous")
      : TrackPlayer.skipToPrevious(),
  );

  // Jumps are a book's buttons; a jump that reaches music moves its track.
  // A headset or car key on Android sends one with no event: a book moves by
  // its own jump, music, which has none, stays where it is.
  TrackPlayer.addEventListener(Event.RemoteJumpForward, (event) => {
    if (playingBook()) {
      handleAudiobookRemoteJump(
        event?.interval ?? getAudiobookJumpSeconds("forward"),
      );
    } else if (event?.interval) TrackPlayer.seekBy(event.interval);
  });

  TrackPlayer.addEventListener(Event.RemoteJumpBackward, (event) => {
    if (playingBook()) {
      handleAudiobookRemoteJump(
        -(event?.interval ?? getAudiobookJumpSeconds("backward")),
      );
    } else if (event?.interval) TrackPlayer.seekBy(-event.interval);
  });

  TrackPlayer.addEventListener(Event.RemoteSeek, (event) =>
    playingBook()
      ? handleAudiobookRemoteSeek(event.position)
      : TrackPlayer.seekTo(event.position),
  );

  TrackPlayer.addEventListener(Event.RemoteStop, () =>
    playingBook() ? handleAudiobookRemoteStop() : TrackPlayer.reset(),
  );

  // Volume normalization is driven from here and not from a component: this
  // service lives as long as the player, and Android keeps playing the queue
  // after the app is swiped away and the React tree is gone. The audiobook
  // sleep timer is driven from here for the same reason.
  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, (event) => {
    if (event.track) setMusicNormalizationTrack(event.track);
    handleAudiobookTrackChanged(event.index);
  });

  // After a failure iOS builds a new native player, which starts at full
  // volume, and resuming the same track raises no track change to set it from.
  TrackPlayer.addEventListener(Event.PlaybackState, (event) => {
    if (event?.state === PLAYING) noteNativeQueueRanOut(false);
    applyMusicNormalization();
    handleAudiobookPlaybackState(
      event?.state === PLAYING,
      STALLED.includes(event?.state),
    );
  });

  // iOS can say paused at the end of its queue: Play learns of that end here.
  TrackPlayer.addEventListener(Event.PlaybackQueueEnded, () =>
    noteNativeQueueRanOut(true),
  );

  // Only sent while an audiobook plays: it sets the report interval.
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, (event) =>
    handleAudiobookProgress(event),
  );
};
