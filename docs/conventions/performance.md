# Performance Tests

A performance claim needs numbers, measured before and after the change. [Reassure](https://oss.callstack.com/reassure/) measures them in Jest: how many React commits an interaction causes, and how long rendering takes.

It only sees React work, not native code, so image decoding, the frame rate and memory are outside what it measures. But it gives us a good idea if a change is going to affect rendering performance, for good or bad, so we can take action if necessary.

## Running it

```bash
bun run perf:baseline   # measure a baseline
bun run perf            # measure the current code, and compare it to the baseline
bun run perf:stability  # measure the current code against itself, to check run-to-run noise
```

`perf:stability` compares a run against itself instead of a baseline, so everything it reports is measurement noise — the same check the `check_stability` input of `perf.yml` runs in CI. A scenario that reports a significant change there is too noisy to trust; repeat its work more times per run before believing its numbers.

To compare your branch against the branch its PR targets, commit your changes and run:

```bash
bun run perf:baseline:branch              # the open PR's target, else upstream/develop; then switches back
bun run perf:baseline:branch <base-ref>   # a base of your choosing, for example a PR stacked on another branch
bun run perf
```

The target comes from `gh pr view`, the same fact CI uses. Without a PR it falls back to `develop`, looked up on `upstream` before `origin`. A branch stacked on another one should name its parent, so the parent's gains don't count as yours. The script prints the base it chose.

The baseline is measured with the scenario files and `test-utils/` doubles your branch added or changed copied onto the base, so a new scenario has a baseline in the same PR that adds it, and a changed one is compared as the same test. A scenario that needs code only your branch has can't run on the base; it is reported and left without a baseline.

The comparison is written to `.reassure/output.md`. The `.reassure/` folder is gitignored.

CI does the same on a PR labeled `perf`, on each push while it has the label. It takes 12 to 40 minutes, so it does not run without it: add the label to a PR that touches a hot path or claims a speedup. It measures the PR's own base branch as the baseline, so a PR stacked on another one is compared against that one rather than `develop`. `scripts/reassure-scope.ts` narrows the measurement to the scenarios Jest associates with the changed files. Dependency manifests, patches, Jest or TypeScript configuration, the app's i18n module, `test-utils/`, the Reassure scripts and the performance workflows are global inputs and measure every scenario, as does deleting any file other than a scenario. When no scenario covers the changed files, the comment says so. A manual run of the workflow measures every scenario, whatever the branch changed.

The base is measured a second time against itself after its baseline measurement. That control comparison is stored in `.reassure/control.json` and uploaded with the result. A duration change that has a control measurement counts as a regression, improvement or notable change only when its absolute difference is at least twice the absolute control difference, in addition to the duration floors below. Render-count changes are deterministic and are not filtered this way.

CI posts the result as a sticky comment on the PR (`perf.yml`, `perf-comment.yml`, `marocchino/sticky-pull-request-comment`), so reruns update the same comment instead of stacking new ones. The comment is a report, not a gate: a regression won't fail the build. The comment is not Reassure's own report: `scripts/reassure-report.ts` rebuilds it from `.reassure/output.json`, because Reassure puts a 🔴 on any 5% change however small in milliseconds, and on every render issue.

Its title is a combined verdict: `🔴 N regressions`, `✅ No regressions`, plus `🟢 N improvements` when your branch got faster. In the comment a 🔴 means a duration regression of at least 1 ms and 10%, or of at least 8 ms and 5%, or a render count that went up — and improvements of the same size are listed too, not hidden. Duration changes that miss those floors but still moved at least 1 ms in a significant scenario, or at least 10 ms in an unconfirmed one, are folded into an `Other notable changes` details block. An `⚠️` next to a scenario means its run-to-run duration spread exceeded 15% of its mean, so its number is the least reliable in the report; a final line counts the compared scenarios and those within noise. Render issues and smaller changes are left out; the full Reassure report is in the job summary and in `.reassure/output.md` locally. A failed performance run updates the same sticky comment with a failure note instead of leaving the previous result in place. If your PR shows a regression, look into it, and either fix it or explain in the PR why it's expected.

## Where the files go

- Performance test scenario files are named `*.perf-test.tsx` (or `.perf-test.ts` when there is no JSX) and are colocated with the code they measure.
- Name a scenario `.perf-test.tsx`, never `.perf.test.tsx`. Jest's default match skips `.perf-test.tsx`, so `bun run test:unit` never runs them. It would pick up `.perf.test.tsx` and run it as a unit test without the perf setup.
- A screen under `app/` can't have its scenario next to it, because Expo Router turns every file there into a route. Put it next to the logic the screen uses instead, the same as unit tests (see [testing.md](testing.md)).
- Both perf scripts run Jest with `jest.perf.config.js`. It keeps the unit config's preset and transforms, maps none of its package doubles, and runs `test-utils/perfSetup.ts` in place of the unit setup file, so the scenarios measure the real modules.

## What the shared setup does

`test-utils/perfSetup.ts` runs before every scenario, so you don't have to set these up yourself:

- The run counts: `configure({ runs: 8, warmupRuns: 2 })`, so every scenario gets two warmup iterations and eight measured ones.
- The app's real i18n, so translated strings cost what they cost in the app.
- Fake timers, with `performance` left real. React reads its render durations from `performance.now`, so faking it would make every duration zero.
- Stubs for native modules and libraries that don't run in Jest: FlashList's measurements, MMKV, Reanimated, safe area insets, the bottom sheet, notifications, toasts and the app's own native modules (`@/modules`).
- A recording router: `test-utils/expoRouter.ts` stands for `expo-router`, and its `router` holds the `push` and `replace` calls the real `useAppRouter` makes, so a scenario can assert them.
- `@/utils/atoms/api` and a `JellyfinProvider` that re-exports it, whose `apiAtom` holds a `makeApi()` double from `test-utils/jellyfinApi.ts`, so you can answer API requests with `api.mock`.

The app's own components render for real: `ServerImage`, `GlassSurface`, `TouchableItemRouter`, `useAppRouter`, haptics and the item action sheet. Stubbing them would leave their cost out of every number. Only what reaches native code is stubbed.

Everything else is up to the scenario. Native modules only one feature uses, like the track player, volume, key events, the slider and gesture handler, have a double in `test-utils/` that the scenario wires with `jest.mock`, as `components/music/MusicTrackItem.perf-test.tsx` does. App providers and hooks, like settings, downloads, network status or the player contexts, are mocked in the scenario that needs them, not here. That way each scenario shows what it replaced. If you need the real version of one of the modules above, `jest.unmock` it in your scenario. If you need different route params, spread `expoRouterModule` and override `useLocalSearchParams`, like `components/library/LibraryPage.perf-test.tsx` does.

## Writing a scenario

`components/settings/PersonalizationPages.perf-test.tsx` is the simplest one to copy:

```tsx
import { fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import HomePage from "@/app/(auth)/(tabs)/(more)/settings/home/index";

test("toggling a setting re-renders the home settings page", async () => {
  await measureRenders(<HomePage />, {
    scenario: async () => {
      const switches = await screen.findAllByRole("switch");
      for (const toggle of switches) {
        await fireEvent.press(toggle);
      }
    },
  });
});
```

`measureRenders` renders the component, runs the `scenario`, and records every commit in between. Some things to keep in mind:

- Keep everything real that re-renders on the interaction you're measuring: the screen, its components, Jotai and React Query. Only stub what reaches native code or another screen.
- For a component that only needs to survive its parent re-rendering, `measureParentRerenders(() => <Component />)` from `test-utils/rerender.tsx` is the whole scenario. Table it over props or components, as `components/cards/Cards.perf-test.tsx` and `components/tv/TVCards.perf-test.tsx` do.
- Use `makeItems()` from `test-utils/baseItems.ts` to build the items a scenario renders.
- Use `reachListEnd()` from `test-utils/lists.ts` to load the next page of a list. Jest has no layout, so a list never scrolls to its end by itself. The library grid reads what comes on the screen instead: use `scrollListTo()`.
- Use `pullToRefresh()` from the same file to pull a list down. Jest has no touches, so nothing else triggers its `onRefresh`.
- `fireEvent` is async. Always `await` it, or React warns about overlapping `act()` calls.
- Give each run a fresh `QueryClient` so every run starts from the same cold cache. `QueryWrapper` and `usePerfQueryClient` in `test-utils/queryWrapper.tsx` do that. If a scenario also needs Jotai, use `JotaiQueryWrapper` from the same file.
- A scenario that sets atoms needs a fresh Jotai store on every mount too. `beforeEach` runs once per test, not once per run, so atoms set on the default store keep the last run's values into the next one. `createPerfWrapper((store) => store.set(atom, value))` from `test-utils/queryWrapper.tsx` creates a seeded store and client per mount, and its `getStore()` hands the scenario the mounted store for mid-run mutations.
- Anything else that lives outside React — the MMKV cache, the axios mock's request history, pending fake timers, stale heap — needs resetting per run too. Pass `resetPerfRunState` from `test-utils/perfRun.ts` as the per-run `beforeEach`, or call it first inside your own.
- For non-React work, `measureFunction` (sync) and `measureAsyncFunction` (async) measure a plain function instead of a render — `utils/playbackSetup.perf-test.ts` and `utils/syncplay/controller.perf-test.ts` are the examples to copy. Unlike `measureRenders` they do not collect garbage between runs, so always pass a `beforeEach` that calls `globalThis.gc?.()` (`resetPerfRunState` already does). Feed them promises that settle on microtasks — an in-memory adapter or a mocked axios call — never real timers or network.
- Fire events where the user would: on the pressable itself, not on a label drawn next to it.
- Fire scroll events on the rendered native scroll host (for example, `RCTScrollView`), not on a child label or card. React Native scroll events do not bubble; React Native Testing Library currently warns when it falls back to an ancestor. When changing a scroll scenario, run it through Reassure and check that the scenario passes without that warning.
- Reassure runs each scenario 10 times (2 warmup and 8 measured, configured in `perfSetup`), so `jest.perf.config.js` raises the Jest timeout to 60 seconds.
- Below a few milliseconds, timer noise looks like a real change. Repeat the work inside one run until a run takes longer than that — the existing benchmarks aim for roughly 10–25 ms per run.

## What the numbers mean

Each time React updates the screen, it does a "commit". Reassure reports three numbers for each scenario:

- **Count** is how many commits happened during the scenario. It only counts commits inside the component you passed to `measureRenders`.
  - The count is the same every time you run the test. So if the count changes, your code changed something.
  - The count is not the number of components that rendered. One commit can update one card or the whole screen. Both count as 1.
- **Duration** is how long React spent rendering, in milliseconds, across all of those commits.
  - If your change makes fewer components render, the duration goes down, even when the count stays the same.
  - The duration is a little different every time you run the test, usually by a few percent. A change that small is not a real change.
- **Stability** shows how much the duration changed between the 8 runs. A lower number is better. A high number means the result is less reliable.

## Reading the report

The report sorts each scenario into a group:

- **Significant changes:** the duration moved by at least 5% and the difference is consistent across runs, so it's probably real.
- **Meaningless changes:** the difference is within the noise.
- **Render count changes:** the count went up or down. Look at these, since the count is exact.
- **Added** or **Removed** scenarios: a scenario is new, or it was deleted. Renaming a test shows up as one removed and one added.

It also lists **render issues** with a 🔴. These don't mean the test failed:

- **Initial updates:** extra renders that happened while the component was mounting, such as an effect that sets state right away.
- **Redundant updates:** commits that rendered exactly the same output as the one before. These are work React did for nothing, and they're usually the first thing to look at when you want fewer re-renders.

## On-device evidence

Reassure measures the Jest build, not the device. To check a render claim on real hardware, profile the running dev build through the dev server: a development build exposes the React DevTools backend over Metro, and a React DevTools client (the standalone `react-devtools` app's Profiler tab, or an automation tool that attaches through Metro) records commits while the flow is driven — commit count, total render time, and which components rendered and why.

Measure the same flow on the base and on the branch. Check out the base under a running Metro and reload a dev build for a before/after with no native rebuild when the change is JavaScript only. Dev builds render slower than release, so compare the two runs against each other rather than reading absolute numbers.
