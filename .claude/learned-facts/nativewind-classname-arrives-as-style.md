# A className On A Component Of Ours Arrives As style

**Date**: 2026-12-29
**Category**: ui
**Key files**: `utils/withClassName.ts`, `utils/classNameUsage.test.ts`

## Detail

NativeWind 5 only styles React Native's own components. A component of ours
takes a `className` because its export is made by `withClassName`, which hands
it the classes as `style` and takes `className` out of its props. Reading
`className` inside gives `undefined`: forward `style`, or spread the props on
the root.

Without `withClassName`, the component does receive `className`, and nothing
styles it. If it spreads its props after a `className` of its own, the caller's
replaces the whole string, even when it is `undefined`: the badge loses its
fill, its size and its rounding.

Following `className` down to the root instead does not work either: an inline
style wins over a class, so the white `Text` sets would cover the caller's color.

## Symptom pattern

Spacing or color passed as `className` to one of the app's own components has
no effect, while the same classes on a `View` work. `utils/classNameUsage.test.ts`
names the file and the line.
