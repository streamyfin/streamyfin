# TV platform conventions

Rules that only apply when the app runs on Apple TV or Android TV. Everything here
was learned the hard way: each rule exists because its absence broke something.

Related deep dives: [tv-modal-guide.md](../tv-modal-guide.md),
[tv-focus-guide.md](../tv-focus-guide.md), [tv-discovery.md](../tv-discovery.md).

## Platform-specific files

Metro is configured to resolve a `.tv.*` extension first, but only when `EXPO_TV=1`
(`metro.config.js`). The codebase deliberately does not rely on that resolution, because
it silently disappears in any build where the variable is not set. Pick the TV variant
explicitly instead.

For a page, branch at the top and return the TV component:

```typescript
// app/login.tsx
import { Platform } from "react-native";
import { Login } from "@/components/login/Login";
import { TVLogin } from "@/components/login/TVLogin";

const LoginPage: React.FC = () => {
  if (Platform.isTV) {
    return <TVLogin />;
  }
  return <Login />;
};

export default LoginPage;
```

For a component, keep the mobile and TV implementations in separate files and require the
TV one behind the same check, the way `components/ItemContent.tsx` does:

```typescript
const ItemContentTV = Platform.isTV
  ? require("./ItemContent.tv").ItemContentTV
  : null;
```

Both naming styles exist in the tree, `MyComponent.tv.tsx` and `TVMyComponent.tsx`. The
suffix is a label, not a resolution mechanism: whichever you pick, the import stays
explicit. TV components use the `TV`-prefixed building blocks (`TVInput`, `TVServerCard`
and friends) which carry the focus handling.

## Native module exclusions

`EXPO_TV=1` registers `plugins/withTVAutolinking.ts`, which passes the phone-only
Expo module exclusions to `expoAutolinking.exclude` in Android's `settings.gradle`
and `use_expo_modules!(:exclude => ...)` in the Apple Podfile. Expo's resolver does
not read React Native dependency exclusions, including for `react-native-image-colors`
(which is an Expo module). `react-native.config.js` excludes only the React Native
module pager view.

Use the matching clean prebuild when switching variants (`bun run prebuild` or
`bun run prebuild:tv`). The plugin's regression test runs the installed Expo resolver
for Android and Apple, checking that mobile retains every phone-only module and TV
removes exactly that set while keeping shared modules.

## Design

- No purple accent on TV. Focused states are white, backgrounds and overlays use
  `expo-blur` (`BlurView`).
- Buttons sitting next to each other must have the same size. Uneven neighbours read as
  a rendering bug on a 10 foot screen.

## Typography

Size TV text from `@/constants/TVTypography`. It is not a component: call the
`useScaledTVTypography()` hook and apply the returned sizes (`typography.callout` and
friends) to the shared `Text` component, the way `components/tv/TVPosterCard.tsx` does.
Never hardcode font sizes on TV.

`bun run check` enforces this through `biome-plugins/tv-no-hardcoded-font-size.grit`: a
numeric `fontSize` or a `scaleSize(...)` one is an error in TV files (`TV*.tsx`,
`*.tv.tsx`, `components/tv/`, `components/seerr/tv/`). `scaleSize` stays fine for spacing
and icon sizes, since it only follows the viewport, not the user's text size setting.
An emoji or icon glyph is not text; mark it with
`biome-ignore lint/plugin/tv-no-hardcoded-font-size: <reason>`.

A box drawn around text (an option card, a button's `maxWidth`, a sheet's `maxHeight`)
grows with it: multiply its `scaleSize()` by `useTVTextGrowth()`, or the text is cut at the
larger display sizes.

## Spacing and focus scale

Horizontal padding is `TV_HORIZONTAL_PADDING = 60` (the old `TV_SCALE_PADDING = 20` is
gone).

Focusable items in tables, rows, columns and lists need room around them: the focus
animation scales roughly 1.05x and clips against a tight parent. Use
`overflow: "visible"` on containers and pad enough that the scaled item still fits.

## Modals

Before skipping a provider on TV, check what shared routes mount. `open={false}`
still mounts a closed sheet, so even a TV that never presents the sheet needs
`BottomSheetModalProvider` in the root stack.

Never use React Native's `Modal` component, nor an overlay or absolutely positioned view,
for a full screen modal on TV. Use the navigation based pattern: a Jotai atom plus
`router.push()`. See [tv-modal-guide.md](../tv-modal-guide.md) for the full pattern,
including dropdowns, bottom sheets and overlay focus management.

While an overlay is visible, every focusable element behind it must be disabled
(`disabled={isModalOpen}`). Otherwise the focus engine loops between the overlay and the
background.

Close a modal once. On Android TV one remote select can fire `onPress` twice in the same
JS batch (react-native-tvos#110 and #138), and a second `router.back()` pops the screen
under the modal as well. Every handler that closes a modal, or starts an action while it
stays open, goes through `createSubmission` from `utils/submission.ts`: `dismiss()` lets
the first close through, `start()` and `finish()` hold one action at a time.

## Restoring the focus after a TV modal route

A control that opens a TV modal route must give itself the focus back when the route
closes. Pass the `ref`, `hasTVPreferredFocus` and `onPress` from `useTVModalOpener` to
the same `Pressable` across dismissals. On Android TV a remounted opener can show
focus yet ignore Select. Use `useTVModalFocusRestore` when the control pushes the
route itself (`TVOverviewText`).

A press arms its control only if, during that same synchronous call, it pushes a route
through a modal hook that calls `armPressedOpener()`: `useTVOptionModal` and
`useTVSubtitleModal` do. A press that pushes no modal must never arm, or the control
grabs the focus the next time its screen refocuses. A new TV modal hook calls
`armPressedOpener()` right before `router.push`. A push made after an `await` runs outside
the press and calls `armFocusRestore` directly.

- On Android TV the hook clears `hasTVPreferredFocus` on each push and sets it after
  the screen refocuses and the modal has had time to fade. Only the change to true
  requests focus. A restored opener counts as a second preferred element on its screen.
  Keep `requestTVFocus` on tvOS, where the prop can ask again on every layout.
- Don't make a `useTVModalOpener` control a focus guide destination.
- The `ref` passed to `useTVModalOpener` must be stable, and the `useFocusEffect`
  dependencies in the hook must stay empty.
- The tab layout must never fall back to Home while a non-tab route is on top, see
  `.claude/learned-facts/tv-nav-bar-falls-back-to-home-under-modal.md`.
- These call sites keep their own variant, so don't add a second mechanism to them:
  `TVSeriesPage` (all but Shuffle), `TVSeerrPage`, `TVLibraryToolbar`,
  `Controls.tv.tsx` and the Switch user row in `TVAccountPage`.

## Lists and focus flicker between zones

A page with several focusable zones (a filter bar above a grid, for instance) can make
the TV focus engine flicker rapidly between elements. This is a known React Native TV
issue. Four rules keep it away:

1. **Use `FlatList`, not `FlashList`.** FlashList has known focus problems on TV.

   ```typescript
   {Platform.isTV ? (
     <FlatList data={items} renderItem={renderTVItem} removeClippedSubviews={false} />
   ) : (
     <FlashList data={items} renderItem={renderItem} />
   )}
   ```

2. **Set `removeClippedSubviews={false}`.** Otherwise off screen items unmount and focus
   falls through to unrelated elements.
3. **Exactly one element gets `hasTVPreferredFocus` on pushed screens.** Two
   elements competing for initial focus cause flicker. Usually the first filter button,
   not a list item. Tab roots follow [the tab-root rule](#tab-roots-leave-the-focus-on-the-tab-bar)
   instead.
4. **Keep one vertical scroll surface.** Put a fixed filter bar in a sibling
   `View` above the `FlatList`. When filters scroll with the grid, pass a stable
   element as `ListHeaderComponent`. A nested vertical `ScrollView` competes for
   focus, and an inline header component remounts on each page append.

See `components/collections/TVCollectionContent.tsx` for a scrolling filter bar.

## Tab roots leave the focus on the tab bar

A screen that is the root of a tab must not set `hasTVPreferredFocus` on what it renders
when it mounts, on itself or on a row. The prop takes the focus for the whole app, the tab
bar included, as the view enters the window. On tvOS a tab's page enters it the first time
the tab bar lands on the tab, so swiping across the bar dropped the focus into that tab
instead of the next one. Android TV's bar replaces the route on a press, so the page
mounts again on every press that opens the tab, and each one left the bar. The user
expects to keep moving along the bar and swipe down when they choose; the focus engine
then picks the top item.

Home is the one exception, once a session: `useHomeInitialFocus` lets the first Home take
the initial focus, at launch, before the user touches the bar. Later Homes, on Android
TV's presses or after a cache clear remounts it, ask for nothing. Content a page shows
after the user acted inside it (Search's Discover cards), pushed screens and modals keep
their preferred focus, because the user has already left the bar. The learned fact
`.claude/learned-facts/tv-preferred-focus-grabs-on-mount.md` explains why the prop
behaves this way. An opener restored after its own modal closes may take
`hasTVPreferredFocus` in a tab root. It asks only on return from the modal, never on
the tab's mount.

## Completion gated actions stay focusable

Never flip `disabled` on a TV element in the same state change that asks for its
focus, and never disable an element the user must reach to finish a flow. A focus
request whose target is still unfocusable when the commit lands is dropped, and
nothing retries it. Keep the action focusable in every state: dim it, and guard
the press so an early activation shows the validation error instead.

```typescript
// The PIN save button is focusable at every length. The complete PIN alone
// flips its preferred focus, and the press guard rejects a short PIN.
<TVSaveButton
  label={t("save_account.save_button")}
  disabled={pinCode.length !== 4}
  hasTVPreferredFocus={pinCode.length === 4}
  onPress={() => (pinCode.length === 4 ? save() : showError())}
/>
```

Beware `accessibilityState.disabled` on Android: it is not metadata there, it
calls `View.setEnabled(false)` and takes the element out of navigation for real.
Gate it to iOS, where it is annotation only, or drop it. The learned facts
`.claude/learned-facts/tv-disabled-flip-swallows-the-focus-request.md` and
`.claude/learned-facts/accessibility-state-disabled-disables-the-view-on-android.md`
explain both failures.

## Settings rows

A row of a settings page (`components/tv/settings/rows/TVRow.tsx`) never takes
`disabled`. Locked or waiting on another setting, it stays reachable and dimmed, its press
does nothing, and the panel on the left says why.

A row that asks before it acts does so on a page of its own, never through `Alert.alert`:
`useTVConfirm` opens it with the question, what the yes does and what it runs. "Cancel" has
the focus, and closing the page gives it back to the row. `Alert.alert` stays for a
failure, which asks nothing.

A number changes in place with left and right, through `useTVStepKeys`. It listens to the
`left` and `right` presses only: the Apple TV remote names a swipe `swipeLeft` and
`swipeRight`, and a thumb moving down a list is never quite vertical. Both platforms send a
press once, on its release (`eventKeyAction` 1), and a held key as `longLeft` or
`longRight`; `test-utils/tvRemote.ts` sends the same. The page's focus
guide traps both directions, or Android TV's tab bar catches the press. Give a row one
focus stop: a text field is mounted while it is typed in, and no longer.

A list of rows takes its scroll props from `useTVRowsList`. Android TV scrolls a focused row
just into view, flush with the bottom of the screen, whatever `paddingBottom` says: only the
last row gets that room. `fadingEdgeLength` is the distance it keeps for every row.

## Focus guides for non adjacent sections

When focus has to travel between sections that are not geometrically aligned (left
aligned buttons to a horizontal `ScrollView`, say), use `TVFocusGuideView` with
`destinations`:

```typescript
// 1. Track the destination with useState, NOT useRef: a ref never re-renders.
const [firstCardRef, setFirstCardRef] = useState<View | null>(null);

// 2. Place the invisible guide between the two sections.
{firstCardRef && (
  <TVFocusGuideView destinations={[firstCardRef]} style={{ height: 1, width: "100%" }} />
)}

// 3. The target component forwards its ref.
const MyCard = React.forwardRef<View, Props>((props, ref) => (
  <Pressable ref={ref} {...props} />
));

// 4. The state setter is the callback ref of the first item.
{items.map((item, index) => (
  <MyCard ref={index === 0 ? setFirstCardRef : undefined} />
))}
```

When a `TVFocusGuideView` toggles `focusable` at runtime, keep
[`autoFocus` on tvOS](../../.claude/learned-facts/tvfocusguideview-focusable-flip-needs-autofocus-on-tvos.md)
and [verify focus on both TV platforms](testing.md#tv-modal-focus-checklist).

Bidirectional navigation and the rest of the API live in
[tv-focus-guide.md](../tv-focus-guide.md). Reference implementation:
`components/ItemContent.tv.tsx`.

## Parity with mobile

A fix that is not purely visual applies to both phone and TV. When you change playback,
reporting, settings resolution or any other shared behaviour, carry it to the TV surface
in the same PR, and say so in the description.
