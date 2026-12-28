# TV content polling

TV content refreshes every `TV_CONTENT_REFRESH_MS` while its screen is visible. This
covers Home and its rows, the Streamystats recommendations and watchlists, item pages and
series pages. Playback, library and watched-state changes refresh it sooner, by
invalidating its queries.

Phones and downloaded content do not poll.

## Pause the timer, not the query

`useVisibleScreen` (`hooks/useVisibleScreen.ts`) is true while the route is focused, the
app is active and no video session is open. The video session counts separately because
the native player covers a route without taking its navigation focus.

A polled query must follow three rules:

- Set `refetchInterval` to `visible ? TV_CONTENT_REFRESH_MS : false`.
- Never put `visible` in `enabled`. A disabled query ignores invalidation and does not
  load a new key.
- Call `useRefetchStaleOnReturn(visible, queryKey)` with the same key.

A covered screen has to keep answering because other surfaces depend on it:

- The launcher row (Top Shelf, Android TV recommendations) is published from Home's hero
  query, often while an item page or the player covers Home.
- An item page must receive a downloaded subtitle's new track while the subtitle modal is
  open. If it arrives after the modal closes, it resets the user's pick.
- A series page changes season before the season modal closes. The new season must show as
  loading, not as empty.

## When a hidden screen makes requests

A hidden screen makes no timed requests. It does refetch once for each invalidation, for
example when playback ends or the library changes.

`useRefetchStaleOnReturn` refetches a query when its screen becomes visible again, if the
data went stale in the meantime. Fresh data is left alone, and a request already in flight
is shared. The hook starts after the navigator's focus event, so that
`useRefreshLibraryOnFocus` does not cancel and repeat the same request.

Leaving the app during a video only pauses the player, so nothing is invalidated. Home
refetches its hero query, and only that one, when the app goes to the background with a
video session open. This keeps the launcher row current. The system can suspend the app
before the answer arrives; the row then updates the next time Home refreshes.

After playback, `PLAYBACK_PROGRESS_QUERY_KEYS` (`constants/Playback.ts`) must include every
query that shows watched state. The series Play button reads `AllEpisodes`, not the
selected season's `episodes`, so both are listed.

## Cost of a poll

Each successful poll of a persisted query rewrites the whole persisted cache, even when
the response is unchanged. See
[polling-query-rewrites-persisted-cache](../.claude/learned-facts/polling-query-rewrites-persisted-cache.md).
`components/home/InfiniteScrollingCollectionList.tv.test.tsx` counts the requests and the
cache writes of a visible and a hidden row.

## Measuring playback on a device

To check whether content requests affect playback, compare two builds on the same device,
with the same build configuration, server, clip, quality and resume point.

1. Let Home finish loading, open a series and start playback.
2. Watch for at least five minutes without opening the controls.
3. Repeat with playback started from Home.
4. Record dropped frames with their timestamps, and the server's request log.
5. Compare the two. Do not count playback progress reports as content requests.

Repeat each run, because buffering and decoding load vary. Keep tokens and server details
out of shared traces.
