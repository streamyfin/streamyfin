import i18next from "i18next";
import { MINI_PLAYER_ARTWORK_SIZE } from "@/constants/MiniPlayer";
import {
  answerPlayOnLoad,
  connectToCastDevice,
  endPlayOnSession,
  publishPlayOnPlayback,
  remoteTarget,
  setPlayOnDevices,
} from "@/modules/mpv-player/src/cast";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { createPlayOnController } from "./controller";
import { createPlayOnServer } from "./server";

/** The app's one controller of other Jellyfin clients. PlayOnController.tsx gives it the account and the socket. */
export const playOn = createPlayOnController({
  createServer: createPlayOnServer,
  native: {
    setDevices: setPlayOnDevices,
    publish: publishPlayOnPlayback,
    answerLoad: answerPlayOnLoad,
    endSession: endPlayOnSession,
    connect: connectToCastDevice,
    target: remoteTarget,
  },
  imageUrl: ({ api }, item) =>
    getItemImageUrl(
      api,
      item,
      item.MediaType === "Audio" ? "album" : "poster",
      {
        width: MINI_PLAYER_ARTWORK_SIZE,
        height: MINI_PLAYER_ARTWORK_SIZE,
      },
    ),
  language: () => i18next.language,
});
