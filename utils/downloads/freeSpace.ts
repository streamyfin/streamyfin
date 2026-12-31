import { Paths } from "expo-file-system";

/** Bytes left on the volume downloads are written to, undefined when the system does not say. */
export const freeSpace = (): number | undefined => {
  try {
    const bytes: number | null = Paths.availableDiskSpace;
    return typeof bytes === "number" && bytes >= 0 ? bytes : undefined;
  } catch {
    return undefined;
  }
};
