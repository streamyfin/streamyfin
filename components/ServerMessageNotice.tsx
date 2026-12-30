import { useAtomValue } from "jotai";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState, Platform } from "react-native";
import { DEFAULT_MESSAGE_HEADER } from "@/constants/Jellyfin";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import { userAtom } from "@/utils/atoms/api";
import { onAppForeground } from "@/utils/onAppForeground";

type ServerMessage = { header?: string; text?: string };

/**
 * Shows a message sent from the server dashboard (the DisplayMessage command). Mounted once at the root so phones
 * play in the native player, where no JS player hook runs, and a message can come with no player open at all.
 * Renders nothing.
 */
export function ServerMessageNotice() {
  const { t } = useTranslation();
  const { subscribe } = useWebSocketContext();
  const userId = useAtomValue(userAtom)?.Id;
  const waiting = useRef<ServerMessage[]>([]);
  const latestT = useRef(t);
  useLayoutEffect(() => {
    latestT.current = t;
  }, [t]);

  // A message is for the account it was sent to. Not keyed on the api: the home and remote addresses swap it.
  // biome-ignore lint/correctness/useExhaustiveDependencies(userId): empties the queue when the account changes
  useEffect(
    () => () => {
      waiting.current = [];
    },
    [userId],
  );

  useEffect(() => {
    // One alert at a time, oldest first, so none is lost. Set while one is up: puts its message back in the queue it
    // came from, which is dropped by then if the account changed.
    let putBack: (() => void) | null = null;
    const showNext = () => {
      const queue = waiting.current;
      const next = queue.shift();
      if (!next) {
        putBack = null;
        return;
      }
      const putThisBack = () => {
        queue.unshift(next);
        putBack = null;
      };
      putBack = putThisBack;
      const { header, text } = next;
      Alert.alert(
        header && header !== DEFAULT_MESSAGE_HEADER
          ? latestT.current("player.message_from_server", { message: header })
          : latestT.current("player.untitled_message_from_server"),
        text,
        [
          {
            text: latestT.current("common.ok"),
            onPress: () => {
              if (putBack === putThisBack) showNext();
            },
          },
        ],
        // Another alert replaced it, which only happens on Android.
        {
          onDismiss: () => {
            if (putBack === putThisBack) putThisBack();
          },
        },
      );
    };

    const unsubscribe = subscribe("GeneralCommand", (data) => {
      if (data?.Name !== "DisplayMessage") return;
      waiting.current.push({
        header: data.Arguments?.Header,
        text: data.Arguments?.Text,
      });
      if (!putBack && AppState.currentState === "active") showNext();
    });
    const stopWaiting = onAppForeground(() => {
      // Android drops an alert asked for as the app pauses and calls nothing back, so ask again. One that is still
      // up gives way to the new one.
      if (Platform.OS === "android") putBack?.();
      if (!putBack) showNext();
    });
    return () => {
      unsubscribe();
      stopWaiting();
    };
  }, [subscribe]);

  return null;
}
