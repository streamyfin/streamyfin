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
    const show = ({ header, text }: ServerMessage) =>
      Alert.alert(
        latestT.current("player.message_from_server", { message: header }),
        text,
      );

    let waiting: ServerMessage | null = null;
    const unsubscribe = subscribe("GeneralCommand", (data) => {
      if (data?.Name !== "DisplayMessage") return;
      const message = {
        header: data.Arguments?.Header,
        text: data.Arguments?.Text,
      };
      if (AppState.currentState === "active") show(message);
      else waiting = message;
    });
    const stopWaiting = onAppForeground(() => {
      const message = waiting;
      waiting = null;
      if (message) show(message);
    });
    return () => {
      unsubscribe();
      stopWaiting();
    };
  }, [subscribe]);

  return null;
}
