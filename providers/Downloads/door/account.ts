import { Platform } from "react-native";
import { LEGACY_PENDING_DOWNLOADS_KEY } from "@/constants/Downloads";
import BackgroundDownloader from "@/modules/background-downloader";
import { isUrlForBaseUrl } from "@/utils/customHeaders";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { getPreviousServers } from "@/utils/secureCredentials";
import { isFinished } from "../store/downloadedItem";
import { listRecords, putRecord, putRequest } from "../store/store";
import type { DownloadRequest } from "../store/types";
import { isOnServer, serverAddress, withoutToken } from "./address";
import { carryOverPending } from "./carryPending";
import { type DoorContext, requestsOf } from "./context";
import { cancelEach, cancelStarts } from "./door";
import {
  isInQueue,
  leaveNative,
  queueFromItsEnd,
  stopUnwanted,
} from "./nativeQueue";
import { deleteTransfer, getTransfer, listTransferIds } from "./transferStore";

type Account = Pick<DoorContext, "userId" | "serverId" | "serverUrl">;

let account = new AbortController();

/** Aborted once the account signed in now has left. */
export const accountSignal = (): AbortSignal => account.signal;

/**
 * Stops every transfer of the account that leaves, and drops from the device what says where they
 * come from: addresses, tokens and the proxy's headers. The titles stay in line for its return.
 */
export async function stopDownloads(): Promise<void> {
  account.abort();
  account = new AbortController();
  try {
    // The titles of the previous version first: its list has their addresses too, and goes with
    // them. When they cannot all be saved it stays, for the next launch.
    carryOverPending({ api: null });
    noteAccounts({});
    storage.remove(LEGACY_PENDING_DOWNLOADS_KEY);
  } catch (error) {
    writeErrorLog("Could not drop the list of the previous version", error);
  }
  // All of them before the first wait: the app can be closed at any time after a sign-out.
  for (const id of listTransferIds()) deleteTransfer(id);
  const stopped = listRecords().filter(
    (record) => !isInQueue(record) && !isFinished(record),
  );
  const leaving = [...queueFromItsEnd(), ...stopped];
  for (const record of leaving) {
    try {
      const next = withoutToken(record);
      if (next !== record) putRecord(next);
    } catch (error) {
      writeErrorLog("Could not drop the token of a download", error);
    }
  }

  for (const { id } of leaving) {
    try {
      await leaveNative(id);
    } catch (error) {
      writeErrorLog("Could not note a download that waits", error);
    }
  }
  // What a pause could not stop, or no record names. Not `cancelAllDownloads`: the music has no
  // item id, and would wait for good for a track stopped without a word.
  for (const transfer of await BackgroundDownloader.getActiveDownloads()) {
    if (!transfer.itemId) continue;
    try {
      await stopUnwanted(transfer);
    } catch (error) {
      writeErrorLog("Could not stop a download native still had", error);
    }
  }
}

/** The request with its server, and with the account signed in when it has none and is on it. */
function withAccount(
  request: DownloadRequest,
  link: string | undefined,
  { userId, serverId, serverUrl }: Account,
): DownloadRequest {
  if (request.userId && request.serverUrl) return request;
  const address = request.serverUrl ?? (link && serverAddress(link));
  const isHere = address ? isOnServer(address, serverUrl) : !request.userId;
  return {
    ...request,
    serverUrl: isHere && serverUrl ? serverAddress(serverUrl) : address,
    ...(isHere && !request.userId && { userId, serverId }),
  };
}

/**
 * Notes who the titles carried over from an earlier version belong to: the first account to sign
 * in on the server of their address. That address goes when its account leaves, so what it says of
 * the server is noted first.
 */
export function noteAccounts(context: Account): void {
  for (const record of listRecords()) {
    if (isFinished(record)) continue;
    const link = getTransfer(record.id)?.url;
    for (const request of requestsOf(record)) {
      const next = withAccount(request, link, context);
      if (next !== request) putRequest(next);
    }
  }
}

/** Gives up what is not finished of a server the user removes. Finished titles stay. */
export function cancelForServer(serverUrl: string): void {
  if (Platform.isTV) return;
  // One saved under a longer address, or reached on the same local one, keeps its titles.
  const others = getPreviousServers()
    .map(({ address }) => serverAddress(address))
    .filter((other) => !isUrlForBaseUrl(serverUrl, other));
  const isThere = ({
    serverUrl: address,
  }: Pick<DownloadRequest, "serverUrl">) =>
    !!address &&
    isOnServer(address, serverUrl) &&
    !others.some((other) => isUrlForBaseUrl(address, other));
  // Those still being prepared have no record yet.
  cancelStarts(isThere);
  cancelEach(
    listRecords().filter(
      (record) => !isFinished(record) && requestsOf(record).some(isThere),
    ),
  );
}
