import type { Api } from "@jellyfin/sdk";
import type { TFunction } from "i18next";
import type { AudioTranscodeModeType } from "@/utils/profiles/native";
import type { RecordContext } from "../engine/transitions";
import type { NetworkAccess } from "../engine/types";
import { getRequest } from "../store/store";
import type { DownloadRecord, DownloadRequest } from "../store/types";
import { isTranscoded } from "./handOver";

/** What the door needs of the session. `currentDoorContext` reads it as it is now. */
export interface DoorContext {
  api: Api | null;
  userId?: string;
  serverId?: string;
  /** The address the server is saved under. `api` can be on its local one. */
  serverUrl?: string;
  /** Aborted once this account has left: nothing of it may be written or sent any more. */
  signal?: AbortSignal;
  audioMode?: AudioTranscodeModeType;
  network: NetworkAccess;
  t: TFunction;
}

/** The requests behind a record, without the ones that are gone or cannot be read. */
export const requestsOf = ({ wantedBy }: DownloadRecord): DownloadRequest[] =>
  wantedBy.flatMap((id) => getRequest(id) ?? []);

/**
 * Whether the account signed in asked for the title. One of another account waits for it: this one
 * may have no right to it, and another server does not know it.
 */
export function isOfAccount(
  record: DownloadRecord,
  { userId, serverId, signal }: DoorContext,
): boolean {
  if (!userId || signal?.aborted) return false;
  const requests = requestsOf(record);
  // Nothing readable says whose it is: it goes on with whoever is there.
  if (requests.length === 0) return true;
  return requests.some(
    (request) =>
      request.userId === userId &&
      // A copy of a server has the same users.
      (!request.serverId || !serverId || request.serverId === serverId),
  );
}

/** What the engine's rules need to know about a record. */
export const recordContext = (
  record: DownloadRecord,
  network: NetworkAccess,
): RecordContext => ({
  requests: requestsOf(record),
  network,
  transcoded: isTranscoded(record),
  now: Date.now(),
});
