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
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import {
  PROFILE_READ_WAIT_MS,
  SERVER_INFO_STALE_TIME_MS,
} from "@/constants/Jellyfin";
import { CULTURES_STALE_MS } from "@/constants/Query";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  effectiveSettingsAtom,
  pluginSettingsAtom,
  type Settings,
  settingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import { isEnvironmentError } from "@/utils/errors";
import { serverAnswer } from "@/utils/jellyfin/queryResult";
import {
  ORIGINAL_LANGUAGE,
  supportsOriginalAudioLanguage,
} from "@/utils/jellyfin/serverVersion";
import {
  buildUserConfigurationPayload,
  settingsOfUserConfiguration,
} from "@/utils/jellyfin/userConfiguration";
import { sameValue } from "@/utils/settings/rowModel";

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
 * What became of a write. `unanswered` is a server out of reach, or a gateway
 * that answered in its place: the change holds on this device, where it still
 * picks the tracks of a download, until the profile is read again.
 */
type WriteOutcome = "saved" | "refused" | "unanswered";

const outcomeOf = (error: unknown): WriteOutcome =>
  isEnvironmentError(error) ? "unanswered" : "refused";

interface PendingWrite {
  readonly changes: Partial<UserConfiguration>;
  outcome?: Promise<WriteOutcome>;
  /** While it waits for a read of the profile: when it stops waiting. */
  readDeadline?: number;
}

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
const pendingWrites = new Map<string, PendingWrite[]>();

const pendingWritesOf = (
  token: string,
  userId: string | undefined,
): PendingWrite[] => {
  if (!userId) return [];
  const key = `${token}:${userId}`;
  const writes = pendingWrites.get(key) ?? [];
  pendingWrites.set(key, writes);
  return writes;
};

/** What the server will hold once it has answered all of them. */
const pendingChangesOf = (token: string, userId: string | undefined) =>
  pendingWritesOf(token, userId).at(-1)?.changes;

/** One message for several changes refused together, not one each. */
const NOT_SAVED_TOAST_ID = "jellyfin-profile-not-saved";

export interface MediaPreferences {
  settings: Settings | null;
  /**
   * Writes locally *and* mirrors the change to the Jellyfin user profile.
   * Resolves false when the profile did not take it. A change the server
   * refused goes back to the server's value, and a message says so.
   *
   * A reset has a message of its own, and goes back without an answer too:
   * the next one would find nothing left to send.
   */
  updateMediaSettings: (
    update: Partial<Settings>,
    options?: { isReset?: boolean },
  ) => Promise<boolean>;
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
  // What those settings were before the changes the server has not taken yet:
  // the way back when its profile was never read.
  const beforeChanges = useRef<Partial<Settings>>({});
  const { t } = useTranslation();

  const readProfile = useCallback(async () => {
    if (!api) return;
    const res = await getUserApi(api).getCurrentUser();
    return serverAnswer(res).data;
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
    staleTime: CULTURES_STALE_MS,
  });

  // Keyed on the queries having answered, not on the payload being non-empty:
  // a server legitimately returning no culture would otherwise pin the audio
  // settings in their loading state forever.
  const isReady = !!user && isServerInfoAvailable && areCulturesAvailable;

  /** The cached profile, unless another account or session signed in since. */
  const cachedProfileOf = useCallback(
    (userId: string | undefined) => {
      const cached = queryClient.getQueryData<UserDto>(PROFILE_KEY);
      return cached?.Id === userId &&
        store.get(apiAtom)?.accessToken === api?.accessToken
        ? cached
        : undefined;
    },
    [api, queryClient, store],
  );

  /**
   * Waits for the reads of the profile under way: the cached one may miss what
   * another device changed. One that fails leaves the profile already known,
   * and none is waited for past the deadline.
   */
  const profileReads = useCallback(
    async (deadline: number) => {
      let late = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reads = async () => {
        // More than one: an accepted write cancels a read and asks for another.
        while (
          !late &&
          queryClient.getQueryState(PROFILE_KEY)?.fetchStatus === "fetching"
        ) {
          await queryClient
            .fetchQuery({ queryKey: PROFILE_KEY, queryFn: readProfile })
            .catch(() => undefined);
        }
      };
      await Promise.race([
        reads(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, deadline - Date.now());
        }),
      ]);
      late = true;
      clearTimeout(timer);
    },
    [queryClient, readProfile],
  );

  /**
   * Apply a partial configuration on top of the server's own copy, so
   * preferences this client did not touch are never overwritten.
   *
   * Jellyfin replaces the whole configuration on write, so each one also
   * carries the changes still waiting for an answer: without them, two quick
   * edits would both start from the same profile and the second would revert
   * the first.
   */
  const updateUserConfiguration = useCallback(
    async (
      configuration: Partial<UserConfiguration>,
      { invalidateItems = false }: { invalidateItems?: boolean } = {},
    ): Promise<WriteOutcome> => {
      if (!api) return "unanswered";
      // Waits for the first read when it has not landed: a write sent without
      // the rest of the profile would reset it.
      let profile: UserDto | undefined;
      try {
        profile = await queryClient.ensureQueryData({
          queryKey: PROFILE_KEY,
          queryFn: readProfile,
        });
      } catch (error) {
        return outcomeOf(error);
      }
      if (!profile) return "unanswered";
      const writes = pendingWritesOf(api.accessToken, profile.Id);
      // The changes it takes along do not wait longer for it.
      const readDeadline =
        writes.at(-1)?.readDeadline ?? Date.now() + PROFILE_READ_WAIT_MS;
      const write: PendingWrite = {
        changes: { ...writes.at(-1)?.changes, ...configuration },
        readDeadline,
      };
      writes.push(write);
      const send = async (deadline: number): Promise<WriteOutcome> => {
        await profileReads(deadline);
        write.readDeadline = undefined;
        // Changes that waited together leave in the last one's write: sent side
        // by side, the server could take the older one last.
        const last = writes.at(-1);
        if (last?.outcome && last !== write) {
          writes.splice(writes.indexOf(write), 1);
          return last.outcome;
        }
        const latest = cachedProfileOf(profile.Id) ?? profile;
        try {
          serverAnswer(
            await getUserApi(api).updateUserConfiguration({
              userConfiguration: {
                ...latest.Configuration,
                ...write.changes,
              } as UserConfiguration,
            }),
          );
          return "saved";
        } catch (error) {
          // A later write carried these changes: accepted, it saved them.
          const place = writes.indexOf(write);
          if (place < 0) return "saved";
          writes.splice(place, 1);
          const next = await writes[place]?.outcome;
          return next && next !== "unanswered" ? next : outcomeOf(error);
        }
      };
      write.outcome = send(readDeadline);
      const outcome = await write.outcome;
      if (outcome !== "saved") return outcome;

      // Gone already when a later write, which carried this one, was accepted
      // first. The cache may also hold another account by now, and this screen
      // be closed: the session is read from the store.
      const answered = writes.splice(0, writes.indexOf(write) + 1);
      const cached = cachedProfileOf(profile.Id);
      if (answered.length > 0 && cached) {
        // A read under way may bring the profile from before this write.
        void queryClient.cancelQueries({ queryKey: PROFILE_KEY });
        // Set here, as nothing reads the profile again with no screen open.
        queryClient.setQueryData<UserDto>(PROFILE_KEY, {
          ...cached,
          // Only what was sent as a change: the rest may have been read since.
          Configuration: {
            ...cached.Configuration,
            ...write.changes,
          } as UserConfiguration,
        });
      }
      queryClient.invalidateQueries({ queryKey: PROFILE_KEY });
      if (invalidateItems) {
        // Audio/subtitle preferences feed the server-computed
        // DefaultAudio/SubtitleStreamIndex carried by each item's MediaSources.
        queryClient.invalidateQueries({ queryKey: ["item"] });
      }
      return "saved";
    },
    [api, cachedProfileOf, profileReads, queryClient, readProfile],
  );

  const playDefaultAudioTrackLocked =
    pluginSettings?.playDefaultAudioTrack?.locked;

  /** What the settings show of a profile, and whether that corrects it. */
  const settingsOf = useCallback(
    (config: Partial<UserConfiguration>, languages: readonly CultureDto[]) => {
      const shown = settingsOfUserConfiguration(
        config,
        languages,
        supportsOriginalLanguage,
      );
      // A server carrying both the original-language preference and
      // PlayDefaultAudioTrack keeps falling back to the default-flagged stream.
      const corrected =
        supportsOriginalLanguage &&
        config.AudioLanguagePreference === ORIGINAL_LANGUAGE &&
        config.PlayDefaultAudioTrack === true &&
        !playDefaultAudioTrackLocked;
      // Shown corrected, not as the server has it: track resolution reads this
      // local copy and cannot wait for the round trip, so the uncorrected
      // `true` would pick the default-flagged stream for as long as the PATCH
      // is in flight.
      if (corrected) shown.playDefaultAudioTrack = false;
      return { shown, corrected };
    },
    [supportsOriginalLanguage, playDefaultAudioTrackLocked],
  );

  /**
   * What a refused change goes back to: what the profile holds, or what the
   * device held when the profile does not say.
   */
  const settingsBefore = useCallback((): Partial<Settings> => {
    const profile = queryClient.getQueryData<UserDto>(PROFILE_KEY);
    const config: Partial<UserConfiguration> = {
      ...profile?.Configuration,
      ...(api && pendingChangesOf(api.accessToken, profile?.Id)),
    };
    const { shown } = settingsOf(
      config,
      // From the cache: they may have come since this screen last rendered.
      queryClient.getQueryData<CultureDto[]>(["cultures"]) ?? EMPTY_CULTURES,
    );
    // A language the server names and the list of languages does not have.
    if (config.AudioLanguagePreference && !shown.defaultAudioLanguage) {
      delete shown.defaultAudioLanguage;
    }
    if (config.SubtitleLanguagePreference && !shown.defaultSubtitleLanguage) {
      delete shown.defaultSubtitleLanguage;
    }
    return { ...beforeChanges.current, ...shown };
  }, [api, queryClient, settingsOf]);

  /** Takes a change off the screen, but not what was picked since. */
  const putBack = useCallback(
    (change: Partial<Settings>, before: Partial<Settings>) => {
      const now = store.get(settingsAtom);
      const keys = SERVER_BACKED_KEYS.filter(
        (key) =>
          key in change && key in before && sameValue(now?.[key], change[key]),
      );
      updateSettings(Object.fromEntries(keys.map((key) => [key, before[key]])));
      return keys;
    },
    [store, updateSettings],
  );

  const updateMediaSettings = useCallback(
    async (
      update: Partial<Settings>,
      { isReset = false }: { isReset?: boolean } = {},
    ): Promise<boolean> => {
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

      const changed = Object.keys(nextUpdate) as (keyof Settings)[];
      for (const key of changed) changedHere.current.add(key);
      const stored = store.get(settingsAtom);
      const before = Object.fromEntries(
        changed.map((key) => [key, stored?.[key]]),
      );
      beforeChanges.current = { ...before, ...beforeChanges.current };
      updateSettings(nextUpdate);

      const configuration = buildUserConfigurationPayload(nextUpdate);
      if (Object.keys(configuration).length === 0) return true;
      const outcome = await updateUserConfiguration(configuration, {
        invalidateItems: true,
      });
      if (outcome === "saved") {
        for (const key of changed) delete beforeChanges.current[key];
        return true;
      }
      // Another session signed in since read its own values from its server.
      if (store.get(apiAtom)?.accessToken !== api?.accessToken) return false;
      if (outcome === "refused") {
        for (const key of putBack(nextUpdate, settingsBefore())) {
          // A read of the profile still to come decides again.
          changedHere.current.delete(key);
          delete beforeChanges.current[key];
        }
        if (!isReset) {
          toast.error(t("home.settings.profile_not_saved"), {
            id: NOT_SAVED_TOAST_ID,
          });
        }
      } else if (isReset) {
        // Not the profile's: the device may hold a choice made offline.
        putBack(nextUpdate, before);
      }
      return false;
    },
    [
      api,
      isReady,
      putBack,
      settingsBefore,
      store,
      t,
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
  const isProfileFresh = isFetchedAfterMount && isProfileRead;
  const seededFrom = useRef<{ userId: string; fresh: boolean } | null>(null);
  const correctedForUserId = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !isReady || !user?.Id) return;

    const config: Partial<UserConfiguration> = {
      ...user.Configuration,
      ...pendingChangesOf(api.accessToken, user.Id),
    };

    const { shown: seed, corrected } = settingsOf(config, cultures);

    const seeded = seededFrom.current;
    if (seeded?.userId !== user.Id || (isProfileFresh && !seeded.fresh)) {
      if (seeded && seeded.userId !== user.Id) {
        changedHere.current.clear();
        beforeChanges.current = {};
      }
      seededFrom.current = { userId: user.Id, fresh: isProfileFresh };

      for (const key of changedHere.current) delete seed[key];

      if (Object.keys(seed).length > 0) updateSettings(seed);
    }

    // Runs on any pass, not just the seeding one — an admin unlock or a server
    // version that only now reports support both surface here. The ref is a
    // de-duplicator, not a lifetime guard: the write is fire-and-forget, so
    // without it a re-run before the refetch lands would PATCH twice. Cleared
    // on failure so a rejected write is retried rather than lost.
    // The write only carries that single field, never at the cost of the others.
    if (corrected && correctedForUserId.current !== user.Id) {
      correctedForUserId.current = user.Id;
      // Keep the local copy in step immediately, for the same reason the seed
      // above does — the round trip is not something track resolution can wait on.
      updateSettings({ playDefaultAudioTrack: false });
      void updateUserConfiguration(
        { PlayDefaultAudioTrack: false },
        { invalidateItems: true },
      ).then((outcome) => {
        if (outcome !== "saved") correctedForUserId.current = null;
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
    settingsOf,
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
