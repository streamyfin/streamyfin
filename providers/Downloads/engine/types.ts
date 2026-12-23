/** Downloads that wait for each other. Lanes run side by side. */
export type DownloadLane = "video" | "audio" | "cache";

/** The connection the device has. Metered covers mobile data, roaming and a limited hotspot. */
export type NetworkAccess = "none" | "metered" | "unmetered";

/**
 * Why a transfer stopped, told by the native side as a kind and not as a sentence: iOS words its
 * errors in the user's language.
 */
export type TransferFailure =
  /** The server did not answer: refused, unknown host, timed out before a response. */
  | { kind: "unreachable" }
  /** The server answered, then the transfer broke on the way. */
  | { kind: "cut" }
  | { kind: "http"; status: number }
  /** The transfer ended as if complete, but the conversion stops before the end of the title. */
  | { kind: "incomplete" }
  /** The bytes already here belong to a file the server no longer has. */
  | { kind: "file_changed" }
  | { kind: "no_space" }
  | { kind: "other" };

/**
 * What happens to a record. `keptBytes` is what the device can resume from, 0 for nothing.
 *
 * An event says nothing about which transfer it comes from. The caller drops those of a transfer
 * it replaced: after a pause and a quick resume, the error of the first one would pass for an
 * error of the second.
 */
export type EngineEvent =
  | { type: "started" }
  | { type: "paused"; keptBytes: number }
  | { type: "resumed" }
  /** The transfer is gone and nobody asked for it: app swiped away or killed, phone restarted. */
  | { type: "interrupted"; keptBytes: number }
  | { type: "failed"; failure: TransferFailure; keptBytes: number }
  /** There is room again for a record that waits for space. */
  | { type: "space_freed" }
  | { type: "retried" }
  | { type: "completed" };

/** What the engine keeps in `DownloadRecord.resume`. */
export type EngineResume = {
  /** Where the next transfer starts. */
  keptBytes: number;
  /** The furthest this file ever got. Going past it is what makes the failures no longer in a row. */
  reachedBytes: number;
  /** Tries since the last progress, counted against the record or not. Sets the next delay. */
  tries: number;
  /** When the next try is due, while the record waits for the server. */
  retryAt?: number;
  /** After a 401 or a 403: `needed` until the start that builds the address and headers again. */
  freshAddress?: "needed" | "tried";
  /** When a cut was last counted, for as long as it could still be the network's doing. */
  cutAt?: number;
  /** The file changed on the server once already, and the download started over. */
  restarted?: boolean;
};
