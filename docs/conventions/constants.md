# Constants

Values that steer behaviour live in `constants/`, not inline in the component or provider
that happens to use them first.

## The test

A value belongs in `constants/` when either is true:

1. **It is used by more than one file.** Two definitions of one value is two places to
   fix and one silent divergence waiting to happen.
2. **It is policy, not layout detail.** Thresholds, intervals, timeouts, ratios, retry
   counts, storage keys, feature limits: anything a reviewer might want to tune without
   reading the surrounding code.

Everything else may stay next to the code that uses it, but it still gets a name. A bare
`0.85` in a style block is unreadable whether it lives in `constants/` or not.

## Why this rule exists

`PROGRESS_REPORT_INTERVAL` was defined twice, as `10000` in
`app/(auth)/player/direct-player.tsx` and as `10_000` in
`providers/NativePlayerProvider.tsx`. Same policy, two owners. Changing the reporting
cadence meant knowing both existed, and nothing would have failed if only one had moved.

## Where each kind goes

| File | Holds |
| --- | --- |
| `constants/Values.ts` | Cross cutting app values with no better home (tab height, carousel height, sheet ratio, the native segmented control's height, the largest text size of a toast, the image transitions, the shape of a square cover) |
| `constants/Keyboard.ts` | What the app passes to the keyboard: the start of the id that keeps the toolbar away from an iOS number pad |
| `constants/Colors.ts` | Colour tokens |
| `constants/MediaTypes.ts` | Media type unions |
| `constants/Images.ts` | Server image requests: the detail page logo height, the height of the cast portraits the player compares faces with, and the pixel caps and steps on what is asked for |
| `constants/TVSizes.ts` | TV poster sizes, gaps, padding, animation timings, how close to the end a growing grid asks for more, where Android TV's top tab bar ends |
| `constants/TVLaunch.ts` | Android TV launch background color, logo dp size and asset path shared by `plugins/withAndroidTVLaunchBackground.ts` and `components/tv/TVLaunchCover.tsx` |
| `constants/TVTypography.ts` | TV type scale and the `useScaledTVTypography` hook |
| `constants/TVSheet.ts` | How TV sheets come in: backdrop fade, slide, the delays before their cards mount and take focus, and the delay before the page takes the focus back |
| `constants/TVPosterSizes.ts` | TV poster size keys |
| `constants/TVDetailLayout.ts` | A TV detail page's layout shares of the window: the poster beside the header, the overview's widest, the header's lowest, which the loading skeleton reads too |
| `constants/LiveTVGuide.ts` | The phone's Live TV guide: an hour's width, the channel column, and how far before a program's end its pinned title stops |
| `constants/Playback.ts` | Playback policy shared by the JS and native players (progress report cadence, how many cast members a face on screen is compared with, next-episode countdown window, play queue size cap, the sidecar-subtitle fetch budgets), how long a remote repeat or shuffle change waits to be confirmed, how often the stats overlay polls the transcode progress, how long a new native player waits for a closing one, how many times a Live TV stream's close goes out when it gets no answer and the wait between, the query families that show watch progress, and how long a Play press waits for the page's item, how long it takes before its button shows it is starting, how dim it is then and how long its light band takes to cross |
| `constants/PlayerGestures.ts` | The JS player's touch gestures: how far a finger travels before its touch is a gesture, and how far sideways before that gesture is a swipe |
| `constants/Bitrate.ts` | Streaming quality: the keys of Auto and Max and how both travel to the players, the cast receiver's own ceiling, and how Auto is measured (jellyfin-web's speed tests, their sizes and thresholds, the share of the rate kept, the in-network floor, how long a measure is reused and a failed one remembered, when a stream played counts as downloaded, and the choices the Auto settings offer for them), which video codecs count for more when a player leaves out the caps well over its file's bitrate, and how Auto adapts during playback (what counts as a stall or a low cache, the grace after a start or a seek, how a step down is sized and the caps it takes without a reading of the link, when the link is measured again to step back up). The caps the pickers offer, `BITRATES` (jellyfin-web's list), and those of the list before it, `RETIRED_BITRATES`, read but never offered, are in `constants/Playback.ts` |
| `constants/Logs.ts` | App log storage key, how many entries it keeps, and how long a line sent to the system log may be |
| `constants/Privacy.ts` | What stands in for a secret in anything the app writes out (log, Sentry), and how long a copied token stays on an iPhone's clipboard |
| `constants/Music.ts` | Music player policy: the volume normalization modes, their default, and the gain ceiling; the lookahead counts and cache sizes its settings offer; the share of the audio cache that what is fetched ahead, books included, may fill; how far into a track Previous goes back to its start, on the phone and on a receiver; how close to its end a track the phone finished counts as played to the end; the Play all, Shuffle and tapped song queue cap for a music library or folder, and how long a tapped song waits for the rest of its list; how a jump to a letter searches the Songs tab, and from how many subfolders a folder shows the letters; the storage keys of the folders' Include subfolders switch and of the stored tracks index |
| `constants/MiniPlayer.ts` | The mini player docked in each tab: its height, beside an iPad's tabs too, its row, where it floats when those are at the top, its buttons' size per platform, how far its text follows the system's size, the tones of its tint, what counts as a swipe, and how often its line asks where a film on the TV is |
| `constants/PlayerPanel.ts` | The player beside the page on a couched iPad: its width, its margin, what the page and the tab bar give up for it, the narrowest page it is shown beside, and the key the phone keeps under whether it was left open |
| `constants/TabBar.ts` | The capsule iPadOS 26 draws the tabs in, as measured: the first iOS where the app may shorten its bar, the room beside it, what it adds to its labels, how wide a sign and an unbreakable space are, and the longest label that still gets the wide capsule |
| `constants/Audio.ts` | The audio session shared by music and audiobooks: how long a playback report may take, how many engine ticks apart progress reports go, the storage key of the session restored at launch, the speeds the phone's engine plays at, how many upcoming entries an output is handed, how close to its end a track plays again from 0, and the storage keys of music's repeat and shuffle |
| `constants/AudioPlayer.ts` | The native audio screen: how many rows of a list it is sent at once, the sizes a row's image and a book's cover are asked at, and how long the check of a track added to a playlist and a bookmark just added show |
| `constants/Audiobooks.ts` | Audiobook player policy: the skip, speed and sleep timer choices and their defaults, the sleep fade, how far a resume rewinds after a pause of each length, how close to a part's end its queue ending counts as the end, when previous chapter restarts the one playing, how often progress is saved, when the server's point counts as another device's and how long a pause lasts before a resume asks for it, how many positions saved while a sync runs it sends in turn, the library page size and row length, the fields a library list and a book's detail ask for, how many files of a book one request reads the detail of, the cap on caching the next part, and the storage keys of progress, session, downloads and bookmarks |
| `constants/Streamystats.ts` | Streamystats server: how long a watchlists request waits for an answer, and how many times a refresh behind lists already shown is retried |
| `constants/Search.ts` | Library search: results asked for per section, the person types the People section leaves out, a studio page's size |
| `constants/DurableStorage.ts` | The MMKV keys tvOS must not lose when it purges the app's caches (session, saved servers, TV login server, settings and their version, plugin settings, integration headers, device id), which of them are numbers, the prefix of their Keychain copies, and the key, in MMKV and in UserDefaults, listing the copies that are out of date, whose absence from both tells a reinstall from a purge |
| `constants/Inactivity.ts` | The TV inactivity sign-out's storage key for the last activity |
| `constants/StillWatching.ts` | The "Still watching?" presets, jellyfin-web 12's episode counts and session minutes |
| `constants/Sentry.ts` | Error reporting policy: which builds report, the per session dedupe cap, the failure storm window |
| `constants/Query.ts` | The app's query client: how many times a failed query is tried again, how often visible TV content refreshes, how long an open TV page waits before it asks again for a read it needs, and how long the server's list of languages is kept |
| `constants/Jellyfin.ts` | The Jellyfin server itself: the tick rate for positions and durations, the product name that identifies one in its public system info, the header it gives a message sent without one, how long that info is trusted, the two ways it writes an item id, the bracketed forms it also reads one in, how long a sign-out lets it take to end the session, and how long a sign-in waits for the removal of a saved account |
| `constants/Upcoming.ts` | Upcoming episodes: how many are asked per request, on the screen and in the home row |
| `constants/Header.ts` | The phone's page header: whether a page is drawn up under it, and on Android its height, the fill, touch target and ripple of each button, the width of its search field, and how its title and the shade behind the clock come and go |
| `constants/Hero.ts` | The home hero cards: the largest font scale they follow on a phone, and the window width from which they follow the system's |
| `constants/TVDiscovery.ts` | TV home screen tiles: Top Shelf and Android TV recommendations (play link lookup timeout) |
| `constants/Recommendations.ts` | Similar item rows: how many items a detail page asks the server for, and for which kinds of item |
| `constants/Notifications.ts` | Push notifications: the plugin route a device registers at and is deleted from on sign out |
| `constants/QuickConnect.ts` | Quick Connect: how long a code stays valid, the wait between two polls of it, how long one request may take, and how long the login waits before opening the browser again |
| `constants/QueryPersistence.ts` | The query cache written to disk: which query key families are kept, and how many pages of an infinite query |
| `constants/Cast.ts` | Official Jellyfin Cast receiver: its session client name, the name it gets for a TV whose own name it cannot take, the bitrate cap it is sent when the user picked none and the Auto ceiling of the Chromecast stick, how many receivers the remote quality settings remember, how many items one message hands it, how long a cast waits for the TV to start, how long it may stay idle between two items, how long a late copy of an add sent again is looked for, how long Continue here waits for its status and for the item lookup, how long a Play waits for a connection, how long a send to a TV that just connected waits for its session, how long a Change waits for the next TV and keeps the TV left as the way back, how many times its channel is tried, the window and waits used to tell a stopped receiver from a live one, the music queue's progress tick, end margin and start failure window, the marker the output sheet puts a receiver's name at, the error the native engines report when the receiver stops on a playback error, and how the receiver begins its answer to a command it does not know. The load wait, the next item wait, the queue page, the cap, that error and that answer have native mirrors (`CastEngineConstants`, `ReceiverProtocol`) that `constants/Cast.test.ts` pins |
| `constants/RemotePlayer.ts` | The remote player's colors: the active color, the CIELAB tones of the background's tint at the top and below, the chroma under which an artwork's color gives the neutral, the saturation up to which a color read on iOS is a grey, the neutral itself, how long a new tint fades in, and the shapes its image is sized to before it loads, with the widest an episode's wide image is drawn on a phone and the native layout's largest artwork box, upright a share of the width, that the image is asked at. The accent, the neutral, the fade and the artwork box have native mirrors (`PlayerConstants`, Kotlin and Swift) that `constants/RemotePlayer.test.ts` pins |
| `constants/CastCrew.ts` | Cast and crew on item detail pages: how many actors the TV text line and the TV cast cards show, how many get a "more movies with" row, how many titles that row holds, and which types it and the person page show. |
| `constants/Downloads.ts` | Downloads: sizing units and overhead, sidecar and `.part` naming suffixes, failure toast and card removal timings, offline progress sync storage key and timeout, the thresholds and read limits that prove a finished file cut short, speed averaging/stall thresholds and sanity cap, ETA smoothing, the download sheet's direct-or-transcode checks (how many run at once and how long an answer is reused), the storage keys of the store of requests and records, of the database before it and of what is known of its carry-over, of what each transfer needs and of the paused queue, the Live Activity poster height, and the engine's lane sizes, retry delays and retry limits |
| `constants/Settings.ts` | The phone's settings screens: the system text size from which a row puts its control under its title, how far the lock of a mention grows with that size, the space between two groups of a page, and from how many letters and after what rest their search looks |

Add a new domain file when a group grows its own identity (playback, downloads,
networking). Do not let `Values.ts` become the place where everything lands.

## Rules

- Import through the alias: `import { TAB_HEIGHT } from "@/constants/Values"`.
- `SCREAMING_SNAKE_CASE` for scalars, `PascalCase` for grouped objects, matching what is
  already there.
- Give the constant a comment when the number encodes a decision. `SHEET_MAX_HEIGHT_RATIO`
  explains why the sheet stops at 0.85, and that sentence is worth more than the value.
- A value used by two modules never has two definitions. If you find one, collapse it as
  part of the change you are already making.
- Platform branches are fine inside a constant (`TAB_HEIGHT` does it) as long as callers
  stay unaware.

## Jellyfin ticks

Express Jellyfin positions, durations, and tolerances in seconds or milliseconds at the
call site. Use the conversion helpers in `utils/time.ts` when their rounding matches
the caller. Use `JELLYFIN_TICKS_PER_SECOND` or `JELLYFIN_TICKS_PER_MS` from
`@/constants/Jellyfin` when the caller needs different rounding or fractional precision.
Preserve the existing rounding when replacing a conversion.

Name policy durations in their original unit. For example, write
`msToTicks(SEEK_TOLERANCE_MS)` with `SEEK_TOLERANCE_MS = 100`. The name and unit explain
the tolerance that `JELLYFIN_TICKS_PER_SECOND / 10` encodes. Apply the same convention
to synthetic test durations. Keep raw wire values in protocol fixtures and use literal
expected values when a test independently verifies a conversion.

## When you touch a file that still has magic literals

Move them as part of that change. This is how the codebase converges without a dedicated
cleanup that nobody schedules.
