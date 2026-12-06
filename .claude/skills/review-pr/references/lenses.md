# Lenses

The baseline lens applies to every change. Every other lens fires only when the diff
touches its trigger. Each lens ends with what to read: repo paths, and learned facts by
name, which live in `.claude/learned-facts/<name>.md`. The list is a floor: also scan
the named sections of the learned-facts index in `CLAUDE.md` for facts newer than it.

Already enforced by CI (do not re-lint when green): `typecheck`, Biome (`bun run
check`, including `biome-plugins/tv-no-hardcoded-font-size.grit`,
`no-dimensions-window-in-ui.grit` and `no-hand-built-image-url.grit`), `i18n:check`
(missing and unused `en.json` keys), `check-patched-deps.ts`, `CLAUDE.test.ts`,
`workflows.test.ts`, `fingerprint.config.test.ts` and the PR title Conventional Commits
check.

CI blind spots (always check): the four Biome rules disabled in `biome.json`
(`useExhaustiveDependencies`, `noExplicitAny`, `noNonNullAssertion`,
`noArrayIndexKey`), bare `biome-ignore lint/plugin` suppressions that silence every
plugin, `useAppRouter` (not linted), `expo-image` or aliased `Image` imports that
bypass `ServerImage`, manual `ImageTags` fallback chains, hand edits to
non-`en.json` Crowdin catalogues, hardcoded untranslated UI strings and concatenated
sentence fragments.

## Baseline

- The code does what the description claims. Flag scope creep, dead leftovers
  (unused flags, stale comments) and bare `biome-ignore lint/plugin` lines.
- The disabled Biome rules: `useExhaustiveDependencies` stale closures,
  `noExplicitAny`, `noNonNullAssertion`, `noArrayIndexKey`.
- Jellyfin time is in ticks: `1 tick = 100 ns`. Check provider stack order in
  `app/_layout.tsx`, and keep `utils/atoms/api.ts` out of `providers/JellyfinProvider.tsx`
  require cycles.
- Reuses existing hooks, providers, utils and `constants/` instead of duplicating
  them. Tests mock boundaries, not app logic.

Read: `docs/conventions/testing.md`, `docs/conventions/constants.md`

## UI and TV

Fires on: `app/`, `components/`, `*.tv.*`, `TV*.tsx`, TV focus props,
`useSharedValue`, `runOnJS`, `scheduleOnRN`, `BottomSheetModal`, `PlatformDropdown`,
`Host`.

- Phone and TV both reached when behaviour is not purely visual. Explicit
  `Platform.isTV` branching: never rely on the Metro `.tv.*` suffix alone; `TVFoo`
  and `Foo.tv` are both valid when required explicitly.
- TV-disabled phone packages (`react-native.config.js`) must never be eagerly
  imported at top level in shared code: Metro `inlineRequires` leaves default and
  `import * as` imports eager.
- On Apple TV and Android TV: D-pad entry, Back, focus restored after a modal
  closes (`requestTVFocus`), TV modals are routes, modal close and action handlers
  use `createSubmission` (Android TV double-`onPress`), `FlatList` with
  `removeClippedSubviews={false}` (not `FlashList`), `TVFocusGuideView` hidden with
  `enabled={false}` and `useState` destination refs, no `hasTVPreferredFocus` on
  tab-root mount (Home once per session via `useHomeInitialFocus`), and
  `tv-no-hardcoded-font-size.grit` misses lowercase `app/**/tv-*-modal.tsx`.
- Mobile and shared UI: `useAppRouter` (unenforced by lint), Android edge-to-edge
  and nav-bar sheets (`useActionSheet`, `SheetView`, `useSheetContentPadding`),
  `useSheetOpenState` for `BottomSheetModal`, `@expo/ui` `Host`
  `ignoreSafeArea="keyboard"`, `android-alert-lost-while-paused`, NativeWind `style`
  forwarding, Dynamic Type and large font scaling plus landscape
  (`squareArtworkSide`), accessible name and state updates, macOS Catalyst
  (`LegacyPressable`), and Reanimated and worklet boundaries
  (`shared-value-js-write-lands-later`, `runOnJS`, `scheduleOnRN`).
- Images through `ItemImage` or `ServerImage` (checking the `expo-image` and alias
  blind spots above) and `translations/en.json` only: no hand edits to Crowdin
  locales, no fragmented sentences.

Read: `docs/conventions/tv.md`, `docs/conventions/images.md`,
`docs/conventions/window-dimensions.md`, `docs/nested-modals.md`,
`platform-specific-file-suffix-does-not-work`, `tv-preferred-focus-grabs-on-mount`,
`android-tv-modal-close-loses-focus`, `tv-modals-must-use-navigation-pattern`,
`tv-nav-tab-catches-short-grid-edge-press`, `tvfocusguideview-ignores-display-style`,
`accessibility-value-undefined-clears-label`,
`sheets-draw-under-the-android-nav-bar`, `bottom-sheet-dismiss-before-present`,
`swiftui-host-dead-while-keyboard-is-up`, `android-alert-lost-while-paused`,
`nativewind-classname-arrives-as-style`, `macos-header-buttons-fix`,
`shared-value-js-write-lands-later`

Sections: Navigation, UI and headers, TV platform

## Playback

Fires on: `components/video-player/`, `hooks/usePlaybackManager.ts`,
`hooks/usePlayMedia.ts`, `providers/NativePlayerProvider.tsx`,
`providers/MusicPlayerProvider.tsx`, `providers/PlaySettingsProvider.tsx`,
`services/`, `utils/nativePlayer/`, `utils/directPlayer/`, `utils/jellyfin/media/`,
`constants/Playback.ts`, `constants/Bitrate.ts`, `modules/mpv-player/`,
`modules/exoplayer-player/`.

- Identify which engine and which controls mount on each platform: iOS, Android,
  Apple TV, Android TV.
- Trace resume, the first progress tick, an immediate exit, a seek, the next-item
  swap, the Live TV `LiveStreamId` single-close and stop. Compare the start,
  progress and stop reports against what the Jellyfin server records.
- Music and TrackPlayer: the app queue index is not the native TrackPlayer queue
  index (`editNativeQueue`); headless Android playback continues through
  `services/PlaybackService.ts`; TrackPlayer is disabled on TV.
- Native player threading: an Android Expo `AsyncFunction` runs off the main
  thread unless `.runOnQueue(Queues.MAIN)`; tvOS `mpv_terminate_destroy` off the
  main thread; synchronous stop flags (`stateQueue.sync`).

Read: `native-player-ignores-js-controls`, `mpv-view-first-progress-tick-is-zero`,
`native-player-presented-after-dismiss`, `exo-chrome-rebuilds-player-per-load`,
`exoplayer-loadcontrol-time-not-bytes`, `engine-agnostic-native-chrome`,
`mpv-tvos-player-exit-freeze`, `mpv-avfoundation-composite-osd-ordering`,
`mpv-surface-loss-drops-video-track-and-seeks`, `thread-safe-state-for-stop-flags`,
`amlogic-dts-decoder-silent`, `amlogic-fra-fires-before-real-framerate`,
`track-player-queue-is-not-the-app-queue`

Sections: Playback and native player, Background and lifecycle, TV platform

## Cast

Fires on: `components/cast/`, `components/JellyfinCastStopReporter.tsx`,
`components/JellyfinCastSwitchCarry.tsx`, `hooks/useMusicCast.ts`,
`hooks/useMusicCastRemote.ts`, `utils/cast/`, `constants/Cast.ts`,
`modules/mpv-player/src/cast/`, `plugins/withCast.ts`, Cast Swift and Kotlin
sources.

- Trace start, suspend, resume, receiver switch, network loss, a stop from the TV
  and disconnect, on both iOS and Android senders.
- Re-register channels on resume; match a session end by the binding's id;
  distinguish a launched from a joined receiver; route volume through MediaRouter
  on Android; call `requestStatus()` before trusting position; read
  `activeTrackIds` for TV-picked subtitles; test audio by content type (`audio/`).

Read: `cast-resume-rebuilds-the-client`, `cast-session-id-goes-null-when-ended`,
`cast-stop-from-tv-leaves-an-idle-status`, `cast-switch-ends-the-old-session`,
`cast-launching-session-stops-the-receiver`,
`cast-session-setters-freeze-android-volume`,
`cast-discovery-needs-no-mounted-button`,
`sdk-expanded-controller-cast-button-is-ours`,
`cast-media-status-position-is-the-last-report`,
`cast-custom-data-keeps-the-loaded-tracks`,
`jellyfin-receiver-tells-audio-by-content-type`,
`android-js-timers-pause-in-background`

Sections: Cast

## Downloads and offline

Fires on: `providers/DownloadProvider.tsx`, `providers/Downloads/`,
`providers/AudioStorage/`, `providers/OfflineModeProvider.tsx`,
`hooks/useOfflineProgressSync.ts`, `utils/offlineProgressQueue.ts`,
`modules/background-downloader/`, `targets/StreamyfinDownloadActivity/`.

- Downloads and audio indexes are MMKV-backed JSON paired with native tasks and
  files; trace cancellation racing completion, cold-start reconciliation and TV
  no-op safety (`DownloadProvider.tsx`).
- iOS app-container UUID relocation: persisted paths must rebase cleanly after iOS
  updates (`AppContainerPath.swift`).
- Cross-account offline progress sync: re-verify the active user and server before
  and after network calls; protect shared filenames via `namesUsedByOthers`,
  clean up `.part` files and sidecars, and sanitize server IDs in paths
  (`safeNamePart`).
- App Group credential boundary: never persist custom auth headers into the
  unencrypted iOS App Group; Live Activity posters stage into the shared group.

Read: `providers/Downloads/README.md`, `docs/custom-headers.md`

Sections: State and data, Background and lifecycle

## Auth, networking and integrations

Fires on: `providers/JellyfinProvider.tsx`, `providers/ServerUrlProvider.tsx`,
`providers/WifiSsidProvider.tsx`, `providers/WebSocketProvider.tsx`,
`providers/SyncPlayProvider.tsx`, `hooks/useQuickConnect.ts`,
`utils/secureCredentials.ts`, `utils/customHeaders/`, `utils/syncplay/`,
`utils/seerr/`, `components/seerr/`, `app/+native-intent.ts`,
`utils/nativeIntent.ts`.

- Auth and multi-server: trace sign-out and login races (`sessionEndsSettled`),
  server session end, push and TV-discovery cleanup, Quick Connect stale-attempt
  guards, and verify every new cache, atom, MMKV key or query key is scoped by
  user and server.
- Custom proxy headers: attached on every new service request, never leaked to
  non-matching origins or LAN URLs (`isUrlForBaseUrl`), `Authorization` stripped,
  no empty `headers: {}` (`optionalHeaders`), `customHeadersVersionAtom` bumped,
  and account for SSO system browsers sending none.
- SyncPlay and WebSocket: server-authoritative commands (no local echo or
  optimistic actions), serialized Ready and Buffering plus user requests,
  leave/join ordering, duplicate-socket cancellation on reconnect, background and
  PiP suspend, the `tvOS < 26` gate (`isSyncPlayAvailable()`), and provider stack
  order (`WebSocketProvider` above `SyncPlayProvider`).
- Seerr and external services: use `seerrQueryString` (iOS `NSURLSession` versus
  Android `OkHttp` apostrophe encoding), guard partial Radarr and Sonarr payloads
  (a missing `freeSpace`), respect the image proxy and integration headers, and
  treat deep links and native intents as untrusted external input.

Read: `docs/custom-headers.md`, `utils/syncplay/README.md`,
`foreign-link-lands-on-library-route`, `keychain-accessibility-set-at-creation`

Sections: Navigation, State and data

## Background and lifecycle

Fires on: timers (`setTimeout`, `setInterval`), `AppState`, foreground services
(`startForeground`, `onStartCommand`), `AVAudioSession`, native views
(`addContentView`), background tasks.

- Trace behaviour while backgrounded, under the Cast expanded controls, and after
  Android Activity recreation.
- `startForeground()` answered unconditionally on every
  `startForegroundService()`; `AVAudioSession` getters and setters off the main
  thread.

Read: `android-js-timers-pause-in-background`,
`foreground-service-start-must-be-answered`,
`android17-background-audio-needs-media-fgs`,
`avaudiosession-calls-block-on-the-audio-server`,
`native-view-dies-with-a-recreated-activity`, `android-alert-lost-while-paused`

Sections: Background and lifecycle

## Stored state

Fires on: `utils/atoms/settings.ts`, `utils/atoms/settingsOverrides.ts`,
`utils/bootstrap.ts`, `utils/migrations.ts`, query keys, query persistence, MMKV,
SecureStore, storage keys.

- Review from an existing install, not a fresh one: old stored values migrated in
  both the local and the plugin settings path, released migrations never edited
  or renumbered, `import "@/utils/bootstrap"` stays first in `app/_layout.tsx`.
- Plugin-locked settings disabled in both phone and TV UI; `NEVER_SEED_KEYS`
  never seeded across accounts; a new setting is reachable in the settings UI and
  checked against the Plugin Parity PR comment.
- Polling only while focused, with `gcTime: 0`; query keys stable under mounted
  observers; account and server switches clean up caches.

Read: `docs/conventions/constants.md`, `utils/atoms/settingsOverrides.ts`,
`polling-query-rewrites-persisted-cache`,
`unobserved-query-reports-its-first-failure`, `jellyfin-unknown-parent-answers-400`,
`keychain-accessibility-set-at-creation`,
`use-network-aware-query-client-limitations`

Sections: State and data

## Native and build

Fires on: `modules/`, `plugins/`, `targets/`, `patches/`, `packages/`, `.eas/`,
`app.config.ts`, `app.json`, `eas.json`, `fingerprint.config.js`,
`react-native.config.js`, `metro.config.js`, `babel.config.js`, `package.json`,
`bun.lock`.

- The JS, Swift and Kotlin contract matches field by field; twin files and
  duplicated constants move together; `#if os(tvOS)` guards and OS-version gates
  hold; Fabric view props avoid silent conversion drops
  (`expo-view-props-fail-silently`).
- Prebuild with and without `EXPO_TV=1`; config plugins are idempotent and
  preserve ordering; TV-disabled packages in `react-native.config.js` stay
  guarded; App Extensions (`targets/StreamyfinTopShelf/`,
  `targets/StreamyfinDownloadActivity/`) keep App Group, Keychain group and
  target membership in sync (`native-tests.yml` does not trigger on `targets/` or
  `plugins/`).
- Network security changes (`plugins/withTrustLocalCerts.ts`,
  `plugins/network_security_config.xml`) are security-sensitive: verify the
  cleartext and cert trust scope.
- Dependency bumps (including Renovate): check the `bun.lock` resolution, Expo
  prebuilt modules matching `react-native-tvos`, runtime peers, release-only
  patch behaviour (`drax`), new native inputs outside the pinned fingerprint
  roots, and the native test or CI job proving the change.

Read: `docs/tv-discovery.md`, `expo-view-props-fail-silently`,
`native-swiftui-view-sizing`, `expo-prebuilt-modules-need-matching-rn`,
`eas-archive-drops-gitignored-tracked-files`, `drax-drop-needs-patch-in-release`,
`expo-router-top-tabs-runtime-peers`, `new-swift-file-needs-pod-install`,
`repack-shrunk-resources-missing-attrs`

Sections: Native iOS and Android, Build and tooling

## CI and tooling

Fires on: `.github/`, `scripts/`, `biome.json`, `biome-plugins/`, `jest.config.js`,
`.husky/`, `workflows.test.ts`.

- What triggers each changed job, its permissions, and how it behaves on a fork
  PR. The untrusted `pull_request` to trusted `workflow_run` commenter split:
  sparse-checkout trusted scripts from the default branch; never execute
  untrusted PR artifacts or interpolate `${{ github.event.* }}` into `run:`.
- Actions pinned to a full commit SHA with a version comment;
  `persist-credentials: false` on checkout steps, especially outside the
  workflows pinned by `workflows.test.ts`.

Read: `workflows.test.ts`, `.github/workflows/seerr-spec.yml`

Sections: Build and tooling

## Privacy

Fires on: `utils/log.tsx`, `utils/redactCredentials.ts`, `utils/sentry.ts`,
`modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/LogRedaction.kt`,
Sentry, request URLs, headers, image loading, local log storage.

- Search the diff for `ApiKey`, `api_key`, `X-Emby-Token`, `X-Api-Key`,
  `Authorization`, `access_token`, URL `user:pass@` userinfo, `userId`,
  `deviceId`, passwords, `SENSITIVE_SETTING_KEYS`, raw `AxiosError`
  serialization and custom header values.
- Follow each secret to every sink: JS logs, native logs (`LogRedaction.kt`),
  exportable local log storage, Sentry breadcrumbs and events, and App Group
  containers. Redaction must hold natively, not only in JS.

Read: `docs/custom-headers.md`, `utils/redactCredentials.ts`, `utils/log.tsx`,
`utils/sentry.ts`,
`modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/LogRedaction.kt`,
`expo-image-prebuilt-glide-logs`, `sentry-native-options-fail-silently`

Sections: Native iOS and Android, Build and tooling

## Performance

Fires on: lists, renders on hot paths, polling, images, `*.perf-test.*`, a speed
claim.

- Read the Reassure sticky comment; a speed claim needs numbers against the same
  base.
- Leaks of listeners, timers, subscriptions and player instances; worklet and
  render-path allocations.

Read: `docs/conventions/performance.md`

Sections: State and data
