# The NativeWind Engine Reads Expo's Copy Of lightningcss

**Date**: 2026-12-29
**Category**: tooling
**Key files**: `package.json` (`overrides`), `metro.config.js`

## Detail

`react-native-css` 4.0.0-rc.1 loads `lightningcss` from the folder of
`@expo/metro-config`, not from its own. It cannot read what 1.33.0 returns, and
the bundle stops on `global.css`:

```text
failed to deserialize; expected an object-like struct named Specifier
```

The override in `package.json` gives `@expo/metro-config` 1.30.1, the lowest
version it accepts. It is limited to that package: Tailwind pins 1.33.0 for
itself, and a global override would lower that one too.

Which copy is loaded:

```bash
node -e 'const d=require.resolve("@expo/metro-config/package.json").replace("/package.json","");const p=require.resolve("lightningcss/package.json",{paths:[d]});console.log(p,require(p).version)'
```

`bun install` can leave an old nested copy behind when the version changes.
Delete `node_modules/@expo/metro-config/node_modules/lightningcss` and install
again.

## When to remove it

4.0.0-rc.2 compiles with 1.33.0. Once `nativewind` asks for that engine or a
later one, remove the override and run an export for iOS and Android.
