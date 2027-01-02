import { File, Paths } from "expo-file-system";
import { downloadFile } from "@/utils/customHeaders/downloadFile";

/** The bytes of a small file of the server's, with the custom headers its address gets. */
export const downloadBytes = async (
  url: string,
  customHeaders: Record<string, string> | undefined,
): Promise<Uint8Array> => {
  const copy = new File(
    Paths.cache,
    `bytes-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await downloadFile(url, copy, {}, customHeaders);
    return await copy.bytes();
  } finally {
    if (copy.exists) copy.delete();
  }
};
