import { useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { MINI_PLAYER_PROGRESS_HEIGHT } from "@/constants/MiniPlayer";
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

/**
 * How far playback is, along the bar's top edge. The one part of the bar that
 * draws again each second, so the position is read here and nowhere above.
 */
export function MiniPlayerProgress({ kind }: { kind: MiniPlayerKind }) {
  return kind === "book" ? <BookProgress /> : <MusicProgress />;
}

const styles = StyleSheet.create({
  track: {
    height: MINI_PLAYER_PROGRESS_HEIGHT,
    backgroundColor: "rgba(255, 255, 255, 0.22)",
  },
  fill: {
    height: "100%",
    backgroundColor: "white",
  },
});
