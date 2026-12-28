import type { DownloadRecord } from "../store/types";
import type { EngineResume } from "./types";

/** What the engine knows about resuming a record, with nothing kept when it never ran. */
export function engineResume({ resume }: DownloadRecord): EngineResume {
  return { keptBytes: 0, reachedBytes: 0, tries: 0, ...resume };
}
