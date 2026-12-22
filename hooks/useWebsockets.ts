import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState, Platform } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import {
  blockRemotePlayForDownload,
  canHandleRemoteCommand,
} from "@/utils/directPlayer/remoteCommands";

interface UseWebSocketProps {
  isPlaying: () => boolean;
  isPlaybackStopped: boolean;
  togglePlay: () => void;
  stopPlayback: () => void;
  offline: boolean;

  nextTrack?: () => void;
  previousTrack?: () => void;
  rewindPlayback?: () => void;
  fastForwardPlayback?: () => void;
  seekPlayback?: (positionTicks: number) => void;
  volumeUp?: () => void;
  volumeDown?: () => void;
  toggleMute?: () => void;
  toggleOsd?: () => void;
  toggleFullscreen?: () => void;
  goHome?: () => void;
  goToSettings?: () => void;
  setAudioStreamIndex?: (index: number) => void;
  setSubtitleStreamIndex?: (index: number) => void;

  moveUp?: () => void;
  moveDown?: () => void;
  moveLeft?: () => void;
  moveRight?: () => void;
  select?: () => void;
  pageUp?: () => void;
  pageDown?: () => void;
  setVolume?: (volume: number) => void;
  setRepeatMode?: (mode: string) => void;
  setShuffleMode?: (mode: string) => void;
  togglePictureInPicture?: () => void;
  takeScreenshot?: () => void;
  sendString?: (text: string) => void;
  sendKey?: (key: string) => void;
  playMediaSource?: (itemIds: string[], startPositionTicks?: number) => void;
  playTrailers?: (itemId: string) => void;
}

export const useWebSocket = (props: UseWebSocketProps) => {
  const router = useRouter();
  const { offline, isPlaybackStopped } = props;
  const { subscribe, consumePendingStop, retainInBackground } =
    useWebSocketContext();
  const { t } = useTranslation();

  // Callbacks arrive via props and change every render: read through a ref,
  // the subscription never re-registers and each command sees the latest.
  const latest = useRef({ ...props, router, t });
  latest.current = { ...props, router, t };

  // Picture in picture is the background, where the socket closes unless
  // something holds it: a remote Stop, Pause or Play would never arrive.
  useEffect(() => {
    if (!isPlaybackStopped)
      return offline ? blockRemotePlayForDownload() : retainInBackground();
  }, [offline, isPlaybackStopped, retainInBackground]);

  const dismissOnReturn = useRef(false);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" || !dismissOnReturn.current) return;
      dismissOnReturn.current = false;
      const { router } = latest.current;
      if (router.canGoBack()) router.back();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const handleMessage: Parameters<typeof subscribe>[1] = (data, message) => {
      const {
        offline,
        isPlaybackStopped,
        isPlaying,
        togglePlay,
        stopPlayback,
        router,
        t,
        nextTrack,
        previousTrack,
        rewindPlayback,
        fastForwardPlayback,
        seekPlayback,
        volumeUp,
        volumeDown,
        toggleMute,
        toggleOsd,
        toggleFullscreen,
        goHome,
        goToSettings,
        setAudioStreamIndex,
        setSubtitleStreamIndex,
        moveUp,
        moveDown,
        moveLeft,
        moveRight,
        select,
        pageUp,
        pageDown,
        setVolume,
        setRepeatMode,
        setShuffleMode,
        togglePictureInPicture,
        takeScreenshot,
        sendString,
        sendKey,
        playMediaSource,
        playTrailers,
      } = latest.current;
      if (offline || isPlaybackStopped) return;

      const command: string | undefined = data?.Command || data?.Name;
      if (
        !command ||
        !canHandleRemoteCommand(command, message.receivedInBackground)
      )
        return;

      const args = data?.Arguments as Record<string, string> | undefined; // Arguments is Dictionary<string, string>

      if (command === "PlayPause") {
        console.log("Command ~ PlayPause");
        togglePlay();
      } else if (command === "Stop") {
        console.log("Command ~ Stop");
        stopPlayback();
        // Another frame can arrive before the stopped player renders: it must
        // not act on it, nor pop a second page.
        latest.current.isPlaybackStopped = true;
        if (AppState.currentState !== "active") dismissOnReturn.current = true;
        else if (router.canGoBack()) router.back();
      } else if (command === "Pause") {
        console.log("Command ~ Pause");
        if (isPlaying()) {
          togglePlay();
        }
      } else if (command === "Unpause") {
        console.log("Command ~ Unpause");
        if (!isPlaying()) {
          togglePlay();
        }
      } else if (command === "NextTrack") {
        console.log("Command ~ NextTrack");
        nextTrack?.();
      } else if (command === "PreviousTrack") {
        console.log("Command ~ PreviousTrack");
        previousTrack?.();
      } else if (command === "Rewind") {
        console.log("Command ~ Rewind");
        rewindPlayback?.();
      } else if (command === "FastForward") {
        console.log("Command ~ FastForward");
        fastForwardPlayback?.();
      } else if (command === "Seek") {
        const positionStr = args?.SeekPositionTicks ?? data?.SeekPositionTicks;
        console.log("Command ~ Seek", { positionStr });
        if (positionStr != null) {
          const position = Number.parseInt(positionStr, 10);
          if (!Number.isNaN(position)) {
            seekPlayback?.(position);
          }
        }
      } else if (command === "Back") {
        console.log("Command ~ Back");
        if (router.canGoBack()) {
          router.back();
        }
      } else if (command === "GoHome") {
        console.log("Command ~ GoHome");
        goHome ? goHome() : router.push("/");
      } else if (command === "GoToSettings") {
        console.log("Command ~ GoToSettings");
        // TV keeps Settings as a tab of its own (utils/tvTabs.ts); the page in
        // More, where a phone has it, cannot be reached there.
        goToSettings
          ? goToSettings()
          : router.push(
              Platform.isTV ? "/(auth)/(tabs)/(tv-settings)" : "/settings",
            );
      } else if (command === "VolumeUp") {
        console.log("Command ~ VolumeUp");
        volumeUp?.();
      } else if (command === "VolumeDown") {
        console.log("Command ~ VolumeDown");
        volumeDown?.();
      } else if (command === "ToggleMute") {
        console.log("Command ~ ToggleMute");

        toggleMute?.();
      } else if (command === "ToggleOsd") {
        console.log("Command ~ ToggleOsd");
        toggleOsd?.();
      } else if (command === "ToggleFullscreen") {
        console.log("Command ~ ToggleFullscreen");
        toggleFullscreen?.();
      } else if (command === "SetAudioStreamIndex") {
        const indexStr = args?.Index;
        console.log("Command ~ SetAudioStreamIndex", { indexStr });
        if (indexStr) {
          const index = Number.parseInt(indexStr, 10);
          if (!Number.isNaN(index)) {
            setAudioStreamIndex?.(index);
          }
        }
      } else if (command === "SetSubtitleStreamIndex") {
        const indexStr = args?.Index;
        console.log("Command ~ SetSubtitleStreamIndex", { indexStr });
        if (indexStr) {
          const index = Number.parseInt(indexStr, 10);
          if (!Number.isNaN(index)) {
            setSubtitleStreamIndex?.(index);
          }
        }
      }
      // Neue Befehle hier implementieren
      else if (command === "MoveUp") {
        console.log("Command ~ MoveUp");
        moveUp?.();
      } else if (command === "MoveDown") {
        console.log("Command ~ MoveDown");
        moveDown?.();
      } else if (command === "MoveLeft") {
        console.log("Command ~ MoveLeft");
        moveLeft?.();
      } else if (command === "MoveRight") {
        console.log("Command ~ MoveRight");
        moveRight?.();
      } else if (command === "Select") {
        console.log("Command ~ Select");
        select?.();
      } else if (command === "PageUp") {
        console.log("Command ~ PageUp");
        pageUp?.();
      } else if (command === "PageDown") {
        console.log("Command ~ PageDown");
        pageDown?.();
      } else if (command === "SetVolume") {
        const volumeStr = args?.Volume;
        console.log("Command ~ SetVolume", { volumeStr });
        if (volumeStr) {
          const volumeValue = Number.parseInt(volumeStr, 10);
          if (!Number.isNaN(volumeValue)) {
            setVolume?.(volumeValue);
          }
        }
      } else if (command === "SetRepeatMode") {
        const mode = args?.Mode;
        console.log("Command ~ SetRepeatMode", { mode });
        if (mode) {
          setRepeatMode?.(mode);
        }
      } else if (command === "SetShuffleMode") {
        const mode = args?.Mode;
        console.log("Command ~ SetShuffleMode", { mode });
        if (mode) {
          setShuffleMode?.(mode);
        }
      } else if (command === "TogglePictureInPicture") {
        console.log("Command ~ TogglePictureInPicture");
        togglePictureInPicture?.();
      } else if (command === "TakeScreenshot") {
        console.log("Command ~ TakeScreenshot");
        takeScreenshot?.();
      } else if (command === "SendString") {
        const text = args?.Text;
        console.log("Command ~ SendString", { text });
        if (text) {
          sendString?.(text);
        }
      } else if (command === "SendKey") {
        const key = args?.Key;
        console.log("Command ~ SendKey", { key });
        if (key) {
          sendKey?.(key);
        }
      } else if (command === "PlayMediaSource") {
        const itemIdsStr = args?.ItemIds;
        const startPositionTicksStr = args?.StartPositionTicks;
        console.log("Command ~ PlayMediaSource", {
          itemIdsStr,
          startPositionTicksStr,
        });
        if (itemIdsStr) {
          const itemIds = itemIdsStr.split(",");
          let startPositionTicks: number | undefined;
          if (startPositionTicksStr) {
            const parsedTicks = Number.parseInt(startPositionTicksStr, 10);
            if (!Number.isNaN(parsedTicks)) {
              startPositionTicks = parsedTicks;
            }
          }
          playMediaSource?.(itemIds, startPositionTicks);
        }
      } else if (command === "PlayTrailers") {
        const itemId = args?.ItemId;
        console.log("Command ~ PlayTrailers", { itemId });
        if (itemId) {
          playTrailers?.(itemId);
        }
      } else if (command === "DisplayMessage") {
        console.log("Command ~ DisplayMessage");
        const title = args?.Header;
        const body = args?.Text;
        Alert.alert(t("player.message_from_server", { message: title }), body);
      }
    };

    // SyncPlay commands are scheduled by the coordinator: treating them as
    // ordinary remote commands would echo pause/seek back to the group.
    // "Playstate" carries a flat payload (SeekPositionTicks directly on Data);
    // "GeneralCommand" carries Name + Arguments. Both go through the same
    // extractor — data?.Command || data?.Name covers both shapes.
    const offGeneral = subscribe("GeneralCommand", handleMessage);
    const offPlaystate = subscribe("Playstate", handleMessage);
    const pendingStop = consumePendingStop();
    if (pendingStop) handleMessage(pendingStop.Data, pendingStop);
    return () => {
      offGeneral();
      offPlaystate();
    };
  }, [subscribe, consumePendingStop]);
};
