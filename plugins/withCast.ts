import {
  AndroidConfig,
  type ConfigPlugin,
  withInfoPlist,
  withStringsXml,
} from "expo/config-plugins";

/**
 * The Cast SDK is configured by the native module (the Cast support of
 * modules/mpv-player), which picks the receiver at launch: a stable and a beta
 * receiver id, and the channel the build follows while the user has chosen
 * none. iOS reads them from the Info.plist keys below, Android from the string
 * resources below. This plugin writes those, plus the Bonjour services iOS
 * requires before an app may browse the local network for Cast devices, one
 * per receiver: either channel must find the TVs without a rebuild. Session
 * options, the options provider and the notification live in the module, not
 * here. NSLocalNetworkUsageDescription is declared in app.json for the
 * Jellyfin server already and covers Cast discovery too.
 */
export type CastReceiverChannel = "stable" | "beta";

export interface WithCastOptions {
  stableAppId: string;
  betaAppId: string;
  /** The channel followed until the user picks one. */
  defaultChannel: CastReceiverChannel;
}

export const CAST_STABLE_APP_ID_PLIST_KEY = "StreamyfinCastStableAppId";
export const CAST_BETA_APP_ID_PLIST_KEY = "StreamyfinCastBetaAppId";
export const CAST_DEFAULT_CHANNEL_PLIST_KEY = "StreamyfinCastDefaultChannel";
export const CAST_STABLE_APP_ID_STRING = "streamyfin_cast_stable_app_id";
export const CAST_BETA_APP_ID_STRING = "streamyfin_cast_beta_app_id";
export const CAST_DEFAULT_CHANNEL_STRING = "streamyfin_cast_default_channel";

// A Cast application id as the Cast developer console issues it.
const RECEIVER_APP_ID = /^[0-9A-F]{8}$/;
const CHANNELS: readonly string[] = ["stable", "beta"];

/** Fails the prebuild on a value the native side would not use, naming the field. */
export const assertCastOptions = (options: WithCastOptions): void => {
  for (const field of ["stableAppId", "betaAppId"] as const) {
    if (!RECEIVER_APP_ID.test(options[field])) {
      throw new Error(
        `withCast: ${field} must be 8 uppercase hexadecimal characters`,
      );
    }
  }
  if (!CHANNELS.includes(options.defaultChannel)) {
    throw new Error(
      `withCast: defaultChannel must be one of ${CHANNELS.join(", ")}`,
    );
  }
};

/** The Bonjour services with the Cast ones added once, existing order kept. */
export const castBonjourServices = (
  existing: string[] | undefined,
  receiverAppIds: readonly string[],
): string[] => [
  ...new Set([
    ...(existing ?? []),
    "_googlecast._tcp",
    ...receiverAppIds.map((id) => `_${id}._googlecast._tcp`),
  ]),
];

const withCast: ConfigPlugin<WithCastOptions> = (config, options) => {
  assertCastOptions(options);
  const { stableAppId, betaAppId, defaultChannel } = options;

  config = withInfoPlist(config, (plist) => {
    plist.modResults.NSBonjourServices = castBonjourServices(
      plist.modResults.NSBonjourServices as string[] | undefined,
      [stableAppId, betaAppId],
    );
    plist.modResults[CAST_STABLE_APP_ID_PLIST_KEY] = stableAppId;
    plist.modResults[CAST_BETA_APP_ID_PLIST_KEY] = betaAppId;
    plist.modResults[CAST_DEFAULT_CHANNEL_PLIST_KEY] = defaultChannel;
    return plist;
  });

  return withStringsXml(config, (strings) => {
    strings.modResults = AndroidConfig.Strings.setStringItem(
      [
        [CAST_STABLE_APP_ID_STRING, stableAppId],
        [CAST_BETA_APP_ID_STRING, betaAppId],
        [CAST_DEFAULT_CHANNEL_STRING, defaultChannel],
      ].map(([name, value]) => ({
        $: { name, translatable: "false" },
        _: value,
      })),
      strings.modResults,
    );
    return strings;
  });
};

export default withCast;
