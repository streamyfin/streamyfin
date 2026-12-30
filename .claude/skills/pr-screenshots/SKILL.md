---
name: pr-screenshots
description: Make the before/after screenshots for a Streamyfin PR, on phones, tablets and TVs, with arrows and labels on what changed. Use when opening or updating a PR that changes the UI, or when asked for PR screenshots.
---

# PR screenshots

## Rules

- Every screen whose look changed gets a before and an after. A screen that looks the same
  gets no image.
- One before/after pair per image, and one image for each device whose screen changed: iOS,
  Android, iPad, Android tablet, Apple TV, Android TV. A phone change shows on iOS and Android.
- Every image is marked: Before and After under the screens, and an arrow to each change on
  the after, tagged New or Changed, with a label of a few words. Three marks at most.
- Draw nothing else on the screenshots, so they show how the app really looks. When a whole
  row or section changed, the label says so.
- Always draw the image with `scripts/pr-screenshot.ts`, so every PR looks the same.
- Same device, account, data and scroll position on both sides.
- Only the throwaway server's generated media: no real server, name, address or poster.

## 1. Run both versions

This runs the PR's code with your access. For someone else's PR, read the diff and get the
user's yes first.

- Check out the PR's merge base and its head in two worktrees, and run `bun i` in each.
- Install a dev build on one simulator or emulator for each device you need. A tablet
  runs the phone's build, a TV needs its own. Run the matching prebuild first, and again each
  time you switch between the two. When the PR changes native code, each version needs its own
  build: install one, take its screenshots, then install the other.

  ```bash
  bun run prebuild && bun run ios --no-bundler --device "<name>"         # phone, tablet; or android
  bun run prebuild:tv && bun run ios:tv --no-bundler --device "<name>"   # TV; or android:tv
  ```

- Start a bundler in each worktree. `--no-dev` keeps warnings off the screen:

  ```bash
  EXPO_TV=0 bunx expo start --dev-client --no-dev --port 8101   # before, and 8102 for after
  ```

  A bundler serves either phones and tablets, or TVs. For a TV, stop it and start it again with
  `EXPO_TV=1`.

- Start the server with `bun run e2e:setup && bun run e2e:seed`. It runs on
  `http://127.0.0.1:18096`; sign in as `syncplay-host`, password `SyncPlay-local-2026`.

Clean the status bar, with the clock at 9:41 (a TV shows none), and let the emulator reach the
Mac:

```bash
xcrun simctl status_bar booted override --time 9:41 --batteryState charged --batteryLevel 100

adb reverse tcp:8101 tcp:8101; adb reverse tcp:8102 tcp:8102; adb reverse tcp:18096 tcp:18096
adb shell settings put global sysui_demo_allowed 1
adb shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941
adb shell am broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false
adb shell am broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4
adb shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false
```

## 2. Take the screenshots

Close the app, open the version, wait for Home, then open the screen by its route:

```bash
VERSION='streamyfin://?__expo_url=http%3A%2F%2F127.0.0.1%3A8101&__expo_disable_onboarding=1&__expo_disable_fab=1&__expo_disable_auto_launch=1'
SCREEN='streamyfin://music/artist/<id>'

# iOS
xcrun simctl terminate booted com.fredrikburmester.streamyfin
xcrun simctl openurl booted "$VERSION"
xcrun simctl openurl booted "$SCREEN"
xcrun simctl io booted screenshot ios-before.png

# Android
adb shell am force-stop com.fredrikburmester.streamyfin
adb shell "am start -a android.intent.action.VIEW -d '$VERSION'"
adb shell "am start -a android.intent.action.VIEW -d '$SCREEN'"
adb exec-out screencap -p > android-before.png
```

The first time, an iPhone or iPad simulator asks "Open in Streamyfin?": tap Open. After the
first sign-in, close the welcome sheet too, or it covers the screen.

A tablet and a TV take the same commands. With more than one device running, put the
simulator's id in place of `booted`, and `-s <serial>` after `adb`:

```bash
xcrun simctl list devices booted; adb devices

xcrun simctl io <apple-tv-id> screenshot apple-tv-before.png
adb -s <serial> exec-out screencap -p > android-tv-before.png
```

On a TV, leave the focus on the same item on both sides. On a tablet, keep the same
orientation.

Look at each one: the right screen, fully loaded, with no dialog, keyboard or toast.

## 3. Draw the image

Needs `rsvg-convert` (`brew install librsvg`). Write one JSON file per image, with paths
relative to it. `platform` is `iOS`, `Android`, `iPad`, `Android tablet`, `Apple TV` or
`Android TV`. The script puts upright screens side by side and stacks wide ones.

A mark's `at` is where its arrow ends: x, y on the right edge of the change, in pixels of the
after screenshot. When the arrow would cross other things, as it does for a change on the left
of a wide screen, add `"above": true` and put `at` on the top edge. The labels follow their
changes from top to bottom; for several changes on one row, use one mark for the whole row:

```json
{
  "platform": "iOS",
  "before": "ios-before.png",
  "after": "ios-after.png",
  "marks": [
    {
      "change": "Changed",
      "at": [936, 704],
      "title": "Picture and color",
      "body": "Falls back to the newest album's cover."
    },
    { "change": "New", "at": [827, 1325], "title": "Shuffle" }
  ],
  "out": "artist-ios.png"
}
```

```bash
bun scripts/pr-screenshot.ts artist-ios.json
```

Open the result: each arrow ends at its change and crosses nothing, and no label runs off the edge.

## 4. Add them to the PR

Under Screenshots, a line on what the screen is, then its images, phones first. Show the
images to the user first, and change the PR only on their yes:

```bash
gh pr edit <PR> --body-file body.md --attach ./artist-ios.png --attach ./artist-android.png   # one per image
```

`body.md` is the PR's whole body, fetched right before the edit so nobody's changes are lost,
with each image as Markdown, by the same path, where it goes. Then read the PR back: an upload
can fail on its own, and every image must be there.

## 5. Clean up

Stop the bundlers, run `bun run e2e:down`, remove the two worktrees, and reset the devices:

```bash
xcrun simctl status_bar booted clear
adb shell am broadcast -a com.android.systemui.demo -e command exit
for port in 8101 8102 18096; do adb reverse --remove tcp:$port; done
```
