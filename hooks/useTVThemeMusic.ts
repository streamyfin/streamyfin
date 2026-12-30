import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import {
  type AudioPlayer,
  createAudioPlayer,
  setAudioModeAsync,
  setIsAudioActiveAsync,
} from "expo-audio";
import { useAtom } from "jotai";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import {
  TV_THEME_AFTER_VIDEO_MS,
  TV_THEME_CACHE_MS,
  TV_THEME_FADE_IN_MS,
  TV_THEME_FADE_OUT_MS,
  TV_THEME_FADE_STEP_MS,
  TV_THEME_MAX_BITRATE,
  TV_THEME_VOLUME,
} from "@/constants/TVThemeMusic";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import {
  isVideoSessionOpen,
  msSinceVideoSession,
  useIsVideoSessionOpen,
} from "@/utils/videoSession";

/**
 * Smoothly transitions audio volume from `from` to `to` over `duration` ms.
 * Returns a cleanup function that cancels the fade. A video that opens ends it
 * too: the rest of it would play over the sound of the video.
 */
function fadeVolume(
  player: AudioPlayer,
  from: number,
  to: number,
  duration: number,
): { promise: Promise<void>; cancel: () => void } {
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };

  const steps = Math.max(1, Math.floor(duration / TV_THEME_FADE_STEP_MS));
  const delta = (to - from) / steps;

  const promise = new Promise<void>((resolve) => {
    let current = from;
    let step = 0;

    const tick = () => {
      const stopped = cancelled || isVideoSessionOpen();
      if (stopped || step >= steps) {
        if (!stopped) {
          player.volume = to;
        }
        resolve();
        return;
      }
      step++;
      current += delta;
      player.volume = Math.max(0, Math.min(1, current));
      if (!cancelled) {
        setTimeout(tick, TV_THEME_FADE_STEP_MS);
      } else {
        resolve();
      }
    };

    tick();
  });

  return { promise, cancel };
}

// --- Module-level singleton state ---
let sharedPlayer: AudioPlayer | null = null;
let currentSongId: string | null = null;
/**
 * The pages that want a theme, the one on top at the end. In the order they were
 * opened, not the order the server answered in.
 */
const pages: { order: number; startPlayback: () => void }[] = [];
let nextPageOrder = 0;
let activeFade: { cancel: () => void } | null = null;
let cleanupPromise: Promise<void> | null = null;

/**
 * Fade out and release the shared player; no fade under a video. Only `release`
 * frees the native player and stops expo-audio from resuming it by itself, when
 * an audio interruption ends or the app comes back to the foreground. It also
 * stops the sound: `pause` and `remove` would have expo deactivate the shared
 * audio session 100 ms later, under a video it knows nothing of. The session is
 * left active for the same reason: the theme mixes with the audio of other apps,
 * so none of them waits for it to be given back.
 */
async function teardownSharedPlayer(): Promise<void> {
  const player = sharedPlayer;
  if (!player) return;

  activeFade?.cancel();
  activeFade = null;

  try {
    try {
      if (player.isLoaded && !isVideoSessionOpen()) {
        const currentVolume = player.volume ?? TV_THEME_VOLUME;
        const fade = fadeVolume(player, currentVolume, 0, TV_THEME_FADE_OUT_MS);
        activeFade = fade;
        await fade.promise;
        if (activeFade === fade) activeFade = null;
      }
    } finally {
      // Forgotten first, whatever happens: any use of a released player throws.
      sharedPlayer = null;
      currentSongId = null;
      player.release();
    }
  } catch {
    // ignore
  }
}

/** Begin cleanup idempotently; returns the shared promise. */
function beginCleanup(): Promise<void> {
  if (!cleanupPromise) {
    cleanupPromise = teardownSharedPlayer().finally(() => {
      cleanupPromise = null;
    });
  }
  return cleanupPromise;
}

export function useTVThemeMusic(itemId: string | undefined) {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { settings } = useSettings();
  // The page stays mounted under the player: a video never unmounts it.
  const videoOpen = useIsVideoSessionOpen();
  const [order] = useState(() => nextPageOrder++);

  const enabled =
    Platform.isTV &&
    !videoOpen &&
    !!api &&
    !!user?.Id &&
    !!itemId &&
    settings.tvThemeMusicEnabled;

  // Fetch theme songs
  const { data: themeSongs } = useQuery({
    queryKey: ["themeSongs", itemId],
    queryFn: async () => {
      const result = await getLibraryApi(api!).getThemeSongs({
        itemId: itemId!,
        userId: user!.Id!,
        inheritFromParent: true,
      });
      return result.data;
    },
    enabled,
    staleTime: TV_THEME_CACHE_MS,
  });

  // Load and play audio when theme songs are available and enabled
  useEffect(() => {
    if (!enabled || !themeSongs?.Items?.length || !api) {
      return;
    }

    const themeItem = themeSongs.Items[0];
    const songId = themeItem.Id!;

    // Only the page on top may start its theme, and it can change during a wait.
    const isOnTop = () => pages.at(-1) === page;

    const startPlayback = async () => {
      const wait = TV_THEME_AFTER_VIDEO_MS - msSinceVideoSession();
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (!isOnTop()) return;
      }

      // Checked again after each wait: another page may have waited too, and
      // started its own theme first.
      while (sharedPlayer || cleanupPromise) {
        // The same song keeps going, unless it is on its way out: its last page
        // has left, and nothing would stop the fade.
        if (currentSongId === songId && !cleanupPromise) return;

        activeFade?.cancel();
        activeFade = null;
        await beginCleanup();
        if (!isOnTop()) return;
      }

      const player = createAudioPlayer(null);
      sharedPlayer = player;
      currentSongId = songId;
      // The start belongs to every page that shares the song, not to the one
      // that began it: that page can leave while another counts on it.
      const isWanted = () => sharedPlayer === player && !isVideoSessionOpen();

      try {
        // The mode first: activated without it, the session would stop the
        // audio of other apps instead of mixing with it.
        await setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: false,
        });
        if (!isWanted()) return;
        // expo-audio takes the session as still active after a video gave it
        // back, and would not activate it again on play().
        await setIsAudioActiveAsync(true);
        if (!isWanted()) return;

        const params = new URLSearchParams({
          UserId: user!.Id!,
          DeviceId: api.deviceInfo.id ?? "",
          MaxStreamingBitrate: String(TV_THEME_MAX_BITRATE),
          Container: "mp3,aac,m4a|aac,m4b|aac,flac,wav",
          TranscodingContainer: "mp4",
          TranscodingProtocol: "http",
          AudioCodec: "aac",
          ApiKey: api.accessToken ?? "",
          EnableRedirection: "true",
          EnableRemoteMedia: "false",
        });
        const url = `${api.basePath}/Audio/${themeItem.Id}/universal?${params.toString()}`;
        player.replace({ uri: url });

        player.loop = true;
        player.volume = 0;
        player.play();

        const fade = fadeVolume(
          player,
          0,
          TV_THEME_VOLUME,
          TV_THEME_FADE_IN_MS,
        );
        activeFade = fade;
        await fade.promise;
        if (activeFade === fade) activeFade = null;
      } catch (e) {
        console.warn("Theme music playback error:", e);
        // A player left here would pass for a theme that plays.
        if (sharedPlayer !== player) return;
        await beginCleanup();
        // The page on top may have counted on this start: it gets one of its own.
        if (!isOnTop()) pages.at(-1)?.startPlayback();
      }
    };

    const page = { order, startPlayback };
    pages.push(page);
    pages.sort((a, b) => a.order - b.order);
    if (isOnTop()) startPlayback();

    return () => {
      pages.splice(pages.indexOf(page), 1);

      // Deferred so that React can process an unmount and a mount of the same
      // commit first. The page left on top gets its own theme back, which goes
      // on untouched when it is the one that plays.
      setTimeout(() => {
        const top = pages.at(-1);
        if (top) top.startPlayback();
        else beginCleanup();
      }, 0);
    };
  }, [enabled, themeSongs, api, order, user?.Id]);
}
