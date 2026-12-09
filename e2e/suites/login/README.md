# Login suite

Tier 1 flows for the login screen.

`flows/browser-quick-connect-android.yml` drives the login through the server's web page on
Android: the button under the login button starts Quick Connect and opens the server's Quick
Connect page in a Custom Tab, the flow signs in there with the account's password, authorizes
the prefilled code and closes the tab. The app must reach Home without opening the page a second
time. It needs an English device, as Jellyfin Web and Chrome are found by their text, and a
server with Quick Connect on that the device reaches. CI runs it after the cast flows, on the
SyncPlay suite's throwaway server (`e2e/suites/syncplay/setup.py`) through `adb reverse`; on the
bench, any server and account do:

```sh
bun run build:android:local
adb install -r android/app/build/outputs/apk/release/app-release.apk
python3 e2e/bench/maestro.py --flow e2e/suites/login/flows/browser-quick-connect-android.yml --device emulator-5554 \
  --env SERVER_URL=http://127.0.0.1:18096 --env USERNAME=syncplay-guest --env PASSWORD=SyncPlay-local-2026
```

The flow signs in with the password, not through an SSO plugin: the fixture has none. With one,
the plugin lands on Jellyfin's home page instead of the Quick Connect page, and the app opens the
page once more when the tab is closed; the unit tests in `components/login/Login.test.tsx` cover
that reopen.
