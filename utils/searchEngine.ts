import type { Settings } from "@/utils/atoms/settings";

/**
 * Whether Streamystats answers the person's searches, which leaves the Marlin switch nothing
 * to choose. Read from the engine itself rather than from a Streamystats address being set:
 * an administrator can set Streamystats up for its other pages and keep Jellyfin search.
 */
export const streamystatsAnswersSearch = (
  settings: Pick<Settings, "searchEngine"> | null | undefined,
): boolean => settings?.searchEngine === "Streamystats";

/** The setting that holds the address of each engine that needs one. */
const ENGINE_ADDRESS = {
  Streamystats: "streamyStatsServerUrl",
  Marlin: "marlinServerUrl",
} as const;

/**
 * The engine that answers the searches: the one picked, or Jellyfin while the
 * account signed in has no address for it. The pick is the device's and the
 * address the account's, so the pick stays as it is for the others.
 */
export const searchEngineInUse = (
  settings:
    | Pick<
        Settings,
        "searchEngine" | "streamyStatsServerUrl" | "marlinServerUrl"
      >
    | null
    | undefined,
): Settings["searchEngine"] => {
  const picked = settings?.searchEngine;
  if (!settings || !picked || picked === "Jellyfin") return "Jellyfin";
  return settings[ENGINE_ADDRESS[picked]] ? picked : "Jellyfin";
};
