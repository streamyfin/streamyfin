import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { Paths } from "expo-file-system";
import { Platform } from "react-native";
import { filePathToUri, rebaseOntoDocuments, safeNamePart } from "../utils";
import type { DownloadRecordFile } from "./types";

type StoredPath = Pick<DownloadRecordFile, "location" | "relativePath">;

/** What a conversion is delivered in, and the name every download had before this store. */
const CONVERTED_EXTENSION = "mp4";

export function recordId(itemId: string, mediaSourceId: string): string {
  return `${itemId}.${mediaSourceId}`;
}

/** Name of a new download's file. Unique, unlike a name made from the title. */
export function mediaFileName(
  itemId: string,
  mediaSourceId: string,
  extension: string,
): string {
  return [itemId, mediaSourceId, extension].map(safeNamePart).join(".");
}

/** The extension of what the server sends: its own file's for an original. */
export function extensionFor(
  mediaSource: MediaSourceInfo,
  transcoded: boolean,
): string {
  if (transcoded) return CONVERTED_EXTENSION;
  const path = mediaSource.Path ?? "";
  // A remote source's path is a URL, whose last dot can be anywhere in its query.
  const fromPath = path.includes("://")
    ? undefined
    : /\.([a-z0-9]+)$/i.exec(path)?.[1];
  // A container can list every name it goes by: "mov,mp4,m4a".
  const extension = fromPath ?? mediaSource.Container?.split(",")[0];
  return (extension || CONVERTED_EXTENSION).toLowerCase();
}

// "." and "..", spelled out or percent-encoded. A subtitle's location comes from the server.
const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)/i;

function documentsUri(): string {
  return Paths.document.uri.replace(/\/+$/, "");
}

/**
 * A stored location, a URI or a plain path, as one that survives a move of the app's container.
 * Undefined when it is not inside Documents, as a subtitle still at its server URL.
 */
export function toStoredPath(stored: string): StoredPath | undefined {
  const documents = documentsUri();
  const uri = filePathToUri(
    // Android's directory never moves, and another app's looks like an older one of ours.
    Platform.OS === "ios" ? rebaseOntoDocuments(stored, documents) : stored,
  );
  if (!uri.startsWith(`${documents}/`)) return undefined;
  const relativePath = uri.slice(documents.length).replace(/^\/+|\/+$/g, "");
  if (!relativePath || DOT_SEGMENT.test(relativePath)) return undefined;
  return { location: "internal", relativePath };
}

/** Where a stored file is now. */
export function resolveFileUri({ relativePath }: StoredPath): string {
  return `${documentsUri()}/${relativePath}`;
}
