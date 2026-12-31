import type { Api } from "@jellyfin/sdk";
import type { TFunction } from "i18next";
import type { AudioTranscodeModeType } from "@/utils/profiles/native";
import type { RecordContext } from "../engine/transitions";
import type { NetworkAccess } from "../engine/types";
import { getRequest } from "../store/store";
import type { DownloadRecord } from "../store/types";
import { isTranscoded } from "./handOver";

/** What the door needs of the session. `currentDoorContext` reads it as it is now. */
export interface DoorContext {
  api: Api | null;
  userId?: string;
  audioMode?: AudioTranscodeModeType;
  network: NetworkAccess;
  t: TFunction;
}

/** What the engine's rules need to know about a record. */
export const recordContext = (
  record: DownloadRecord,
  network: NetworkAccess,
): RecordContext => ({
  requests: record.wantedBy.flatMap((id) => getRequest(id) ?? []),
  network,
  transcoded: isTranscoded(record),
  now: Date.now(),
});
