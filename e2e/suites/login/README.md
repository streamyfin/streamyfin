# Login suite

Tier 1 flows for the login screen.

`flows/tv-sign-in.yml` and `flows/phone-sign-in.yml` sign in by server address, name and password, on
Android TV with the remote alone and on a phone. The playback suite starts with them.

`flows/browser-quick-connect-android.yml` drives the login through the server's web page on
Android: the button under the login button starts Quick Connect and opens the server's Quick
Connect page in a Custom Tab, the flow signs in there with the account's password, authorizes
the prefilled code and closes the tab. The app must reach Home without opening the page a second
time. It needs an English device, as Jellyfin Web and Chrome are found by their text, and a
server with Quick Connect on that the device reaches. CI runs it after the cast flows, on the
SyncPlay suite's throwaway server (`e2e/suites/syncplay/setup.py`) through `adb reverse`.
`bun run e2e:setup` needs Docker or the native backend, and FFmpeg; see
`e2e/suites/syncplay/README.md` for the prerequisites. On the bench, these commands create the
server and account, build and install the app, forward the port and run the flow. Another server
or account works by changing the `--env` values:

```sh
bun run e2e:setup
bun run prebuild
bun run build:android:local
adb -s emulator-5554 install -r android/app/build/outputs/apk/release/app-release.apk
adb -s emulator-5554 reverse tcp:18096 tcp:18096
python3 e2e/bench/maestro.py --flow e2e/suites/login/flows/browser-quick-connect-android.yml --device emulator-5554 \
  --env SERVER_URL=http://127.0.0.1:18096 --env USERNAME=syncplay-guest --env PASSWORD=SyncPlay-local-2026
```

The flow signs in with the password, not through an SSO plugin: the fixture has none. With one,
the plugin lands on Jellyfin's home page instead of the Quick Connect page, and the app opens the
page once more when the tab is closed; the unit tests in `components/login/Login.test.tsx` cover
that reopen.
