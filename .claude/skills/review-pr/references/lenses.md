# Lenses

The baseline lens applies to every change. Every other lens fires only when the diff
touches its trigger. Each lens ends with what to read: repo paths, and learned facts by
name, which live in `.claude/learned-facts/<name>.md`. The list is a floor: also scan the
named sections of the learned-facts index in `CLAUDE.md` for facts newer than it.

## Baseline

- The code does what the description claims. Flag scope creep and unrelated changes.
- Logic errors, edge cases, null and undefined handling, wrong assumptions about Jellyfin
  API response shapes. Jellyfin time is in ticks: 1 tick = 100 ns.
- Async: race conditions, missing awaits, unhandled rejections, stale closures, effects
  that skip cleanup.
- Reuses existing hooks, providers, utils and `constants/` instead of duplicating them.
  No needless `any` or unsafe casts.
- What the diff leaves behind: dead flags, stale comments, `biome-ignore` lines that do
  not name a rule.
- Tests: mocks replace boundaries, not app logic.

Read: `docs/conventions/testing.md`, `docs/conventions/constants.md`

## UI and TV

Fires on: `app/`, `components/`, any `*.tv.*` file, TV focus props.

- Phone and TV both reached. A `.tv.*` file is required behind `Platform.isTV`.
- On both TVs: D-pad entry, Back, and focus returned after a modal closes. No
  `hasTVPreferredFocus` on a tab root's mount. TV modals are routes.
- Routing goes through `useAppRouter`.
- The accessible name and state stay correct after every state change.
- Strings live only in `translations/en.json`, one key per sentence.
- Server images go through `ServerImage`.

Read: `docs/conventions/tv.md`, `docs/conventions/images.md`,
`docs/conventions/window-dimensions.md`, `platform-specific-file-suffix-does-not-work`,
`tv-preferred-focus-grabs-on-mount`, `android-tv-modal-close-loses-focus`,
`tv-modals-must-use-navigation-pattern`, `accessibility-value-undefined-clears-label`,
`foreign-link-lands-on-library-route`

Sections: Navigation, UI and headers, TV platform

## Playback

Fires on: player screens, `components/video-player/`, `hooks/usePlaybackManager.ts`,
`providers/NativePlayerProvider.tsx`, `providers/MusicPlayerProvider.tsx`,
`providers/PlaySettingsProvider.tsx`, `services/`, player modules in `modules/`.

- Which engine and which controls mount on each platform.
- Trace resume, the first progress tick, an immediate exit, a seek, the next-item swap
  and stop.
- Compare the start, progress and stop reports with what the Jellyfin server records.

Read: `native-player-ignores-js-controls`, `mpv-view-first-progress-tick-is-zero`,
`native-player-presented-after-dismiss`, `exo-chrome-rebuilds-player-per-load`,
`exoplayer-loadcontrol-time-not-bytes`, `engine-agnostic-native-chrome`

Sections: Native modules

## Cast

Fires on: Cast code in JS, Swift or Kotlin.

- Trace start, suspend, resume, receiver switch, network loss, a stop from the TV and
  disconnect, on both senders.
- Channels registered again on resume. An end matched against the id the binding was
  made with. Launched versus joined receiver. Volume through the route.
- Sender controls stay in sync with changes made on the TV.

Read: `cast-resume-rebuilds-the-client`, `cast-session-id-goes-null-when-ended`,
`cast-stop-from-tv-leaves-an-idle-status`, `cast-switch-ends-the-old-session`,
`cast-launching-session-stops-the-receiver`, `cast-session-setters-freeze-android-volume`,
`cast-discovery-needs-no-mounted-button`, `sdk-expanded-controller-cast-button-is-ours`,
`android-js-timers-pause-in-background`

Sections: Native modules

## Background and lifecycle

Fires on: timers, foreground services, the audio session, native views, app state
listeners.

- Behaviour while backgrounded, under the Cast expanded controls, and after the activity
  is recreated.
- `startForeground()` answered on every start. Audio session calls off the main thread.

Read: `android-js-timers-pause-in-background`, `foreground-service-start-must-be-answered`,
`android17-background-audio-needs-media-fgs`,
`avaudiosession-calls-block-on-the-audio-server`,
`native-view-dies-with-a-recreated-activity`

Sections: Native modules

## Stored state

Fires on: `utils/atoms/settings*`, query keys, query persistence, MMKV, SecureStore,
storage keys.

- Review from an existing install, not a fresh one: old stored values migrated in both
  the local and the plugin settings path, plugin-locked values respected, a new setting
  reachable in the settings UI.
- Polling only while focused, with `gcTime: 0`. Query keys stable under a mounted
  observer. Account and server switches.

Read: `docs/conventions/constants.md`, `polling-query-rewrites-persisted-cache`,
`unobserved-query-reports-its-first-failure`, `jellyfin-unknown-parent-answers-400`,
`keychain-accessibility-set-at-creation`, `use-network-aware-query-client-limitations`

Sections: State and data

## Native and build

Fires on: `modules/`, `plugins/`, `targets/`, `patches/`, `app.config.ts`, `app.json`,
`eas.json`, `fingerprint.config.js`, `package.json`, `bun.lock`.

- The JS, Swift and Kotlin contract matches field by field. Twin files and duplicated
  constants moved together.
- Prebuild with and without `EXPO_TV`. A new required asset survives the EAS upload.
  Native inputs reach the fingerprint.
- Patch keys still match the resolved versions. Expo's prebuilt modules match the
  `react-native-tvos` version. Runtime peers kept. A new dependency is needed,
  maintained and Expo compatible.
- The native test or CI job that proves the change.

Read: `expo-prebuilt-modules-need-matching-rn`, `eas-archive-drops-gitignored-tracked-files`,
`drax-drop-needs-patch-in-release`, `expo-router-top-tabs-runtime-peers`,
`new-swift-file-needs-pod-install`, `repack-shrunk-resources-missing-attrs`

Sections: Native modules, Build and tooling

## CI and tooling

Fires on: `.github/`, `scripts/`, `biome.json`, `biome-plugins/`, `jest.config.js`,
`.husky/`, `workflows.test.ts`.

- What triggers each changed job, its permissions, and how it behaves on a fork PR.
- Actions pinned to a full commit SHA with a version comment, like the rest of
  `.github/workflows/`. `workflows.test.ts` still passes.
- For the Seerr spec refresh: the pinned release, the generated types' shape change, and
  the consumers it reaches.

Read: `workflows.test.ts`, `.github/workflows/seerr-spec.yml`

Sections: Build and tooling

## Privacy

Fires on: logging, Sentry, request URLs, headers, image loading, local log storage.

- Search the diff for `ApiKey`, `api_key`, `Authorization`, `access_token`, passwords and
  custom header values.
- Follow each one to every sink: JS logs, native logs, local log storage, Sentry
  breadcrumbs and events. Redaction must hold natively, not only in JS.

Read: `docs/custom-headers.md`, `utils/redactCredentials.ts`,
`expo-image-prebuilt-glide-logs`, `sentry-native-options-fail-silently`

Sections: Native modules, Build and tooling

## Performance

Fires on: lists, renders on hot paths, polling, images, a speed claim.

- Read the Reassure sticky comment. A speed claim needs a comparison against the same
  base.
- Leaks of listeners, timers and player instances.

Read: `docs/conventions/performance.md`, `shared-value-js-write-lands-later`

Sections: State and data
