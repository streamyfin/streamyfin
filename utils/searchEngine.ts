import type { Settings } from "@/utils/atoms/settings";

/**
 * The engine that answers the searches: the one picked, or Jellyfin while the
 * account signed in has no address for it. The pick is the device's and the
 * address the account's, so the pick stays as it is for the others.
 */
export const searchEngineInUse = (
  settings:
    | Pick<Settings, "searchEngine" | "streamyStatsServerUrl">
    | null
    | undefined,
): Settings["searchEngine"] =>
  settings?.searchEngine === "Streamystats" && settings.streamyStatsServerUrl
    ? "Streamystats"
    : "Jellyfin";
