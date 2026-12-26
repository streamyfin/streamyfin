/**
 * Mapping between Streamyfin's local settings and the Jellyfin user profile.
 *
 * Nothing heavy imported, so the mapping is unit-testable: the hook that uses it
 * pulls in the Jellyfin SDK, react-query and jotai, which is more than a test
 * runner can load.
 */
import type {
  CultureDto,
  UserConfiguration,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { Settings } from "@/utils/atoms/settings";
import { ORIGINAL_LANGUAGE } from "@/utils/jellyfin/serverVersion";

/**
 * Translate a Streamyfin settings patch into a Jellyfin user-configuration
 * patch.
 *
 * Only fields present in `update` are emitted in the payload. Omitted keys
 * are left out so spreading the payload onto `user.Configuration` preserves
 * existing server values — avoiding wiping preferences if an edit occurs
 * before local seeding completes.
 *
 * An explicit `null` language (the picker's "None" row) is mapped to `""`
 * to clear the preference on the server.
 */
export function buildUserConfigurationPayload(
  update: Partial<Settings>,
): Partial<UserConfiguration> {
  const payload: Partial<UserConfiguration> = {};

  if (update?.subtitleMode !== undefined) {
    payload.SubtitleMode = update.subtitleMode;
  }
  if (update?.playDefaultAudioTrack !== undefined) {
    payload.PlayDefaultAudioTrack = update.playDefaultAudioTrack;
  }
  if (update?.rememberAudioSelections !== undefined) {
    payload.RememberAudioSelections = update.rememberAudioSelections;
  }
  if (update?.rememberSubtitleSelections !== undefined) {
    payload.RememberSubtitleSelections = update.rememberSubtitleSelections;
  }

  if (update?.defaultAudioLanguage !== undefined) {
    payload.AudioLanguagePreference =
      update.defaultAudioLanguage === null
        ? ""
        : (update.defaultAudioLanguage?.ThreeLetterISOLanguageName ?? "");
  }

  if (update?.defaultSubtitleLanguage !== undefined) {
    payload.SubtitleLanguagePreference =
      update.defaultSubtitleLanguage === null
        ? ""
        : (update.defaultSubtitleLanguage?.ThreeLetterISOLanguageName ?? "");
  }

  return payload;
}

/**
 * The other way round: the settings a Jellyfin profile stands for.
 *
 * Only keys the server actually sent. Spreading an absent field in as
 * `undefined` would blank a perfectly good local value, and a toggle whose
 * value is `undefined` renders off and refuses to stay on.
 */
export function settingsOfUserConfiguration(
  config: Partial<UserConfiguration>,
  cultures: readonly CultureDto[],
  supportsOriginalLanguage: boolean,
): Partial<Settings> {
  const findCulture = (code: string | null) =>
    code
      ? cultures.find((c) => c.ThreeLetterISOLanguageName === code)
      : undefined;
  const settings: Partial<Settings> = {};
  if (config.SubtitleLanguagePreference !== undefined) {
    settings.defaultSubtitleLanguage = findCulture(
      config.SubtitleLanguagePreference,
    );
  }
  const audio = config.AudioLanguagePreference;
  if (audio !== undefined) {
    // The original-language sentinel is not an ISO code and so is absent
    // from the cultures list: it has to be carried through as-is.
    settings.defaultAudioLanguage =
      audio === ORIGINAL_LANGUAGE && supportsOriginalLanguage
        ? ({ ThreeLetterISOLanguageName: ORIGINAL_LANGUAGE } as CultureDto)
        : findCulture(audio);
  }
  if (config.SubtitleMode !== undefined) {
    settings.subtitleMode = config.SubtitleMode;
  }
  if (config.PlayDefaultAudioTrack !== undefined) {
    settings.playDefaultAudioTrack = config.PlayDefaultAudioTrack;
  }
  if (config.RememberAudioSelections !== undefined) {
    settings.rememberAudioSelections = config.RememberAudioSelections;
  }
  if (config.RememberSubtitleSelections !== undefined) {
    settings.rememberSubtitleSelections = config.RememberSubtitleSelections;
  }
  return settings;
}
