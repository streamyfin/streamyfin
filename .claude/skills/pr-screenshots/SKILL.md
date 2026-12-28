---
name: pr-screenshots
description: Make the before/after screenshots for a Streamyfin PR, on iOS and Android, with arrows and labels on what changed. Use when opening or updating a PR that changes the UI, or when asked for PR screenshots.
---

# PR screenshots

## Rules

- Every screen whose look changed gets a before and an after. A screen that looks the same
  gets no image.
- One before/after pair per image, and one image each for iOS and Android.
- Every image is marked: Before and After under the phones, and an arrow to each change on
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
- Install a dev build on one iPhone simulator and one Android phone emulator. When the PR
  changes native code, each version needs its own build.
- Start a bundler in each worktree. `--no-dev` keeps warnings off the screen:

  ```bash
  EXPO_TV=0 bunx expo start --dev-client --no-dev --port 8101   # before, and 8102 for after
  ```

- Start the server with `bun run e2e:setup && bun run e2e:seed`. It runs on
  `http://127.0.0.1:18096`; sign in as `syncplay-host`, password `SyncPlay-local-2026`.

Set the clock to 9:41, and let the emulator reach the Mac:

```bash
xcrun simctl status_bar booted override --time 9:41 --batteryState charged --batteryLevel 100

adb reverse tcp:8101 tcp:8101; adb reverse tcp:8102 tcp:8102; adb reverse tcp:18096 tcp:18096
adb shell settings put global sysui_demo_allowed 1
adb shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941
```

## 2. Take the screenshots

Close the app, open the version, wait for Home, then open the screen by its route:

```bash
VERSION='streamyfin://?__expo_url=http%3A%2F%2F127.0.0.1%3A8101&__expo_disable_onboarding=1&__expo_disable_fab=1&__expo_disable_auto_launch=1'
SCREEN='streamyfin://music/artist/<id>'

# iOS
xcrun simctl openurl booted "$VERSION"
xcrun simctl openurl booted "$SCREEN"
xcrun simctl io booted screenshot ios-before.png

# Android
adb shell "am start -a android.intent.action.VIEW -d '$VERSION'"
adb shell "am start -a android.intent.action.VIEW -d '$SCREEN'"
adb exec-out screencap -p > android-before.png
```

Look at each one: the right screen, fully loaded, with no dialog, keyboard or toast.

## 3. Draw the image

Needs `rsvg-convert` (`brew install librsvg`). Write one JSON file per image, with paths
relative to it. A mark's `at` is where its arrow ends: x, y on the right edge of the
change, in pixels of the after screenshot. When the arrow would cross other things, add
`"above": true` and put `at` on the top edge:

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

Under Screenshots, a line on what the screen is, then the iOS and the Android image. Show the
images to the user first, and change the PR only on their yes:

```bash
gh pr edit <PR> --body-file body.md --attach ./artist-ios.png --attach ./artist-android.png
```

`body.md` is the PR's whole body, fetched right before the edit so nobody's changes are lost,
with each image as Markdown, by the same path, where it goes. Then read the PR back: an upload
can fail on its own, and both images must be there.

## 5. Clean up

Stop the bundlers, run `bun run e2e:down`, remove the two worktrees, and reset the devices:

```bash
xcrun simctl status_bar booted clear
adb shell am broadcast -a com.android.systemui.demo -e command exit
for port in 8101 8102 18096; do adb reverse --remove tcp:$port; done
```
