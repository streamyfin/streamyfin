import type {
  CultureDto,
  PublicSystemInfo,
  UserConfiguration,
  UserDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  getLocalizationApi,
  getSystemApi,
  getUserApi,
} from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { SERVER_INFO_STALE_TIME_MS } from "@/constants/Jellyfin";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  effectiveSettingsAtom,
  pluginSettingsAtom,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import {
  ORIGINAL_LANGUAGE,
  supportsOriginalAudioLanguage,
} from "@/utils/jellyfin/serverVersion";
import { buildUserConfigurationPayload } from "@/utils/jellyfin/userConfiguration";

/**
 * The settings that are not really Streamyfin's own: they mirror fields of the
 * Jellyfin user profile.
 *
 * Streamyfin keeps a local copy because it resolves tracks client-side — for
 * offline downloads, on the item page before any stream is negotiated, and
 * across three playback engines — none of which can wait on the server's
 * PlaybackInfo answer. jellyfin-web needs no local copy because it does no
 * selection of its own; it just renders whatever DefaultAudioStreamIndex /
 * DefaultSubtitleStreamIndex the server computed.
 *
 * The local copy is therefore a cache, not a second setting, and everything
 * that writes one of these keys must write through {@link useMediaPreferences}
 * so the two stay in step.
 */
export const SERVER_BACKED_KEYS = [
  "subtitleMode",
  "playDefaultAudioTrack",
  "rememberAudioSelections",
  "rememberSubtitleSelections",
  "defaultAudioLanguage",
  "defaultSubtitleLanguage",
] as const;

export type ServerBackedSetting = (typeof SERVER_BACKED_KEYS)[number];

// Stable reference so a pending cultures query does not churn effect deps.
const EMPTY_CULTURES: CultureDto[] = [];

const PROFILE_KEY = ["authUser"];

/**
 * The writes the server has not answered yet, oldest first, by session and
 * user. Each one also holds the changes of those before it, as what it sends
 * does.
 *
 * By access token rather than by server: a restored server has the ids of its
 * original, and one server can be reached at two addresses.
 *
 * Kept outside the hook because they outlive the screen that made them, and
 * outside the cached profile because that one is what the server confirmed: a
 * read served before a write would put the old value back over it.
 */
const pendingWrites = new Map<string, Partial<UserConfiguration>[]>();

const pendingWritesOf = (token: string, userId: string | undefined) => {
  if (!userId) return [];
  const key = `${token}:${userId}`;
  const writes = pendingWrites.get(key) ?? [];
  pendingWrites.set(key, writes);
  return writes;
};

export interface MediaPreferences {
  settings: Settings | null;
  /**
   * Writes locally *and* mirrors the change to the Jellyfin user profile.
   * Resolves false when it was refused, here or by the server: the profile's
   * values come back.
   */
  updateMediaSettings: (update: Partial<Settings>) => Promise<boolean>;
  user: UserDto | undefined;
  cultures: CultureDto[];
  /** The languages are still to come: false once they came, or failed to. */
  areCulturesPending: boolean;
  /** The server is new enough to resolve the original-language audio track. */
  supportsOriginalAudioLanguage: boolean;
  /** The Jellyfin server's version, null until it answered. */
  serverVersion: string | null;
  /** Every query the audio-language controls depend on has answered. */
  isReady: boolean;
}

/**
 * Two-way binding between the local settings atom and the Jellyfin user
 * profile: seeds the local copy from the server on mount, and mirrors local
 * edits back.
 *
 * Shared by the mobile settings pages (one per page, in SettingsPage) and the TV settings
 * screen, which has no provider of its own — without a single owner the two
 * platforms drift, which is exactly how an Apple TV ends up resolving tracks
 * from a preference the phone had already set on the server.
 */
export function useMediaPreferences(): MediaPreferences {
  const { settings, updateSettings, pluginSettings } = useSettings();
  const api = useAtomValue(apiAtom);
  const store = useStore();
  const queryClient = useNetworkAwareQueryClient();
  // What the user changed since this mount: a read of the profile, which may
  // have left before the change, never puts these back.
  const changedHere = useRef(new Set<keyof Settings>());

  const readProfile = useCallback(async () => {
    if (!api) return;
    const res = await getUserApi(api).getCurrentUser();
    return res.data;
  }, [api]);
  const {
    data: user,
    isFetchedAfterMount,
    isSuccess: isProfileRead,
  } = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: readProfile,
    enabled: !!api,
    staleTime: 0,
  });

  // Kept aligned with the other consumers of this key (useJellyfinServerId,
  // the Streamystats components): same shape, same nullable contract.
  const { data: serverInfo, isSuccess: isServerInfoAvailable } = useQuery({
    queryKey: ["jellyfin", "serverInfo"],
    queryFn: async (): Promise<PublicSystemInfo | null> => {
      if (!api) return null;
      return (await getSystemApi(api).getPublicSystemInfo()).data;
    },
    enabled: !!api,
    staleTime: SERVER_INFO_STALE_TIME_MS,
  });
  const supportsOriginalLanguage =
    isServerInfoAvailable && supportsOriginalAudioLanguage(serverInfo?.Version);

  const {
    data: cultures = EMPTY_CULTURES,
    isSuccess: areCulturesAvailable,
    isPending: areCulturesPending,
  } = useQuery({
    queryKey: ["cultures"],
    queryFn: async () => {
      if (!api) return EMPTY_CULTURES;
      const res = await getLocalizationApi(api).getCultures();
      return res.data;
    },
    enabled: !!api,
    staleTime: 43200000, // 12 hours
  });

  // Keyed on the queries having answered, not on the payload being non-empty:
  // a server legitimately returning no culture would otherwise pin the audio
  // settings in their loading state forever.
  const isReady = !!user && isServerInfoAvailable && areCulturesAvailable;

  /**
   * Apply a partial configuration on top of the server's own copy, so
   * preferences this client did not touch are never overwritten.
   *
   * Jellyfin replaces the whole configuration on write, so each one also
   * carries the changes still waiting for an answer: without them, two quick
   * edits would both start from the same profile and the second would revert
   * the first.
   *
   * Resolves true when the server accepted the write.
   */
  const updateUserConfiguration = useCallback(
    async (
      configuration: Partial<UserConfiguration>,
      { invalidateItems = false }: { invalidateItems?: boolean } = {},
    ): Promise<boolean> => {
      if (!api) return false;
      // Waits for the first read when it has not landed: a write sent without
      // the rest of the profile would reset it.
      const profile = await queryClient
        .ensureQueryData({ queryKey: PROFILE_KEY, queryFn: readProfile })
        .catch(() => undefined);
      if (!profile) return false;
      const writes = pendingWritesOf(api.accessToken, profile.Id);
      const write = { ...writes.at(-1), ...configuration };
      writes.push(write);
      const merged = {
        ...profile.Configuration,
        ...write,
      } as UserConfiguration;
      try {
        await getUserApi(api).updateUserConfiguration({
          userConfiguration: merged,
        });
      } catch {
        // Offline or a server that rejects the write: the local copy still
        // applies, and the next mount re-seeds from whatever the server has.
        if (writes.includes(write)) writes.splice(writes.indexOf(write), 1);
        return false;
      }

      // Gone already when a later write, which carried this one, was answered
      // first. The cache may also hold another account by now, and this screen
      // be closed: the session is read from the store.
      const answered = writes.splice(0, writes.indexOf(write) + 1);
      const cached = queryClient.getQueryData<UserDto>(PROFILE_KEY);
      if (
        answered.length > 0 &&
        cached &&
        cached.Id === profile.Id &&
        store.get(apiAtom)?.accessToken === api.accessToken
      ) {
        // A read under way may bring the profile from before this write.
        void queryClient.cancelQueries({ queryKey: PROFILE_KEY });
        // Set here, as nothing reads the profile again with no screen open.
        queryClient.setQueryData<UserDto>(PROFILE_KEY, {
          ...cached,
          // Only what was sent as a change: the rest may have been read since.
          Configuration: {
            ...cached.Configuration,
            ...write,
          } as UserConfiguration,
        });
      }
      queryClient.invalidateQueries({ queryKey: PROFILE_KEY });
      if (invalidateItems) {
        // Audio/subtitle preferences feed the server-computed
        // DefaultAudio/SubtitleStreamIndex carried by each item's MediaSources.
        queryClient.invalidateQueries({ queryKey: ["item"] });
      }
      return true;
    },
    [api, queryClient, readProfile, store],
  );

  const updateMediaSettings = useCallback(
    async (update: Partial<Settings>): Promise<boolean> => {
      // Read at the write: the TV's page of choices keeps the writer its row
      // had when it opened, and a plugin refresh may have landed since.
      const current = store.get(effectiveSettingsAtom);
      const locks = store.get(pluginSettingsAtom);

      // Admin-locked audio keys must reach neither local storage nor the server.
      if (
        ("defaultAudioLanguage" in update &&
          (locks?.defaultAudioLanguage?.locked ||
            locks?.playDefaultAudioTrack?.locked)) ||
        ("playDefaultAudioTrack" in update &&
          locks?.playDefaultAudioTrack?.locked)
      ) {
        return false;
      }

      // The audio-language write depends on the cultures list and on the server
      // version gate, so it waits for them. Every other setting, including the
      // client-only subtitle appearance ones, stays writable meanwhile.
      if ("defaultAudioLanguage" in update && !isReady) return false;

      let nextUpdate = update;
      if ("defaultAudioLanguage" in update) {
        const picksOriginal =
          update.defaultAudioLanguage?.ThreeLetterISOLanguageName ===
          ORIGINAL_LANGUAGE;
        const clearsPreference = update.defaultAudioLanguage === null;
        const leavesOriginal =
          !picksOriginal &&
          supportsOriginalLanguage &&
          current.defaultAudioLanguage?.ThreeLetterISOLanguageName ===
            ORIGINAL_LANGUAGE;

        // Jellyfin short-circuits to the default-flagged stream when
        // PlayDefaultAudioTrack is set, which defeats the original-language pick
        // (MediaStreamSelector.GetDefaultAudioStreamIndex).
        if (picksOriginal) {
          nextUpdate = { ...update, playDefaultAudioTrack: false };
        } else if (leavesOriginal && clearsPreference) {
          // Restore the Jellyfin default only when the preference is cleared for
          // good. Switching straight to a real language keeps the flag off, since
          // turning it back on would send the server back to the default-flagged
          // stream and ignore the language that was just picked.
          // A reset says itself what the flag goes back to.
          nextUpdate = { playDefaultAudioTrack: true, ...update };
        }
      }

      for (const key of Object.keys(nextUpdate)) {
        changedHere.current.add(key as keyof Settings);
      }
      updateSettings(nextUpdate);

      const configuration = buildUserConfigurationPayload(nextUpdate);
      if (Object.keys(configuration).length === 0) return true;
      return updateUserConfiguration(configuration, { invalidateItems: true });
    },
    [
      isReady,
      store,
      supportsOriginalLanguage,
      updateSettings,
      updateUserConfiguration,
    ],
  );

  // Seed the local copy from the server profile — once per user from the cached
  // profile, once more when the read this mount asked for lands, and not once
  // per refetch. The cached one may predate a change made on another device.
  //
  // `updateMediaSettings` invalidates ["authUser"], so every edit produces a
  // fresh `user` object moments later. Seeding on that would write the server's
  // value back over the change the user just made: the control flips and then
  // snaps back, which is indistinguishable from a dead control. Seeding is a
  // session-start concern, so it keys off the user's identity instead.
  //
  // The server-side correction below is deliberately NOT under that guard. The
  // two are separate concerns with separate lifetimes: seeding is once per
  // session, while the correction is a convergence step whose own condition is
  // self-extinguishing — once the server is fixed, `PlayDefaultAudioTrack` reads
  // false and it stops matching. Gating both on one key means widening that key
  // by hand for every input the correction reads, and missing one silently
  // disables the correction: keyed on the admin lock alone, a `serverInfo`
  // refetch that flips `supportsOriginalLanguage` on — which any of the five
  // other consumers of that query key can trigger — would re-run this effect,
  // hit the unchanged key, and return before the correction was even evaluated.
  const playDefaultAudioTrackLocked =
    pluginSettings?.playDefaultAudioTrack?.locked;
  const isProfileFresh = isFetchedAfterMount && isProfileRead;
  const seededFrom = useRef<{ userId: string; fresh: boolean } | null>(null);
  const correctedForUserId = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !isReady || !user?.Id) return;

    const config: Partial<UserConfiguration> = {
      ...user.Configuration,
      ...pendingWritesOf(api.accessToken, user.Id).at(-1),
    };
    const userAudioPreference = config.AudioLanguagePreference;
    const findCulture = (code: string | null | undefined) =>
      code
        ? cultures.find((c) => c.ThreeLetterISOLanguageName === code)
        : undefined;

    // A server carrying both the original-language preference and
    // PlayDefaultAudioTrack keeps falling back to the default-flagged stream.
    // Correct it server-side, but never at the cost of the other preferences:
    // the write below only carries that single field.
    const correctsPlayDefaultAudioTrack =
      supportsOriginalLanguage &&
      userAudioPreference === ORIGINAL_LANGUAGE &&
      config.PlayDefaultAudioTrack === true &&
      !playDefaultAudioTrackLocked;

    const seeded = seededFrom.current;
    if (seeded?.userId !== user.Id || (isProfileFresh && !seeded.fresh)) {
      if (seeded && seeded.userId !== user.Id) changedHere.current.clear();
      seededFrom.current = { userId: user.Id, fresh: isProfileFresh };

      // Only keys the server actually sent. Spreading an absent field in as
      // `undefined` would blank a perfectly good local value — and a toggle
      // whose value is `undefined` renders off and refuses to stay on.
      const seed: Partial<Settings> = {};
      if (config.SubtitleLanguagePreference !== undefined) {
        seed.defaultSubtitleLanguage = findCulture(
          config.SubtitleLanguagePreference,
        );
      }
      if (userAudioPreference !== undefined) {
        // The original-language sentinel is not an ISO code and so is absent
        // from the cultures list — it has to be carried through as-is.
        seed.defaultAudioLanguage =
          userAudioPreference === ORIGINAL_LANGUAGE && supportsOriginalLanguage
            ? ({ ThreeLetterISOLanguageName: ORIGINAL_LANGUAGE } as CultureDto)
            : findCulture(userAudioPreference);
      }
      if (config.SubtitleMode !== undefined) {
        seed.subtitleMode = config.SubtitleMode;
      }
      if (config.PlayDefaultAudioTrack !== undefined) {
        // Seeded from the correction decision, not the raw server field: track
        // resolution reads this local copy and cannot wait for the round trip,
        // so seeding the uncorrected `true` would pick the default-flagged
        // stream for as long as the PATCH is in flight.
        seed.playDefaultAudioTrack = correctsPlayDefaultAudioTrack
          ? false
          : config.PlayDefaultAudioTrack;
      }
      if (config.RememberAudioSelections !== undefined) {
        seed.rememberAudioSelections = config.RememberAudioSelections;
      }
      if (config.RememberSubtitleSelections !== undefined) {
        seed.rememberSubtitleSelections = config.RememberSubtitleSelections;
      }

      for (const key of changedHere.current) delete seed[key];

      if (Object.keys(seed).length > 0) updateSettings(seed);
    }

    // Runs on any pass, not just the seeding one — an admin unlock or a server
    // version that only now reports support both surface here. The ref is a
    // de-duplicator, not a lifetime guard: the write is fire-and-forget, so
    // without it a re-run before the refetch lands would PATCH twice. Cleared
    // on failure so a rejected write is retried rather than lost.
    if (
      correctsPlayDefaultAudioTrack &&
      correctedForUserId.current !== user.Id
    ) {
      correctedForUserId.current = user.Id;
      // Keep the local copy in step immediately, for the same reason the seed
      // above does — the round trip is not something track resolution can wait on.
      updateSettings({ playDefaultAudioTrack: false });
      void updateUserConfiguration(
        { PlayDefaultAudioTrack: false },
        { invalidateItems: true },
      ).then((ok) => {
        if (!ok) correctedForUserId.current = null;
      });
    }
    // updateSettings is intentionally omitted: it is recreated on every settings
    // write, and depending on it would re-run this effect on our own writes.
  }, [
    api,
    user,
    isProfileFresh,
    isReady,
    cultures,
    supportsOriginalLanguage,
    playDefaultAudioTrackLocked,
    updateUserConfiguration,
  ]);

  return {
    settings,
    updateMediaSettings,
    user,
    cultures,
    areCulturesPending,
    supportsOriginalAudioLanguage: supportsOriginalLanguage,
    serverVersion: serverInfo?.Version ?? null,
    isReady,
  };
}
