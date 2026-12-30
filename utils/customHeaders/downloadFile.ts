import axios from "axios";
import { type DownloadOptions, File } from "expo-file-system";
import { FILE_DOWNLOAD_TIMEOUT_MS } from "@/constants/Downloads";
import { hasHeaders } from "./optionalHeaders";

/**
 * `File.downloadFileAsync` for a file of the server's, with the custom headers its address gets.
 *
 * The native download has a client of its own, which would take them wherever a redirect leads.
 * With any, the file comes through axios, whose client keeps them to the server they are for
 * (modules/network-session). Not `fetch`: on Android it hands over a body cut halfway as if it
 * were whole. The file is written beside its place and moved there once whole, so a download or a
 * write that fails leaves nothing a later one would take for it, and an older file as it was.
 */
export async function downloadFile(
  url: string,
  destination: File,
  options: Pick<DownloadOptions, "headers" | "idempotent" | "signal">,
  customHeaders?: Record<string, string> | null,
): Promise<File> {
  if (!hasHeaders(customHeaders)) {
    return File.downloadFileAsync(url, destination, options);
  }

  const { headers, idempotent, signal } = options;
  if (destination.exists && !idempotent) {
    throw new Error("The destination already exists");
  }
  const { data, headers: answered } = await axios
    .get<ArrayBuffer>(url, {
      headers: { ...customHeaders, ...headers },
      responseType: "arraybuffer",
      signal,
      timeout: FILE_DOWNLOAD_TIMEOUT_MS,
    })
    .catch((error: Error) => {
      // An axios error carries the headers it was sent with, and the callers log what they catch.
      throw new Error(`Download failed: ${error.message}`);
    });
  // On Android, a connection closed between two chunks ends in an error without a message, which
  // React Native reports as a success with no body.
  if (data.byteLength === 0 && answered["content-length"] !== "0") {
    throw new Error("Download failed: the body never came");
  }
  const part = new File(`${destination.uri}.part`);
  try {
    await part.write(data);
    await part.move(destination, { overwrite: true });
  } catch (error) {
    if (part.exists) part.delete();
    throw error;
  }
  return destination;
}
