import { AUDIO_LOOKAHEAD_CACHE_SHARE } from "@/constants/Music";
import { defaultValues, type Settings } from "@/utils/atoms/settings";

/** The bytes the look-ahead may fill in the audio cache. What does not fit streams instead. */
export const lookaheadBudgetBytes = (settings: Partial<Settings> | null) =>
  (settings?.audioMaxCacheSizeMB ?? defaultValues.audioMaxCacheSizeMB) *
  1024 *
  1024 *
  AUDIO_LOOKAHEAD_CACHE_SHARE;
