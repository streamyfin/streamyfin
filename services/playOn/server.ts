import type { Api } from "@jellyfin/sdk";
import {
  GeneralCommandType,
  PlayCommand,
  type PlaystateCommand,
  type SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api/session-api";
import {
  PLAY_ON_MESSAGE_MS,
  PLAY_ON_REQUEST_TIMEOUT_MS,
} from "@/constants/PlayOn";
import type { ReceiverPlayRequest } from "@/modules/mpv-player/src/cast/Cast.types";

/** The account the devices are controlled with. */
export interface PlayOnAccount {
  api: Api;
  userId: string;
  serverId: string | null;
  /** Who a message on the device's screen is from; the server signs it itself without a name. */
  userName: string | null;
}

/** The sessions API as the controller uses it. */
export interface PlayOnServer {
  /** The sessions this user may control, this device's own among them. */
  sessions(): Promise<SessionInfoDto[]>;
  play(sessionId: string, request: ReceiverPlayRequest): Promise<void>;
  /** Puts items at the end of the queue the device plays. */
  playLast(sessionId: string, itemIds: string[]): Promise<void>;
  playstate(
    sessionId: string,
    command: PlaystateCommand,
    seekPositionTicks?: number,
  ): Promise<void>;
  command(
    sessionId: string,
    name: GeneralCommandType,
    args?: Record<string, string>,
  ): Promise<void>;
  message(sessionId: string, text: string): Promise<void>;
}

const OPTIONS = { timeout: PLAY_ON_REQUEST_TIMEOUT_MS };

export const createPlayOnServer = (account: PlayOnAccount): PlayOnServer => {
  const api = getSessionApi(account.api);
  return {
    async sessions() {
      // No `activeWithinSeconds`: a client idle on its home screen keeps its socket while its last activity ages.
      const { data } = await api.getSessions(
        { controllableByUserId: account.userId },
        OPTIONS,
      );
      // A reverse proxy can answer with a page or an error object, which says nothing of any device.
      if (!Array.isArray(data)) throw new Error("The sessions are not a list");
      return data;
    },
    async play(sessionId, request) {
      await api.play(
        {
          sessionId,
          playCommand: PlayCommand.PlayNow,
          itemIds: request.items.map(({ id }) => id),
          startIndex: request.startIndex,
          // Always sent: without it a client starts over, or where it likes.
          startPositionTicks: request.startPositionTicks ?? 0,
          mediaSourceId: request.mediaSourceId,
          audioStreamIndex: request.audioStreamIndex,
          subtitleStreamIndex: request.subtitleStreamIndex,
        },
        OPTIONS,
      );
    },
    async playLast(sessionId, itemIds) {
      await api.play(
        { sessionId, playCommand: PlayCommand.PlayLast, itemIds },
        OPTIONS,
      );
    },
    async playstate(sessionId, command, seekPositionTicks) {
      await api.sendPlaystateCommand(
        { sessionId, command, seekPositionTicks },
        OPTIONS,
      );
    },
    async command(sessionId, name, args = {}) {
      await api.sendFullGeneralCommand(
        { sessionId, generalCommand: { Name: name, Arguments: args } },
        OPTIONS,
      );
    },
    async message(sessionId, text) {
      await api.sendMessageCommand(
        {
          sessionId,
          messageCommand: {
            Header: account.userName,
            Text: text,
            TimeoutMs: PLAY_ON_MESSAGE_MS,
          },
        },
        OPTIONS,
      );
    },
  };
};
