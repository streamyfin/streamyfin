import type { TFunction } from "i18next";
import type { RemotePadStringKey } from "@/modules/mpv-player/src/cast/Cast.types";

/** The texts of the remote's pad, for the two native screens that open it. */
export const remotePadStrings = (
  t: TFunction,
): Record<RemotePadStringKey, string> => ({
  remotePad: t("player.remote_pad"),
  remoteUp: t("player.remote_up"),
  remoteDown: t("player.remote_down"),
  remoteLeft: t("player.remote_left"),
  remoteRight: t("player.remote_right"),
  remoteSelect: t("player.remote_select"),
  remoteBack: t("common.back"),
  remoteHome: t("tabs.home"),
  remoteMenu: t("player.remote_menu"),
  remoteText: t("player.remote_text"),
  remoteMessage: t("player.remote_message"),
  remoteSend: t("player.remote_send"),
});
