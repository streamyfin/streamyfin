# Custom auth headers

Some people put Jellyfin (and its companions) behind an access gateway —
Cloudflare Zero Trust, Pangolin, an authenticating reverse proxy — which
demands an extra HTTP header before it forwards anything. Without that header
every request answers `403`, so the app cannot even reach `/System/Info/Public`.

Custom headers let the user configure those headers per service. They are
attached to every request the app makes to that service, and to nothing else.

## Where they are configured

| Surface | What it configures |
| --- | --- |
| Login → *Advanced: custom headers* (mobile and TV) | Jellyfin, before the first connection |
| Settings → Network → *Custom headers* (mobile) | Jellyfin, for the connected server |
| Settings → *Custom headers* (TV) | Jellyfin plus every integration |
| Settings → Plugins → Seerr / Streamystats / Marlin (mobile) | That integration |

Each integration picks one of three sources:

- **Jellyfin** — reuse the headers configured for the Jellyfin server (the
  usual case: one gateway in front of everything).
- **Custom** — its own set of headers.
- **None** — send nothing (the default).

### Where an integration's headers may go

The headers are kept for the whole device, while the address of an integration
changes with the account and with the plugin's settings. So each integration
also keeps the origins (scheme, host, port) the user agreed to, under
`custom_headers_origins_<key>` in MMKV, and `getIntegrationHeaders(key, url)`
answers nothing for any other one.

- Saving the headers agrees to the address in force, and to no other.
- Typing an address of another origin asks first, naming it, before anything is
  sent (`useIntegrationHeaders().askBeforeTrial`). A no keeps the old address.
- An address that came from the plugin or with another account asks nothing:
  its headers are held back, and the integration's settings say so, with a way
  to send them (`useHeldBackHeaders`).
- The Jellyfin headers are those of the server connected, so they are agreed to
  for that server, by its whole address, path included: with an account of
  another one, the question comes again.
- `http://` is another origin than `https://`: an address typed without a scheme
  asks about https, and http is then tried without the headers.
- The update that brought this agreed to the addresses then in force
  (migration 6).

## Storage

Header **values are secrets** and go to `expo-secure-store` (Keychain /
Keystore). MMKV only ever holds the metadata: the header name, whether it is
enabled, and the SecureStore key holding the value. The editors read the values
back (masked) so a header can be corrected without retyping all of them.

- Per-server headers live on the `SavedServer` entry in `previousServers`
  (`utils/secureCredentials.ts`).
- Per-integration configuration lives under `custom_headers_config_<key>`
  (`utils/customHeaders/integrations.ts`).
- Removing a server, or a header row, deletes the SecureStore values behind it.

Values are stored with `AFTER_FIRST_UNLOCK`. iOS can launch the app in the
background while the phone is locked, and the default accessibility, readable
only while unlocked, makes every read throw there. The accessibility is fixed
when an item is created, so on iOS the values 0.55.1 and earlier stored are
stored again as new items, under new keys, at the first launch on which they
can be read (`makeServerHeadersReadableWhileLocked`,
`makeIntegrationHeadersReadableWhileLocked`). Until that launch, and before the
first unlock after a restart, a background launch still cannot read them.

`customHeadersVersionAtom` is bumped on every write. Anything that builds a
long-lived client from the headers (the Seerr client, image sources)
depends on it, so an edit applies without a restart — and it also invalidates
the resolution cache in `resolve.ts`, which keeps every image from re-parsing
the server list and re-reading the Keychain.

## Which requests get headers

Headers are attached only when the URL belongs to a configured service —
`isUrlForBaseUrl` compares origin and base path. A poster on TMDB, an
OpenSubtitles download, or a remote stream referenced by an item never sees
them.

| Path | How |
| --- | --- |
| Jellyfin SDK calls | request interceptor installed by `createApiWithCustomHeaders` |
| Server check on login | `checkJellyfinServer` |
| Reachability probe | `jellyfinProbe` via `NetworkStatusProvider` |
| Session WebSocket | third argument of RN's `WebSocket` in `WebSocketProvider` |
| Images | `<Image>` from `components/common/ServerImage` (it carries expo-image's statics, so it is the only import a screen needs) and `getItemImage`, whose source wins when it already resolved them |
| Image prefetch | `prefetchServerImage` |
| Video playback | `MpvVideoSource.headers` in `direct-player`, `stream.headers` in `buildNativePlayerConfig`. Next to them goes an `Authorization` with no token in it (`STREAM_AUTHORIZATION`): the stream's address holds the key |
| Auto quality speed tests | `detectBitrate` (`utils/jellyfin/bitrateTest.ts`), which times the body with `expo/fetch` |
| Now Playing artwork (iOS) | `nowPlayingMetadata.artworkHeaders` |
| Video downloads | `BackgroundDownloader.enqueueDownload(..., headers)`, next to the session's `Authorization` (`withDownloadAuthorization`) |
| Trickplay, subtitles, posters | `downloadFile(..., customHeaders)` |
| Music and audiobook streams and artwork | `resolveTrackSource` (`utils/audio/trackSource.ts`) |
| Seerr / Streamystats / Marlin | `getIntegrationHeaders(key, url)` |

## Rules worth knowing

- **https goes first when there are headers.** An address typed without a scheme
  is tried over http only when https gives no answer at all (refused, timed out,
  TLS error). A status is an answer, whatever it says and even if the body never
  comes: a refusal, a login page, a 502. This holds for Seerr, Marlin and
  Streamystats (`resolveServerUrl`) and for the Jellyfin sign-in
  (`checkJellyfinServer`), which then says to type `http://` if that is what the
  server uses, unless https is failing (a 5xx, or an answer that never ends):
  that reads as a server that cannot be reached. Without headers,
  `resolveServerUrl` tries both at once, and the sign-in goes on to http after
  any https failure, a refusal included.
- **`Authorization` is dropped.** Jellyfin and Streamystats authenticate with
  that header themselves; a custom one would replace the session token. It is
  filtered out in `normalizeCustomHeaders`, so no preset offers it.
- **A custom `Accept-Language` replaces the app's.** The app sends its display
  language with every Jellyfin API call, with the video streams the server
  hosts (a stream on another host gets no header from the app) and with the
  session WebSocket (`utils/jellyfin/acceptLanguage.ts`), which is what a
  Jellyfin 12 server localizes track names from. A custom header of that name
  wins, whatever its case, and the header is never sent twice.
- **A custom `User-Agent` replaces the app's on the session WebSocket.** iOS
  and tvOS send none with a WebSocket handshake, so the app names itself there
  (`utils/jellyfin/userAgent.ts`). Android sends OkHttp's.
- **Nothing is attached when nothing is configured.** The helpers in
  `optionalHeaders.ts` leave request options byte-for-byte unchanged rather
  than adding an empty `headers` object — several native APIs behave
  differently once the key exists.
- **Disabled, blank, malformed and duplicated rows never reach a request.**
  `normalizeCustomHeaders` is the single gate.
- **Some requests drop them when a redirect leads to another server.** On
  Android: API calls, `fetch`, images, downloads, both ExoPlayer paths and what
  MPV plays through `HeaderRelay`; the session WebSocket does not follow such a
  redirect, and ExoPlayer follows none from https to http. On iOS and tvOS: API
  calls, `fetch`, images, trickplay, the lock screen artwork and the home
  carousel.
  - Another server is another host or port than the address first asked, or http
    when that address is https. Each scheme's default port counts as none.
    `http://host` to `https://host` is the same server, `http://host:8096` to
    `https://host` is not.
  - `Accept`, `Accept-Encoding`, `Content-Length`, `Content-Type` and `Range`
    may still go there, even set by the user. Never put a secret in one.
  - On iOS and tvOS, URLSession drops `Authorization` at every redirect, one
    within the same server included.
  - A server that needs the headers after such a redirect has to be entered at
    its final address. When the check of a Jellyfin address at sign-in, or of a
    Seerr address, fails, its error can name that address, but not when only
    https became http or when that address never answered. The sign-in names a
    saved header it could not send first: the redirect can be the gateway's own,
    to its sign-in page. The other checks (local network address, Marlin,
    Streamystats) never name it.
  - In the code: `HeaderScope` is the rule (`modules/network-session`), one per
    platform. The clients of that module apply it on Android,
    `RedirectHeaderGuard` on iOS and tvOS. `File.downloadFileAsync` has a client
    of its own, so `downloadFile` (`utils/customHeaders/downloadFile.ts`) stands
    in for it.
- **A value never reaches the log or Sentry.** `normalizeCustomHeaders` hands
  each value it lets through to `rememberHeaderValue`, and `redactCredentials`
  takes it out of every line, as typed, without its spaces, encoded, or
  without its scheme (`Bearer`). A value shorter than
  `MIN_REDACTED_HEADER_VALUE_LENGTH` is only taken out of OkHttp's own message
  (`Unexpected char … value: …`), which quotes a value it refuses.
  The headers an admin gave a home section in the plugin are held to the same
  rule: `fetchCustomHomeSection` remembers them when it sends them, and
  anything logged under a `headers` key keeps the names only, since the
  plugin's settings are logged at every launch.
- **A header's value holds printable ASCII and tabs, its name only the letters,
  digits and signs of an HTTP token (no space), on every platform.** OkHttp
  throws on the rest, which stops the app when it is the session WebSocket, and
  iOS does not send the same bytes for a request and for a video.
  `refusedInHeaderValue` and `refusedInHeaderName` are the one rule:
  - Every editor says which character is refused, under the field that holds it
    (`useCustomHeaderRows`), and `savableHeaders` keeps such a row out of
    storage: a row already saved keeps what it had.
  - Typed with a server's address, it stops the check before anything is sent.
  - One an earlier build saved goes on no request (`normalizeCustomHeaders`)
    and is marked in the editors. Wherever its gateway can be the one that
    refuses the app, the header is named (`getUnsentHeaderName`): at the
    sign-in, when a saved account is refused, and on Home. Until it is
    corrected, a 401 neither signs the user out nor forgets a saved account.
  - When the check of a server's address fails with a saved header left out, its
    last log line says so (`headerNotSent`), never which one: a secret can have
    been pasted into the name.
- **Local network URLs get no headers.** Headers are keyed on the remote
  address; a LAN URL reaches the server directly, bypassing the gateway.

## Known limitations

- **The rule on redirects covers the requests it names, and only those.**
- **On Android, MPV plays the server's streams through the app when custom
  headers are set.** `MpvStreamAccess` gives it an address on the device, and
  `HeaderRelay` (`modules/network-session`) makes the requests with the app's
  own client. Without custom headers MPV opens the URLs themselves.
- **MPV applies headers globally, not per URL.** They are only sent when the
  main stream is served by the Jellyfin server. If an item's stream is a remote
  URL while its external subtitles are on Jellyfin, those subtitles load
  without headers and fail. Fixing that needs a prefetch-to-local-file path for
  protected subtitle URLs.
- **Android keeps them with the download queue**, so that it can go on without
  the app. Address and headers are encrypted with an Android Keystore key that
  never leaves the device, in a private file kept out of backups, and removed
  when the download ends or is cancelled. If the phone cannot write that file
  at that moment, a full disk for instance, they stay in it until the next
  time it is written. A redirect to another host does not get them.
- **Headers are not persisted with the iOS download queue.** The background
  downloader saves it to an App Group container, which is not encrypted;
  writing credentials there would undo the SecureStore protection. The queue
  only notes that a title needs them, and that title waits until the app is
  opened: `useDownloadReconciliation` cancels it and re-queues it with its
  headers. A transfer already running keeps the request URLSession stored for
  it, so it is unaffected.
- **iOS puts them in what it needs to resume a transfer**, and gives no way to
  take them out. That file is encrypted with a Keychain key that never leaves
  the device, kept out of backups, and deleted when it is used, when the
  download completes or is cancelled, or the first time the app is opened after
  seven days. A download that is paused, or that failed for good with
  `keptBytes` above 0, is in no native queue: giving one up takes
  `forgetPausedDownload`.
- **The system browser sends none.** *Log in with SSO / Passkey* opens
  Jellyfin Web in it, so behind a gateway that needs headers Quick Connect
  starts but the page answers `403`. Log in with a password there, or enter the
  Quick Connect code on a device that is already signed in.
