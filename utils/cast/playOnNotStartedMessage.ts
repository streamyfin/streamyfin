import type { TFunction } from "i18next";
import type { RemoteLoadResult } from "@/modules/mpv-player/src/cast/Cast.types";

/** Why a Play On device did not start a play, for the user, or null when it did or a newer play replaced it. */
export const playOnNotStartedMessage = (
  t: TFunction,
  { outcome }: RemoteLoadResult,
  name: string,
): string | null => {
  switch (outcome) {
    case "loaded":
    case "superseded":
      return null;
    // The server took it and the device never showed the item: asleep, or on a page that plays nothing.
    case "timedOut":
      return t("player.play_on_did_not_start", { name });
    default:
      return t("home.sessions.play_failed", { name });
  }
};
