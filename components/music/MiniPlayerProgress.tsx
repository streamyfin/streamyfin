import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { Colors } from "@/constants/Colors";
import {
  MINI_PLAYER_PROGRESS_HEIGHT,
  MINI_PLAYER_REMOTE_POSITION_POLL_MS,
} from "@/constants/MiniPlayer";
import {
  remotePlayback,
  useRemotePlayback,
} from "@/modules/mpv-player/src/cast";
import { useAudiobookProgress } from "@/providers/AudiobookPlayerProvider";
import { audioSession } from "@/services/audio/AudioSession";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";

const subscribe = (listener: () => void) => audioSession.subscribe(listener);
const getDuration = () => audioSession.getSnapshot().durationSeconds;
const subscribePosition = (listener: () => void) =>
  audioSession.subscribePosition(listener);
const getPosition = () => audioSession.getPosition();

function Line({ position, duration }: { position: number; duration: number }) {
  const share =
    duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  return (
    <View style={styles.track}>
      <View
        testID='mini-player-progress'
        style={[styles.fill, { width: `${share * 100}%` }]}
      />
    </View>
  );
}

function MusicProgress() {
  const position = useSyncExternalStore(subscribePosition, getPosition);
  const duration = useSyncExternalStore(subscribe, getDuration);
  return <Line position={position} duration={duration} />;
}

function BookProgress() {
  const { position, duration } = useAudiobookProgress();
  return <Line position={position} duration={duration} />;
}

function RemoteProgress() {
  const state = useRemotePlayback();
  const [read, setRead] = useState(state);
  useEffect(() => {
    setRead(state);
    if (state.phase !== "playing") return;
    const poll = setInterval(
      () => setRead(remotePlayback()),
      MINI_PLAYER_REMOTE_POSITION_POLL_MS,
    );
    return () => clearInterval(poll);
  }, [state]);
  return <Line position={read.positionSec} duration={read.durationSec} />;
}

/**
 * How far playback is, along the bar's top edge. The one part of the bar that
 * draws again each second, so the position is read here and nowhere above.
 */
export function MiniPlayerProgress({ kind }: { kind: MiniPlayerKind }) {
  if (kind === "remoteVideo") return <RemoteProgress />;
  return kind === "book" ? <BookProgress /> : <MusicProgress />;
}

const styles = StyleSheet.create({
  track: {
    height: MINI_PLAYER_PROGRESS_HEIGHT,
    backgroundColor: Colors.white20,
  },
  fill: {
    height: "100%",
    backgroundColor: Colors.white,
  },
});
