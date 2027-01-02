# CLAUDE.md

Guidance for Claude Code (claude.ai/code) when working in this repository.

This file is an index, not a manual. When a topic below points at a document, read that
document before relying on assumptions: most of these rules exist because their absence
already broke something, and the reason is written down where the rule lives.

## Keeping this file true

This file is loaded into context on every session, so a stale line in it is not a missing
answer, it is a confident wrong one. When a change makes something here inaccurate, or
adds something worth knowing, update it in the same PR. The triggers:

- a tab group, route group or top-level directory added or removed
- a native module added or removed
- a provider added to the stack in `app/_layout.tsx`, or moved within it
- an SDK, runtime or major dependency bump that dates the stack section
- a new convention worth writing down: it goes to `docs/conventions/` with a row in the
  table below
- a fact that cost you an afternoon to find: it goes to `.claude/learned-facts/` with a
  line in the index

`CLAUDE.test.ts` pins the architecture lists, the convention and learned-facts indexes,
and the `review-pr` and agent-doc references in both directions, so drift fails the
suite instead of surviving for months. Everything else depends on you noticing.

## Conventions

Read the relevant one before writing code in that area.

| Document | Read it when |
| --- | --- |
| [docs/conventions/colors.md](docs/conventions/colors.md) | Writing or changing a color, in a style, a prop or a Tailwind class |
| [docs/conventions/constants.md](docs/conventions/constants.md) | Adding a threshold, interval, ratio, storage key, or any value used twice, or converting Jellyfin ticks |
| [docs/conventions/contributing-flow.md](docs/conventions/contributing-flow.md) | Opening, describing, or reviewing a PR |
| [docs/conventions/images.md](docs/conventions/images.md) | Building or rendering a Jellyfin item image |
| [docs/conventions/performance.md](docs/conventions/performance.md) | Claiming a change is faster, or writing a Reassure scenario |
| [docs/conventions/settings.md](docs/conventions/settings.md) | Adding, retiring or changing a setting, or reading the manifest the plugin reads |
| [docs/conventions/testing.md](docs/conventions/testing.md) | Before writing or reviewing tests, adding or changing mocks, or claiming a fix works |
| [docs/conventions/tv.md](docs/conventions/tv.md) | Touching anything that renders on Apple TV or Android TV |
| [docs/conventions/window-dimensions.md](docs/conventions/window-dimensions.md) | Reading window width or height in a component, screen, or hook |

Deep dives: [tv-modal-guide.md](docs/tv-modal-guide.md),
[tv-focus-guide.md](docs/tv-focus-guide.md), [tv-discovery.md](docs/tv-discovery.md),
[nested-modals.md](docs/nested-modals.md), [custom-headers.md](docs/custom-headers.md).

## Learned facts

One file per hard won fact in `.claude/learned-facts/`. Read the relevant one before
debugging in that area.

Navigation:
- `signed-out-launch-mounts-the-tabs` | a signed out launch opens on the tabs before the redirect to sign in; native tabs mounted there queue a PRELOAD per tab that no navigator handles, so `TabsIndexGate` renders nothing without a user
- `native-bottom-tabs-userouter-conflict` | useRouter() at provider level used to cause tab switches; since expo-router 57 it is the imperative router, and useAppRouter is safe at the root
- `introsheet-rendering-location` | IntroSheet in IntroSheetProvider affects native bottom tabs via nav state hooks
- `intro-modal-trigger-location` | Trigger in Home.tsx, not tabs _layout.tsx
- `expo-router-top-tabs-runtime-peers` | js-top-tabs requires react-native-tab-view (+ pager-view) at runtime; no import shows it, removing them crashes on launch
- `shared-route-from-outside-tabs-lands-in-first-group` | a shared route pushed from outside the tabs opens in the alphabetically first tab group; keep `(home)` first
- `foreign-link-lands-on-library-route` | the library route is /[libraryId], so an unknown one-word link opens it with that word as the id; the music notification's trackplayer://notification.click did, and app/+native-intent.ts drops it
- `ios-hidden-tab-inset-misses-the-tabs` | iOS counts the tab bar in a tab's bottom inset only once that tab is on screen, and a rotation sends the hidden ones their new size with the old inset; take it from the tab on screen, by window size
- `ipad-tab-capsule-is-as-wide-as-its-labels` | nothing but its labels widens the capsule iPadOS 26 draws the tabs in, and the system resets the tab bar's frame at each change of size; pad the labels, and watch the bar's layer to set the frame again, from iPadOS 27 only: on 26 a shortened bar hangs the app

UI and headers:
- `macos-header-buttons-fix` | macOS Catalyst: use RNGH LegacyPressable, not RN TouchableOpacity or the new RNGH Pressable
- `header-button-locations` | Defined in _layout.tsx, HeaderBackButton, OutputButton, RoundButton, etc.
- `stack-screen-header-configuration` | Sub-pages need explicit Stack.Screen with headerTransparent + back button
- `ios-list-top-is-above-zero` | under a transparent header the top of an iOS list is `-headerHeight`, and `scrollTo` stops at 0 without `scrollToOverflowEnabled`; FlashList then follows the old top item into new results unless `maintainVisibleContentPosition` is disabled. Use `ResultsFlashList` with a `resultKey`, not a `key` on the list
- `ios-late-scroll-view-misses-inset-and-blur` | react-native-screens insets a page's scroll view and sets its header blur once, as the screen opens; one that mounts with its data gets neither, so the page opens at two heights. Set `contentInsetAdjustmentBehavior` yourself; `ParallaxScrollView` does
- `switch-pointerevents-ignored` | Switch ignores its own pointerEvents (Android); wrap in a View pointerEvents="none"
- `nativewind-classname-arrives-as-style` | a className passed to one of our own components reaches it as `style`; forward that, reading `className` drops it silently
- `view-flattening-change-crashes-leaving-screen` | a View whose pointerEvents turns to none while its screen is being removed crashes Android ("already has a parent"); give it collapsable={false}
- `bottom-sheet-dismiss-before-present` | dismiss() on a BottomSheetModal that is not on screen leaves it unable to present, silently; follow `open` with useSheetOpenState
- `sheets-draw-under-the-android-nav-bar` | use `@/hooks/useActionSheet`, which also supplies the dark palette; `showModal` content goes in `SheetView` / `SheetScrollView`, a sheet's FlatList takes `useSheetContentPadding()`
- `swiftui-host-dead-while-keyboard-is-up` | an @expo/ui Host honors the keyboard safe area, so a small one draws but takes no taps while a keyboard is up; set ignoreSafeArea='keyboard'
- `accessibility-state-disabled-disables-the-view-on-android` | accessibilityState.disabled is not metadata on Android, it calls View.setEnabled(false) and removes the element from TV navigation for real; gate it to iOS when the element must stay focusable
- `accessibility-value-undefined-clears-label` | on Android an accessibilityValue that turns undefined wipes the whole content description, label included; keep it an object with a text
- `android-alert-lost-while-paused` | an Alert asked for while MainActivity is paused (another activity over it, the background) is dropped on Android with no error; wait for AppState "active"

State and data:
- `use-network-aware-query-client-limitations` | Object.create breaks private fields; only for invalidateQueries
- `mark-as-played-flow` | PlayedStatus -> useMarkAsPlayed -> playbackManager with optimistic updates
- `shared-value-js-write-lands-later` | a shared value set from JS is applied later on the UI thread, the next JS read still gets the old one; keep JS-only state in a ref
- `jellyfin-unknown-parent-answers-400` | GET /Items with a parentId the server no longer has is a 400 "Error processing request.", not a 404; a renamed library has a new id, and the cache restores the old one for a day. Not reported nor retried, one WARN line in the local log
- `unobserved-query-reports-its-first-failure` | a query whose key changed under it has no observer left, so React Query cancels its retries and its first failure goes to Sentry; one failing request and an instant event in the breadcrumbs is that
- `hermes-collator-takes-only-listed-locales` | Hermes takes a collator's language only from the platform's list (Android: exact or the device's language; iOS: cut short), which names Chinese only with its script; `collationLocales` asks for the tag with its script first. Sort shown text with `textCollator`, not `localeCompare`
- `polling-query-rewrites-persisted-cache` | a persisted query with `refetchInterval` re-serializes the whole persisted cache every tick, even when its data never changes (`withoutRedundantSaves` only skips the ticks of queries that are not persisted); enable it only while a consumer is focused, with `gcTime: 0`
- `animated-reaction-previous-survives-restart` | `previous` keeps its old value across a reaction restart, so a gate that only reports changes emits nothing when its other inputs change; resync JS state in an effect
- `worklet-throttle-signals-transitions` | hidden controls signal boundary crossings and send continuous ticks only inside windows that need live time

Playback and native player:
- `exoplayer-loadcontrol-time-not-bytes` | prioritize=true is the stuck-buffer fix; the 256MB heap needs a 96MiB byte target (min 5s/max 30s) + 3s back buffer: the forward buffer holds min(bitrate × 30s, 96MiB) but never less than bitrate × 5s, plus bitrate × 3s behind (75MB forward at 20Mbps, ~150MB in all at 150Mbps), where the old setup filled bitrate × 20s and OOM'd a ~100Mbps DV remux (loader → error_code_io_unspecified, or an unrelated thread kills the process); constants duplicated in ExoPlayerView.kt AND ExoPlayerEngine.kt, keep in lockstep
- `exo-chrome-rebuilds-player-per-load` | the chrome's ExoPlayerEngine releases and rebuilds the player on every accepted load; preparing a new source on the instance that just hit STATE_ENDED stalled the next-episode swap for minutes; ExoPlayerView.kt deliberately keeps one instance (onTracksReady is once-per-view)
- `mpv-tvos-player-exit-freeze` | mpv_terminate_destroy deadlocks main thread; use DispatchQueue.global()
- `mpv-avfoundation-composite-osd-ordering` | MUST follow vo=avfoundation, before hwdec options
- `mpv-gpu-shows-decoder-padding` | since mpv 0.42, `vo=gpu` with `hwdec=mediacodec` shows the decoder buffer's padding in green when mpv picks its "dumb mode"; Android TV sets `gpu-dumb-mode=no`, but not for 4K above 30 fps, where it drops frames
- `simulator-draws-image-subtitles-at-layer-size` | the Simulator and tvOS overlay subtitles at the display layer's size with no video margins, so PGS bitmaps are scaled as if the video filled it (oversized in portrait, gone after rotating); devices composite into the video frame. Judge PGS geometry on a device
- `thread-safe-state-for-stop-flags` | Stop flags need synchronous setter (stateQueue.sync not async)
- `swiftui-menu-never-says-it-is-open` | a Menu goes with the view that shows it, and no SwiftUI callback says it is open; ask UIKit: `isHeld` on iOS, `presentedViewController` on tvOS
- `engine-agnostic-native-chrome` | The native chrome holds a ChromeEngine (transport and queue faces, both platforms) and reaches rendering through a cast; the engine rides config.engine, an unknown one is refused at presentPlayer; resolvers split engine vs renderer; the phone chrome's controls follow ChromeCapabilities; a remote engine is driven by the remote player (presentRemotePlayer), which every Cast entry opens since the SDK's expanded controls went
- `amlogic-dts-decoder-silent` | Amlogic's platform DTS decoder emits silence on DTS-HD without erroring; on bitstream-capable output DTS decode is steered to FFmpeg via dtsExcludingMediaCodecSelector (twin files)
- `native-player-ignores-js-controls` | the iPhone/iPad default player is a presented native view controller; Controls.tsx and its hooks never mount there, so input (keyboard) needs a native counterpart
- `mpv-view-first-progress-tick-is-zero` | the MPV renderer emits its position cache once the duration is known; load() seeds it from startPosition, and JS player reports read resolveSessionPositionTicks, never progress.get()
- `mpv-file-loaded-is-not-playback-start` | FILE_LOADED is the demuxer opening; picture and clock start at the load's first PLAYBACK_RESTART, seconds later on a slow server, and time-pos before it is 0 or the seek target. Ending the loading at FILE_LOADED ran the clock over a black screen and let Auto count the open as a stall; both renderers wait for the restart
- `movie-mode-takes-the-volume-on-wired-headphones` | on iOS `.moviePlayback` leaves the sound about as loud whatever the volume on wired headphones; play in `.default`. mpv's `audiounit` sets the movie mode when it opens and does not find the app's session (before MPVKit 1.1.1-av1, each time), so on `MPV_EVENT_AUDIO_RECONFIG` the renderer reads `current-ao` and, if it names an output, `PlayerEngine.activateAudioSession` applies the session again (not after a shutdown, not with `backgroundPlayback` off)
- `native-player-presented-after-dismiss` | iOS keeps the player session until the cross-dissolve ends, so present() right after onDismiss is refused; a new player waits for the closing one, and a swap whose player closed is dropped unless its stream ended and another item was asked for
- `mpv-surface-loss-drops-video-track-and-seeks` | a detached surface fails mpv's VO, the video track is dropped and the refresh seek can restart at byte 0 of an unindexed MKV (20 s+ stall at 2h in); detachSurface attaches an offscreen ImageReader sink instead, on Android 10 and later only
- `external-display-needs-scene-accessory` | iOS 27 SDK builds get the external display's scene only for a scene accessory the player registers, else iOS mirrors; iOS 26 and earlier use the Info.plist role, and Expo's SceneGeometry, asked without a view, can land on that scene (precompiled, a patch never reaches the app): ask ApplicationScene. On iOS 27 leaving the app disconnects the scene too, locking does not; as in the Apple TV app, no picture in picture while the display shows the video, and a display lost while the app is not in front pauses
- `display-layer-interrupted-needs-flush` | iOS fails the player's AVSampleBufferDisplayLayer in the background, picture in picture included (Operation Interrupted, requiresFlushToResumeDecoding); it shows no frame until flushed. Resetting mpv's decoder cleared it only when the frame format changed, so the picture froze, sound on, until a seek
- `download-subtitle-labels-follow-the-planned-stream` | PlaybackInfo labels subtitles for the stream it plans, even with no transcode on offer; the download profile states mpv's real capabilities, and an original file played or downloaded with no transcode on offer is labelled as direct play would. Image subtitles stay in the stream or are burned in, as in Jellyfin Media Player and Swiftfin: a PGS file cut out of the source comes only after the server extracts every track, and the app's MPVKit has no `sup` demuxer
- `mpv-video-off-needs-kept-packets` | while nothing can show the picture the iOS renderer turns mpv's video track off; plain `vid=no` read everything from the server again on the way back (63 s for 4K) and keyframes-only decoding jumped a GOP, so it needs MPVKit's `demuxer-keep-unselected-video`, which keeps packets only in a cache with a back buffer (by default streams only; downloads too with `cache=yes`); the track comes back as `vid=auto`, never with a seek
- `lock-screen-info-replaces-the-whole-track` | `setNowPlaying` replaces all the lock screen shows, cover included, and belongs to the track loaded at that moment; send the cover each time, and what must outlive a file change goes with the load
- `book-covers-come-with-no-cache-lifetime` | Jellyfin gives an image no lifetime unless its address has a `tag`, so `URLCache` never gives a book's cover back offline, and it writes tokens and proxy headers down; the native player keeps its own images

Cast:
- `cast-discovery-needs-no-mounted-button` | Android Cast discovery is a MediaRouter callback in the target port with CALLBACK_FLAG_REQUEST_DISCOVERY and CALLBACK_FLAG_PERFORM_ACTIVE_SCAN, run while a hub owner asks (app, sheet, probe); no hidden MediaRouteButton, which the library needed
- `cast-resume-rebuilds-the-client` | a Cast resume hands a new media client and drops channel callbacks; register again on resume, never keep either across one. On iOS the resumed session object keeps its old channel and refuses a second, so the hub takes a port's channels off before it drops the port
- `cast-session-id-goes-null-when-ended` | an ended Android CastSession answers null for its id, so an end matched against the live id matches nothing; keep the id the binding was made with
- `cast-stop-from-tv-leaves-an-idle-status` | stopped from the TV, the session stays connected and the SDK keeps an idle status with its media, at position 0; play() does nothing there, send the item or queue again from your own position
- `cast-switch-ends-the-old-session` | a receiver switch is two sessions: iOS startSession(with:) answers NO while one is established, so end it first; Android ends the old one with status 2155, the same code as a network loss, so only the request tells them apart; asked back, the old route is selected only on the turn after its end, or the SDK's cleanup selects the default route over it
- `cast-launching-session-stops-the-receiver` | the session that launched the receiver app stops it at its end whatever stopCasting says, on both SDKs; only a joined session leaves the TV playing, so the stop reporter checks the receiver after a disconnect without stop
- `cast-closing-the-app-drops-the-receiver-stop` | on the Google TV Streamer (Cast Core, 02/12) closing the receiver app deletes its page at once, so its stop never reaches the server; stop the media first and close the app once the server lists the receiver without its item (2.2 to 3.4 s), not at IDLE
- `cast-session-setters-freeze-android-volume` | on Android, CastSession.setVolume or setMute stops the session following the receiver; set the level through the MediaRouter route of the session's receiver, as the Cast dialog does, and mute the stream (the SDK's own toggle mutes the device); a fixed-volume receiver (a Google TV on HDMI-CEC) has no level to publish
- `cast-media-status-position-is-the-last-report` | the media status a sender holds is the receiver's last report, sent on events only, so its position (and the SDK's estimate from it) falls behind a receiver playing undisturbed; requestStatus() first, as requestMediaStatus does
- `cast-custom-data-keeps-the-loaded-tracks` | the Jellyfin receiver's custom data keeps the stream indexes it was loaded with; subtitles picked on the TV switch the active text track, whose id is the subtitle stream index, so read activeTrackIds
- `jellyfin-receiver-tells-audio-by-content-type` | the Jellyfin receiver's metadata type follows the item Type (an audiobook is generic, 0, like a video); its content type follows the media type, audio/ for every audio item, so test audio there

Background and lifecycle:
- `avaudiosession-calls-block-on-the-audio-server` | every AVAudioSession setter AND getter is a synchronous XPC call that can take seconds; never on main, session changes go through PlayerAudioSession
- `foreground-service-start-must-be-answered` | every startForegroundService() needs startForeground() first in onStartCommand, unconditionally; a refused call still answers it, a skipped one kills the process
- `android-js-timers-pause-in-background` | Delayed timers don't fire while the Android app is paused (in the background, or under another activity); zero-delay ones and fetch still do
- `android17-background-audio-needs-media-fgs` | Android 17 mutes an app with no visible activity and no foreground service (`AudioHardening ... level: partial` in logcat); mpv stalls on the muted sink. The player screen holds the mediaPlayback service from MediaPlaybackController while it is open, paused included; a start refused in the background leaves it without one until the next play in front
- `pip-scene-only-in-its-notifications` | the picture in picture window's scene (PGPictureInPictureSceneSessionRole) is never in connectedScenes; its UIScene notifications name it with a correct activationState, and it goes to the background when the phone locks
- `native-view-dies-with-a-recreated-activity` | a view added with addContentView stays on the old activity when the system recreates it (font size, display size, a background kill: not in configChanges); watch ON_DESTROY and close it
- `ios27-notification-center-backgrounds-the-app` | a full Notification Center pull (Control Center too, on a device) sends the iOS 27 scene to the background and iOS drops the VideoToolbox session within a second, so the track goes off as for any backgrounding; LastFrameCover keeps the last frame up until the layer is ready for display again, 10 s at most, and only with an MPVKit that can turn the track off

Native iOS and Android:
- `expo-view-props-fail-silently` | `try? prop.set()` drops failed prop conversions with NO error; use a JSON string prop
- `native-swiftui-view-sizing` | Need explicit frame + intrinsicContentSize override in ExpoView
- `sentry-native-options-fail-silently` | sentry-cocoa ignores an option key it does not know, with no error; check the spelling in Options+Dictionary.swift
- `avkit-pip-close-never-asks-for-the-screen` | a picture in picture stop without a restore is the viewer closing the window; AVKit waits 1 s for the screen, then closes; the player's button closes its screen and keeps the session; AVKit drops a stop asked for in the background, only `PiPController.close()` ends the window there
- `keychain-accessibility-set-at-creation` | before SDK 58 a SecureStore item kept the accessibility it was created with, `setItem` over it changed only the data; a default item throws on read when iOS launches the app on a locked phone
- `drax-drop-needs-patch-in-release` | drax 1.1.0 on Gesture Handler 3 springs a dropped row back in release builds only; `patches/react-native-drax@1.1.0.patch` fixes it, keep it until a release passes its spec
- `lazycolumn-follows-its-top-row-only-nearby` | Compose finds the top row again by its key only about a hundred rows around; a windowed list that shifts more must call requestScrollToItem, and ask for more from the rows on screen, not the composed ones
- `child-screen-has-no-presenting-view-controller` | the iPad's player panel is a child of the window's root, so `presentingViewController` is nil and a dismiss through it does nothing, silently; screens go up and away through PlayerScreenStand
- `dev-build-first-tab-controller-is-the-launchers` | a search for the first UITabBarController finds the Expo launcher's hidden one in a development build; go up from a view inside a tab, and reach its pages by `children`, not `viewControllers`

TV platform:
- `tv-modals-must-use-navigation-pattern` | Use atom+router.push(), never overlay/absolute modals
- `tv-grid-layout-pattern` | Paginated TV grids use a FlatList of rows packed by packTVRows. Avoid numColumns for mixed-width cards.
- `tv-horizontal-padding-standard` | TV_HORIZONTAL_PADDING=60, not old TV_SCALE_PADDING=20
- `streamystats-components-location` | components/home/Streamystats*.tv.tsx, watchlists/[watchlistId].tsx
- `platform-specific-file-suffix-does-not-work` | .tv.* only resolves under EXPO_TV=1; require the TV file explicitly behind Platform.isTV
- `tvfocusguideview-ignores-display-style` | TVFocusGuideView sets its own display last, so `display: "none"` in its style is ignored; hide it with `enabled={false}`
- `tvfocusguideview-focusable-flip-needs-autofocus-on-tvos` | keep `autoFocus` on a `TVFocusGuideView` that toggles `focusable` on tvOS, or Select and Down can stop working after dismissal
- `tvfocusguideview-autofocus-change-needs-layout-on-tvos` | tvOS applies a changed `autoFocus` only when the guide's layout changes; use `TVGridRow` or call `setDestinations([])`, or a row that keeps its size takes the focus itself
- `tv-nav-tab-catches-short-grid-edge-press` | from the end of a grid narrower than the TV tab bar, a left or right press goes to the outermost tab; trap left/right on the grid (a full-width guide row is never the target)
- `android-tv-modal-close-loses-focus` | a remounted Android TV opener can show focus but ignore Select. Keep it mounted and let `useTVModalOpener` or `useTVModalFocusRestore` raise `hasTVPreferredFocus` after dismissal. BlurView only tints there
- `tv-nav-bar-falls-back-to-home-under-modal` | a modal route names no tab segment; falling back to `(home)` as the active tab moved TVNavBar's preferred focus to Home and back, off the modal's opener. The tabs layout keeps the last tab active while a non-tab route is on top
- `amlogic-fra-fires-before-real-framerate` | the vendor HDMI frame-rate adaptation switches on the codec's 30fps default, before MKV's real rate is known, and never corrects; app-side preferredDisplayModeId matching (matchRefreshRate setting) is the fix
- `tv-disabled-flip-swallows-the-focus-request` | a focus request whose target leaves `disabled` in the same commit is dropped on both TV platforms; keep completion-gated actions focusable, dimmed with a press guard
- `tv-preferred-focus-grabs-on-mount` | hasTVPreferredFocus takes the focus as the view enters the window, out of the tab bar too (tvOS when the bar lands on a tab, Android TV on every press that opens one); tab roots must not set it on mount, Home only once per session
- `tvos-menu-never-reaches-js-in-modal-routes` | a Menu press in a tvOS modal route pops it natively before JavaScript sees it; useTVBackPress there is inert, so a step back on tvOS is a route of its own over the first (library sheet lists, PIN and password of the user switch)
- `tvos-sheet-close-takes-changed-page` | on tvOS a page that loses its last focused button while a sheet over it closes gives the focus to the tab bar; hold what it shows with useTVHeldUnderSheet
- `tvos-tab-reselect-pops-the-page` | on tvOS, focus moving up to the selected tab reselects it, which pops the tab to its root; every TV tab sets `disablePopToTop`
- `android-tv-splash-predraw-freezes-launcher` | Android 14+ TV creates no OS starting window, so expo-splash-screen's pre-draw gate freezes the launcher for 4s+ while Hermes boots; TV builds strip it in `plugins/withAndroidTVLaunchBackground.ts` and hand off from `windowBackground` to `TVLaunchCover`
- `tvos-mmkv-lives-in-purgeable-caches` | react-native-mmkv writes to Library/Caches on tvOS, which the system empties between launches; keys the app cannot rebuild go in `DURABLE_STORAGE_KEYS`, which `utils/durableStorage.ts` mirrors to the Keychain

Build and tooling:
- `eas-archive-drops-gitignored-tracked-files` | EAS uploads skip anything matching .gitignore even if tracked; re-include required assets, keep asset require() at module scope
- `bun-test-discovery-leaks-fds` | bare `bun test` leaves ~14k fds open; child processes spawned from tests get dead stdio, so do the work in-process
- `require-hooks-leak-across-jest-specs` | a require hook (tsx/cjs) registered from a spec stays on the Jest worker's Node loader and breaks later specs; map it to a stub
- `expo-router-layout-effects-run-late-in-jest` | in Node the router reports a held removal after the focus event, on a device before it; a spec on the real router sets navigator.product
- `expo-image-prebuilt-glide-logs` | Expo's prebuilt expo-image AAR ships with Glide logs on, every image URL (trickplay ApiKey included) reaches logcat; built from source instead
- `repack-shrunk-resources-missing-attrs` | AGP 9's R8 resource shrinking leaves XML naming attributes it removed; apktool cannot relink them, so the Android repack declares them and builds again
- `expo-prebuilt-modules-need-matching-rn` | the prebuilt ExpoModulesCore uses React core classes of the RN patch the SDK targets; expo-modules-core 58.0.30 on react-native-tvos 0.88.0-0 dies in dyld at every iOS launch while the build stays green
- `new-swift-file-needs-pod-install` | a Swift file added to a local module joins its Pods target only after `pod install`; until then xcodebuild fails on the types it declares
- `robolectric-idle-hangs-on-a-playing-player` | a PlayerViewModel told it plays reposts a Choreographer frame callback every frame, so `shadowOf(getMainLooper()).idle()` never returns and the Gradle test task hangs with no error; a spec over a playing engine pauses it first or does not idle
- `compose-specs-need-a-sandbox-of-their-own` | a spec that reads a Compose screen passes alone and fails in the whole module without `@GraphicsMode(NATIVE)` on its class; call measureAndLayoutForTest() before reading a position, and give ModalBottomSheet its strings
- `fake-cast-receivers-have-no-sdk-media` | a tier 1 build's fake receivers drive a fake TV that only the RemotePlayback holder hears; the Cast SDK has no session nor media, so Play fails (it waits for the TV's Cast session), the sheet has no Remote nor Stop playback, no notification; the remote player on the fake TV is proven by unit tests only

## Project overview

Streamyfin is a cross platform Jellyfin client built with Expo and React Native. It runs
on iOS, Android, Apple TV and Android TV, with offline downloads, Chromecast and
Seerr integration. Music and audiobooks play through the audio session in
`services/audio/` on phones, over the native player's audio engine; the TV has none.

## Commands

**Always use `bun`. Never `npm`, `yarn` or `npx`.**

```bash
# Setup
bun i

# Mobile
bun run prebuild
bun run ios
bun run android

# TV (same commands, :tv suffix)
bun run prebuild:tv
bun run ios:tv
bun run android:tv

# Quality
bun run typecheck            # TypeScript
bun run check                # Biome, read only
bun run lint                 # Biome with fixes
bun run format               # Biome formatter
bun run test:unit            # Jest, the whole suite
bun run test:coverage        # Jest plus a coverage report in coverage/
bun run perf                 # Reassure performance scenarios (*.perf-test.tsx)
bun run perf:baseline        # Reassure baseline to compare `bun run perf` against
bun run perf:baseline:branch # Baseline from the PR's base branch (or a ref you name)
bun run perf:stability       # Reassure self-comparison, the run-to-run noise check
bun run test                 # The full gate: typecheck, unit, e2e bench, lint, format, i18n, doctor

# iOS specific
bun run ios:install-metal-toolchain   # Fixes "missing Metal Toolchain" build errors
```

## Stack

- **Runtime and package manager**: Bun
- **Framework**: Expo SDK 58, React 19, `react-native-tvos`
- **Language**: TypeScript, strict mode
- **State**: Jotai for global state, React Query for server state
- **API**: Jellyfin SDK 1.0 (`@jellyfin/sdk`)
- **Navigation**: Expo Router, file based
- **Lint and format**: Biome
- **Tests**: Jest with the `jest-expo` preset, React Native Testing Library
- **Storage**: `react-native-mmkv`

## Repository layout

| Path | Holds |
| --- | --- |
| `app/` | Expo Router screens, file based routing |
| `components/` | Reusable UI |
| `providers/` | React context providers |
| `hooks/` | Custom hooks |
| `utils/` | Utilities, including the Jotai atoms in `utils/atoms/` |
| `constants/` | Shared and tunable values, see the constants convention |
| `modules/` | Local native modules |
| `services/` | Long lived services: the audio session in `services/audio/` |
| `packages/` | Local shims resolved by Metro |
| `targets/` | Extra native targets (top shelf, download activity) |
| `plugins/` | Expo config plugins |
| `patches/` | Patch package overrides |
| `augmentations/` | Type augmentations |
| `test-utils/` | Shared test doubles: Jellyfin API, MMKV, the file system, custom headers, React Native, Reanimated, @expo/ui, drax, FlashList, the Cast module, the native player module |
| `tests/native/` | Standalone native checks (subtitle geometry, app container paths, the hero's Dynamic Type cap, the Cast mapping, the engine protocols, the receiver protocol, the receiver channel hub, the Cast engine, the native engine kind, the chrome capabilities, the remote target, the output sheet, the audio session's queues, the remote player's fake engine, its layout, its arrangement, its gestures, its navigation, its screen model and its volume indicator, the remote playback holder, the remote player's requests, the external display policy, the picture in picture availability, the track rows' second line, the display layer recovery, the picture in picture clock, the headers after a redirect, what counts as the layer being seen and the last frame shown meanwhile, the video track while nothing can show it), each run by its script in `scripts/ios/`, and subtitle playback fixtures |
| `translations/` | i18n catalogues, `en.json` is the only source |
| `scripts/` | Repo tooling run through bun |
| `biome-plugins/` | Custom Biome (Grit) lint rules, wired up in `biome.json` |
| `docs/` | Conventions and deep dives |
| `e2e/` | End-to-end bench and suites (test server, devices, Cast sender, Maestro flows), see `e2e/README.md` |

## Key patterns

**State**
- Global state is Jotai atoms in `utils/atoms/`.
- `settingsAtom` in `utils/atoms/settings.ts` holds app settings. A new setting is declared
  once in the settings registry, placed in its layout and written to the manifest the
  plugin reads: see [docs/conventions/settings.md](docs/conventions/settings.md). It must
  also be toggleable in the settings UI, mobile or TV depending on its scope, or it is dead.
- `apiAtom` and `userAtom` in `utils/atoms/api.ts` hold auth state. The provider
  re-exports them, but code the provider imports, `utils/atoms/` among it, reads
  them from `@/utils/atoms/api`: going through the provider is a require cycle.
- Server state goes through React Query.

**Jellyfin API**
- Authenticated calls use `apiAtom`, the current user comes from `userAtom`.
- Use SDK operations from `@jellyfin/sdk/lib/utils/api` for core Jellyfin requests:
  `getLibraryApi` for items/latest/resume, `getShowApi` for seasons/episodes,
  `getUserDataApi` for watched/favorite state, `getSessionApi` for playback reports,
  and `getAuthenticationApi` for sign-in and Quick Connect.
- Direct HTTP is reserved for endpoints outside the SDK: Streamyfin and
  intro-skipper plugins, Web's static configuration, configurable custom sections,
  and external services (Seerr, StreamyStats, Marlin, OpenSubtitles, Wikidata).
  One SDK endpoint is the exception: Auto quality's speed test
  (`utils/jellyfin/bitrateTest.ts`) times the body of `/Playback/BitrateTest` as it
  streams in, through expo/fetch, which Axios cannot; it sends the same headers.
  The SDK itself uses Axios; keep its custom-header transport and error handling.
  Plugin requests use the explicitly named `pluginGet` / `pluginPost` /
  `pluginPut` / `pluginDelete` extensions, not generic `Api.get` / `post` /
  `put` / `delete`.
- Native images, players and downloads need URLs rather than response bodies.
  Use SDK URL helpers where available, retaining server-supplied streaming URLs
  and protocol-specific playback parameters. Item images are the exception: they
  come from `getItemImageUrl`, never `getImageApi` or a hand-built `/Images/` path.

**Navigation**
- File based routing under `app/`.
- Tab groups: `(home)`, `(search)`, `(libraries)`, `(pinned)`, `(more)`,
  `(tv-favorites)`, `(tv-watchlists)`, `(tv-settings)`. The phone bar shows Home,
  Search, Library, the one library the user pinned (`tabBarLibrary`, hidden without one,
  its root set by `hooks/usePinnedLibraryRoot.ts`) and More, a menu for what it has no
  room for: favorites, watchlists, custom links, sessions and settings. Downloads stay a
  button in Home's header. The TV bar has room for every section, so favorites,
  watchlists and settings stay tabs there, in the `(tv-*)` groups, and More is hidden
  (`utils/tvTabs.ts`). Routes shared by several tabs live in the combined group
  `(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)`, and a library's own
  pages in `(libraries,pinned)`. No tab group may sort before `(home)`, see
  `shared-route-from-outside-tabs-lands-in-first-group`.
- **IMPORTANT**: use `useAppRouter` from `@/hooks/useAppRouter`, never `useRouter` or the
  static `router` from `expo-router`. The wrapper preserves offline mode across
  navigation.

  ```typescript
  // Correct
  import useRouter from "@/hooks/useAppRouter";
  const router = useRouter();

  // Never
  import { useRouter } from "expo-router";
  ```

**Offline mode**
- Wrap pages that serve downloaded content in `OfflineModeProvider` from
  `@/providers/OfflineModeProvider`.
- `useOfflineMode()` reports whether the current context is offline.
- `useAppRouter` injects `offline=true` when navigating inside an offline context.

**Audio**
- Music and audiobooks share one session outside React, `services/audio/AudioSession.ts`:
  it owns the queue, the reports to the server and the session restored at launch.
- It plays on an output, the phone's mpv engine (`services/audio/phoneOutput.ts`) or a
  Cast receiver (`services/audio/castOutput.ts`); `services/audio/outputSwitch.ts` moves it.
- `services/audio/musicContent.ts` and `services/audio/bookContent.ts` keep each kind's
  rules; `providers/music/` and `providers/audiobooks/` only map the session to the screens.
- There is one player screen, the native remote: a film on the TV, music and audiobooks all
  show on it. `components/audio/AudioPlayerController.tsx` is the only one to put music and
  books there, and turns each press into a command of the session or of the books' player.
- `utils/player/openPlayerScreen.ts` is the only way to open it on what already plays. A Play
  sent to a TV shows the remote itself, from `utils/remotePlayer/playOnRemote.ts`.
- The mini player is docked inside each tab by `components/music/MiniPlayerTabContent.tsx`,
  which each phone tab's layout wraps its Stack in.

**iPad**
- A page lays itself out on `usePageDimensions` (`hooks/usePageDimensions.ts`), not on the
  window: beside the player's panel the page is narrower. `hooks/usePageDimensions.test.tsx`
  lists the few files that read the window on purpose, and fails on any other.
- Held sideways, an iPad wide enough shows the player in a panel beside the page.
  `components/player/PlayerPanelController.tsx` opens it and puts it away when nobody presses
  anything; a press still goes through `utils/player/openPlayerScreen.ts`. Android tablets
  keep the full screen player.
- `modules/system-volume` holds the tabs at the bottom, where iPadOS 18 and later would put
  them at the top, and keeps the mini player's room beside them from iPadOS 27.

**Provider stack** (`app/_layout.tsx`, outermost first). The order is load bearing: each
provider below depends on the ones above it.

```text
PersistQueryClientProvider
  JellyfinProvider          auth, api
    InactivityProvider
      WifiSsidProvider        TV: pass-through (no-ops)
        ServerUrlProvider     TV: pass-through (no-ops)
          NetworkStatusProvider
            PlaySettingsProvider
              LogProvider
                WebSocketProvider
                  SyncPlayProvider          group playback, needs the socket
                    DownloadProvider        TV: skipped (useDownload stubs on TV)
                      NativePlayerProvider
                        MusicPlayerProvider
                          AudiobookPlayerProvider   shares the audio session with music
                            GlobalModalProvider     TV: pass-through (no-ops)
                              BottomSheetModalProvider  all platforms (closed sheets mount on TV)
                                IntroSheetProvider      TV: pass-through (no-ops)
                                  ThemeProvider
```

`JotaiProvider` and `ActionSheetProvider` wrap the tree higher up, at the root layout;
`ActionSheetProvider` is not mounted on TV.

**Native modules** in `modules/`: `mpv-player` (the native player and the Cast support, iOS and Android),
`exoplayer-player`, `background-downloader`, `hero-carousel`, `network-session` (which
addresses may receive a request's headers, both platforms, and the URLSession configuration of
JavaScript's requests, iOS and tvOS), `notification-settings-link`
(the iOS Settings link to the Notifications screen), `system-log` (the app log in the OS log), `system-volume`, `top-shelf-cache`,
`tv-recommendations`, `tv-search`, `tv-user-profile`, `wifi-ssid`.

**Path aliases**: `@/` maps to the repo root.

```typescript
import { useSettings } from "@/utils/atoms/settings";
import { apiAtom } from "@/utils/atoms/api";
```

## Coding standards

- TypeScript everywhere. The only exceptions are the config files whose loaders cannot
  parse TypeScript: `babel.config.js`, `fingerprint.config.js`, `jest.perf.config.js`, `metro.config.js`,
  `react-native.config.js`, `tailwind.config.js`.
- Functional components with hooks.
- Biome formatting: two space indent, semicolons, LF endings.
- Reuse the existing atoms, hooks and utilities before adding new ones.
- Comments explain why, not what. Reach for one at a hook, an early return, or a
  non obvious decision, and leave the obvious lines alone.
- Shared or tunable values go to `constants/`. See
  [docs/conventions/constants.md](docs/conventions/constants.md).
- Behaviour changes come with tests. A bug fix starts with a test that fails on the
  reported behaviour. See [docs/conventions/testing.md](docs/conventions/testing.md).
- **Translations**: add keys to `translations/en.json` only. Every other catalogue is
  generated by Crowdin and hand edits are overwritten. Check for an existing key first,
  and keep one key per whole sentence instead of assembling sentences from fragments.
- **Server images**: for images hosted by Jellyfin or Seerr, import `Image` from
  `@/components/common/ServerImage` rather than `expo-image`, so the user's custom proxy
  auth headers are attached. Bundled assets and data URIs can use `expo-image` directly.
  See [docs/custom-headers.md](docs/custom-headers.md). Build the URL with
  `getItemImageUrl`, see [docs/conventions/images.md](docs/conventions/images.md).
- Conventional Commits for commits and PR titles: `feat(scope):`, `fix(scope):`,
  `chore(scope):`. CI validates the PR title.

## Platform notes

- Platform checks: `Platform.isTV`, `Platform.OS === "android" | "ios"`.
- TV builds use the `:tv` script suffix.
- Some features are off on TV, notifications and Chromecast among them.
- The rest of the TV rules, covering focus, modals, typography and lists, live in
  [docs/conventions/tv.md](docs/conventions/tv.md). Read it before touching TV code.
