# expo-splash-screen's Pre-Draw Gate Freezes the Launcher on Android 14+ TV

**Date**: 2026-12-12
**Category**: tv
**Key files**: `plugins/withAndroidTVLaunchBackground.ts`,
`components/tv/TVLaunchCover.tsx`,
`constants/TVLaunch.ts`,
`utils/atoms/launch.ts`,
`providers/JellyfinProvider.tsx`

## Detail

`expo-splash-screen` registers an `OnPreDrawListener` on `android.R.id.content` inside
`SplashScreenManager.registerOnActivity(this)` and returns `false` until JS calls
`SplashScreen.hideAsync()`. It never draws a splash window of its own; it relies on the
OS starting window staying visible while `MainActivity`'s first draw is held back.

On the tested Android 14 TV device, the OS creates no starting window. This matches
[Android 14's TV starting-window policy](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/libs/WindowManager/Shell/src/com/android/wm/shell/startingsurface/tv/TvStartingWindowTypeAlgorithm.java).
`MainActivity`'s window is ready ~0.8s after launch, yet the pre-draw gate blocks
every draw for another ~3.5s while Hermes and the JS bundle initialize. WindowManager
does not run the open transition until the first draw completes, so the Google TV
launcher sits frozen for ~4.0-4.3 seconds before hard-cutting straight into the app.

On `EXPO_TV=1` builds, `plugins/withAndroidTVLaunchBackground.ts` strips
`SplashScreenManager.registerOnActivity(this)` from `MainActivity.kt` and applies
`Theme.App.TVLaunch` (`android:windowBackground="@drawable/tv_launch_background"`, a
`#010101` background with the trimmed `120dp` logo centered). `DecorView` then paints
immediately while Hermes boots. `TVLaunchCover` paints the exact same background and
logo from the first React frame until `useProtectedRoute` lands on the right screen (or
`RouteErrorBoundary` mounts), so signed-out launches still never flash the tab bar.
Pass the same bundled logo to `Image.defaultSource` so Android keeps drawing it while
the image pipeline decodes `source`. Without the placeholder, the first React frames
show the opaque background alone between the native and React versions of the logo.
Keep the cover through the tabs index redirect. `TabsIndexGate` mounts the tab bar
after Home becomes the active route. Fade the cover out as the route becomes visible
to avoid a hard cut to the dark background while Android draws the first app frames.

## Symptom pattern

Launching the release TV build from the Google TV home screen leaves the launcher frozen
for 3-5 seconds with no splash screen or transition, then cuts straight into Home or
Login (`ActivityTaskManager: Displayed ... +4s`).
