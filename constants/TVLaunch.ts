/**
 * Shared by the Android TV launch config plugin (`plugins/withAndroidTVLaunchBackground.ts`)
 * and the JS hand-off cover (`components/tv/TVLaunchCover.tsx`) so the native
 * windowBackground and the first React frame match pixel-for-pixel.
 *
 * Kept free of React Native / Expo imports because the config plugin imports
 * this file under Node during `expo prebuild`.
 */

/** Matches `expo-splash-screen` and React Navigation's `DarkTheme`. */
export const TV_LAUNCH_BACKGROUND_COLOR = "#010101";

/** Centered non-padded logo size (dp) readable from 10 feet on a TV screen. */
export const TV_LAUNCH_LOGO_SIZE_DP = 120;

/** Repo-relative path to the square, padding-free Streamyfin mark. */
export const TV_LAUNCH_LOGO_ASSET = "./assets/images/tv-launch-logo.png";
