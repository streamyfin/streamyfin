# Styling

NativeWind 5 with Tailwind 4. `global.css` holds the theme, and `react-native-css`
is the engine that turns the compiled sheet into React Native styles.

## Where a className goes

- On a component of `react-native-css/components`: `View`, `Text`, `Pressable`,
  `ScrollView` and the others the engine wraps. `Animated.View` and `Modal` are not among
  them. The ones of `react-native` ignore it, and are the ones to take in a file that
  writes no `className`: the wrapper costs each element, and a slow TV shows it.
- On a component of ours whose export is made by `withClassName` from
  `@/utils/withClassName`. The classes reach it as `style`, so forward `style`, or spread
  the props on the root. `Text` alone picks the engine itself, which saves a layer
  around each one.
- Never on a third-party component. Give it a `style`.

Anywhere else a class does nothing, and nothing says so. `utils/classNameUsage.test.ts`
fails on such a place, names the file and says what to change.

## Writing classes

- Two classes that set the same property do not go together. The order in the string does
  not count, the order of the sheet does: pick one with a ternary.
- An inline `style` wins over a class on the same element.
- A specific edge wins over a general one, whatever the order: a caller's `p-0` does not
  undo a `paddingHorizontal` of the component. Write `px-0`.
- No `space-*` nor `divide-*`. They style the children, which the engine cannot do. Use
  `gap-*`, and a border on each row.
- `gap-*` skips a child that renders nothing. If the space must stay, put a margin on what
  comes next.
- A class is only compiled when its whole name is written in `app/` or `components/`. A
  name put together from pieces, `bg-${color}-500`, has no rule. The same test reports it.
- No `tv:` variant: it never matches here. Use `Platform.isTV`.
- `withClassName` drops a prop whose value is `{}`, a `Set`, a `Map` or a `Date`, because
  the engine does. Pass it inside an array or another object.

## The theme

`global.css` holds the palette of `constants/Colors.ts`, which new code takes its colors
from, see [colors.md](colors.md).

It also pins what the app looked like before Tailwind 4: 1 rem is 16, and each Tailwind
color still in use has its hex value. A shade that is not listed there takes Tailwind 4's
own, which differs a little.

## In tests

Jest does not compile `global.css`, and gives the bare components of `react-native` for
`react-native-css/components`. Check their `className` prop. When the style itself matters, for a component made by `withClassName`,
register the rule with `registerCSS` from `@/test-utils/registerCSS`.

## Moving to another version

Renovate opens one pull request for `nativewind` and `tailwindcss`. In it:

1. Set `react-native-css` to the exact version `nativewind` asks for, and
   `@tailwindcss/postcss` to the version of `tailwindcss`. `utils/stylingPackages.test.ts`
   fails until it is done, and says why the engine is one version ahead today.
2. Read the engine's changelog, compare the compiled classes before and after, and look at
   the app on a phone and on a TV. A release candidate has changed rules before.
3. Keep `globalClassNamePolyfill: false` in `metro.config.js`. Without it the engine wraps
   every component of `react-native`, with or without a class: rc.1 made each page 130 to
   220 ms later on a real TV, and hid what only react-native-tvos exports.
