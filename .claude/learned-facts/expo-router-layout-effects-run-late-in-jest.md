# expo-router Runs Its Layout Effects Late in Jest

**Date**: 2026-12-26
**Category**: build-and-tooling
**Key files**: `utils/directPlayer/playerPage.ts`, `utils/directPlayer/playerPage.test.tsx`, `node_modules/expo-router/build/react-navigation/core/useClientLayoutEffect.js`

## Detail

expo-router 58 uses `useLayoutEffect` only when `document` exists or `navigator.product` is `"ReactNative"`, and `useEffect` otherwise. Jest runs in Node, where `navigator` has no `product`, so a spec that loads the real router (`expo-router/build/index`) gets `useEffect`.

That changes the order of the router's own events. When a TV sheet closes and the player is replaced in the same commit, a device calls the `usePreventRemove` callback first and sends the `focus` event after. In Jest the focus came first. The player page goes back when it takes the focus already stopped, so choosing a quality on Android TV closed the player, while the spec of that hook passed.

A spec about removals, focus or their order sets the product before it loads the router:

```typescript
jest.mock("expo-router", () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { product: "ReactNative" },
  });
  return jest.requireActual("expo-router/build/index");
});
```

Define it on `globalThis` rather than on the existing `navigator`, which belongs to Node and is shared by the specs of a worker.
