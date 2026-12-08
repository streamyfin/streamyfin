# Seerr series request flow

Start the isolated Jellyfin, Seerr and Radarr fixtures and seed the catalog:

```sh
bun run e2e:setup
bun run e2e:seed
```

Install an app build with an embedded JavaScript bundle on a simulator or emulator.
The flow clears the app's state. On iOS, run:

```sh
python3 e2e/bench/maestro.py --flow e2e/suites/seerr/flows/series-request-more.yml --syncplay
```

The flow opens the season picker but does not submit a request; the fixture has no
Sonarr server. See [the SyncPlay fixture README](../syncplay/README.md) for the
fixture identity and Maestro variables.
