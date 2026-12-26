# accessibilityState.disabled Disables the View for Real on Android

**Date**: 2026-12-15
**Category**: ui
**Key files**: `node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/uimanager/BaseViewManager.java`,
`components/login/TVSaveAccountModal.tsx`

## Detail

On Android, `accessibilityState={{ disabled: true }}` is not metadata.
`BaseViewManager.setAccessibilityState` reads the key and calls
`view.setEnabled(false)` on the native view itself: it leaves the focus order
and stops taking presses. Passing `disabled: false` is harmless, since that
only calls `setEnabled(true)`. The harm is in ever passing true for an element
the user must reach, or in toggling it. tvOS does not do this. There the state
is annotation only, the a11y tree shows the element as disabled, and the focus
engine keeps treating it as focusable.

On a phone the cost is small, since a dimmed control is mostly decoration. On
TV it removes the element from navigation entirely, which silently breaks the
dimmed but focusable pattern from `docs/conventions/tv.md`. When an element
must stay focusable on Android TV, gate the state to iOS or drop it:

```typescript
accessibilityState={Platform.OS === "ios" ? { disabled } : undefined}
```

## Symptom pattern

An element that should stay focusable cannot be reached by remote navigation
on Android TV while a state is incomplete, and a focus request targeting it
never lands. The a11y tree shows it as disabled even though no `disabled` prop
was passed anywhere.
