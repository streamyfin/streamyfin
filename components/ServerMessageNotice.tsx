import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState } from "react-native";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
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
  const latestT = useRef(t);
  useLayoutEffect(() => {
    latestT.current = t;
  }, [t]);

  useEffect(() => {
    // One alert at a time, oldest first, so none is lost.
    const queue: ServerMessage[] = [];
    let showing = false;
    const showNext = () => {
      const next = queue.shift();
      showing = next !== undefined;
      if (!next) return;
      Alert.alert(
        latestT.current("player.message_from_server", { message: next.header }),
        next.text,
        [{ text: latestT.current("common.ok"), onPress: showNext }],
        // Another alert replaced it, which only happens on Android.
        {
          onDismiss: () => {
            queue.unshift(next);
            showing = false;
          },
        },
      );
    };

    const unsubscribe = subscribe("GeneralCommand", (data) => {
      if (data?.Name !== "DisplayMessage") return;
      queue.push({
        header: data.Arguments?.Header,
        text: data.Arguments?.Text,
      });
      if (!showing && AppState.currentState === "active") showNext();
    });
    const stopWaiting = onAppForeground(() => {
      if (!showing) showNext();
    });
    return () => {
      unsubscribe();
      stopWaiting();
    };
  }, [subscribe]);

  return null;
}
