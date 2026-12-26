# TV content polling

TV home, collection rows, recommendations, watchlists, item details and series
queries refresh every minute only while their route is focused, the app is active,
and no video session is open. Native playback can cover a route without blurring it;
`useVisibleScreen` therefore checks the existing video-session store too.

Hidden online observers are disabled. Playback stop and watched-state changes still
invalidate the cache, but hidden observers defer the request until visible again.
Re-enabling an invalidated or stale observer refreshes immediately. Downloaded content
remains available offline. The explicit full-item fetch used by Play remains available
independently of the screen observer. Requests already in flight are not cancelled by
this gate.

The series Play target reads `AllEpisodes`, separately from the selected season's
`episodes`. Both that query and `series` are invalidated after playback so returning
quickly does not leave the Play target waiting for the next minute tick.

## Request and persistence evidence

Run the deterministic fake-clock test:

```sh
bun run test:unit components/home/InfiniteScrollingCollectionList.tv.test.tsx --runInBand
```

It mounts a real infinite collection query under a real QueryClient and the production
persistence filter, with an in-memory persister and an unchanged empty API response.
Over three visible minutes, it counts three fetches and three persistence saves. Over
three hidden minutes, it counts zero of each, separately for route blur, inactive app,
background app and video playback. The original implementation failed all four hidden
cases with three extra fetches. Invalidating while hidden starts no request, and returning
starts one immediately. This also shows why unchanged response data does not eliminate
the persistence cost: a successful poll changes the persisted update timestamp.

These are work counts, not measurements of serialization time, MMKV I/O latency,
network bytes, CPU use or dropped frames. A real home query may make several HTTP
requests, and an infinite query may refetch several loaded pages. The cost depends on
the screen's mounted rows, loaded pages and persisted cache size.

## Apple TV HD playback comparison

Compare the base and this branch on the same physical device, build configuration,
server, clip, quality setting and resume point. Let Home finish loading, open a series
and start playback, then watch at least five minutes without opening controls. Repeat
with playback launched directly from Home. Include a background/foreground cycle and
return to the series page to check watched state and the next Play target.

Record dropped frames and their timestamps with the same player/device instrumentation
on both builds. Correlate them with Jellyfin request timestamps; distinguish playback
progress reports from the home/series/item GETs. Profile cache serialization and storage
writes separately if those remain suspect. Compare repeated runs, since network buffering
and decoding load can vary between runs. Keep tokens and private server details out of
shared traces.

No physical-device comparison has been performed for this change. Removing the hidden
work does not establish that polling caused the Apple TV HD playback frame drops.
