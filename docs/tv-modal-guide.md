# TV Modal Guide

This document explains how to implement modals, bottom sheets, and overlays on Apple TV and Android TV in React Native.

## The Problem

On TV platforms, modals have unique challenges:
- The hardware back button must work correctly to dismiss modals
- Focus management must be handled explicitly
- React Native's `Modal` component breaks the TV focus chain
- Overlay/absolute-positioned modals don't handle back button correctly

## Navigation-Based Modal Pattern (Recommended)

For modals that need proper back button support, use the **navigation-based modal pattern**. This leverages Expo Router's stack navigation with transparent modal presentation.

### Architecture

```
┌─────────────────────────────────────┐
│  1. Jotai Atom (state)              │
│     Stores modal data/params        │
├─────────────────────────────────────┤
│  2. Hook (trigger)                  │
│     Sets atom + calls router.push() │
├─────────────────────────────────────┤
│  3. Page File (UI)                  │
│     Reads atom, renders modal       │
│     Clears atom on unmount          │
├─────────────────────────────────────┤
│  4. Stack.Screen (config)           │
│     presentation: transparentModal  │
│     animation: fade                 │
└─────────────────────────────────────┘
```

### Step 1: Create the Atom

Create a Jotai atom to store the modal state/data:

```typescript
// utils/atoms/tvExampleModal.ts
import { atom } from "jotai";

export interface TVExampleModalData {
  itemId: string;
  title: string;
  // ... other data the modal needs
}

export const tvExampleModalAtom = atom<TVExampleModalData | null>(null);
```

### Step 2: Create the Hook

Create a hook that sets the atom and navigates to the modal:

```typescript
// hooks/useTVExampleModal.ts
import { useSetAtom } from "jotai";
import useRouter from "@/hooks/useAppRouter";
import { tvExampleModalAtom, TVExampleModalData } from "@/utils/atoms/tvExampleModal";
import { armPressedOpener } from "@/utils/tvModalOpener";

export const useTVExampleModal = () => {
  const router = useRouter();
  const setModalData = useSetAtom(tvExampleModalAtom);

  const openModal = (data: TVExampleModalData) => {
    setModalData(data);
    // Arms the control whose press is running, so closing the modal hands the
    // focus back to it.
    armPressedOpener();
    router.push("/tv-example-modal");
  };

  return { openModal };
};
```

### Step 3: Create the Modal Page

Create a page file that reads the atom and renders the modal UI:

```typescript
// app/(auth)/tv-example-modal.tsx
import { useEffect, useRef } from "react";
import { View, Pressable, Text } from "react-native";
import { useAtom } from "jotai";
import { BlurView } from "expo-blur";
import useRouter from "@/hooks/useAppRouter";
import { tvExampleModalAtom } from "@/utils/atoms/tvExampleModal";
import { createSubmission } from "@/utils/submission";

export default function TVExampleModal() {
  const router = useRouter();
  const [modalData, setModalData] = useAtom(tvExampleModalAtom);
  // Android TV can deliver one remote select twice in the same JS batch:
  // close once, or the second router.back() pops the screen under the modal.
  const submission = useRef(createSubmission()).current;

  // Clear atom on unmount
  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
      setModalData(null);
    };
  }, [setModalData, submission]);

  const close = () => {
    if (!submission.dismiss()) return;
    setModalData(null);
    router.back();
  };

  // Opened without data, or closing: close() clears the atom before
  // router.back(), so a back here would pop the screen under the modal too.
  if (!modalData) return null;

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      {/* Background overlay */}
      <Pressable
        style={{
          position: "absolute",
          top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: "rgba(0, 0, 0, 0.7)",
        }}
        onPress={close}
      />

      {/* Modal content */}
      <BlurView
        intensity={80}
        tint="dark"
        style={{
          padding: 32,
          borderRadius: 16,
          minWidth: 400,
        }}
      >
        <Text style={{ color: "#fff", fontSize: 24 }}>
          {modalData.title}
        </Text>
        {/* Modal content here */}

        <Pressable
          onPress={close}
          hasTVPreferredFocus
          style={({ focused }) => ({
            marginTop: 24,
            padding: 16,
            borderRadius: 8,
            backgroundColor: focused ? "#fff" : "rgba(255,255,255,0.1)",
          })}
        >
          {({ focused }) => (
            <Text style={{ color: focused ? "#000" : "#fff" }}>
              Close
            </Text>
          )}
        </Pressable>
      </BlurView>
    </View>
  );
}
```

### Step 4: Add Stack.Screen Configuration

Add the modal route to `app/_layout.tsx`:

```typescript
// In app/_layout.tsx, inside your Stack navigator
<Stack.Screen
  name="(auth)/tv-example-modal"
  options={{
    presentation: "transparentModal",
    animation: "fade",
    headerShown: false,
  }}
/>
```

A screen shown before sign-in cannot open a route of `(auth)`: with no user, the guard
(`redirectForAuth`) replaces it with a new sign-in page, and what was typed is lost. Such a
modal needs a route outside `(auth)`, as `tv-account-select-modal` has. `useTVOptionModal`
serves both sides: signed out, it opens the same sheet at `/tv-login-option-modal`.

### Usage

```typescript
// In any component
import { useTVModalOpener } from "@/hooks/useTVModalOpener";
import { useTVExampleModal } from "@/hooks/useTVExampleModal";

const MyComponent = () => {
  const { openModal } = useTVExampleModal();
  const opener = useTVModalOpener({
    onPress: () => openModal({ itemId: "123", title: "Example" }),
  });

  return (
    <Pressable
      ref={opener.ref}
      hasTVPreferredFocus={opener.hasTVPreferredFocus}
      onPress={opener.onPress}
    >
      <Text>Open Modal</Text>
    </Pressable>
  );
};
```

### Reference Implementation

See `useTVRequestModal` + `app/(auth)/tv-request-modal.tsx` for a complete modal page. The hook arms the opener when a press handler wrapped by `useTVModalOpener` calls `showRequestModal` synchronously. For the opener side, see `useTVOptionModal` + `components/tv/TVOptionButton.tsx`.

---

## Bottom Sheet Pattern (Inline Overlays)

For simpler overlays that don't need back button navigation (like option selectors), use an **inline absolute-positioned overlay**. This pattern is ideal for:
- Dropdown selectors
- Quick action menus
- Option pickers

### Key Principles

1. **Use absolute positioning instead of Modal** - React Native's `Modal` breaks the TV focus chain
2. **Horizontal ScrollView for options** - Natural for TV remotes (left/right D-pad)
3. **Disable background focus** - Prevent focus flickering between overlay and background

### Implementation

```typescript
import { useState } from "react";
import { View, ScrollView, Pressable, Text } from "react-native";
import { BlurView } from "expo-blur";

const TVOptionSelector: React.FC<{
  options: { label: string; value: string }[];
  selectedValue: string;
  onSelect: (value: string) => void;
  isOpen: boolean;
  onClose: () => void;
}> = ({ options, selectedValue, onSelect, isOpen, onClose }) => {
  if (!isOpen) return null;

  const selectedIndex = options.findIndex(o => o.value === selectedValue);

  return (
    <View
      style={{
        position: "absolute",
        top: 0, left: 0, right: 0, bottom: 0,
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        justifyContent: "flex-end",
        zIndex: 1000,
      }}
    >
      <BlurView
        intensity={80}
        tint="dark"
        style={{
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          paddingVertical: 32,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ overflow: "visible" }}
          contentContainerStyle={{
            paddingHorizontal: 48,
            paddingVertical: 10,
            gap: 12,
          }}
        >
          {options.map((option, index) => (
            <TVOptionCard
              key={option.value}
              label={option.label}
              isSelected={option.value === selectedValue}
              hasTVPreferredFocus={index === selectedIndex}
              onPress={() => {
                onSelect(option.value);
                onClose();
              }}
            />
          ))}
        </ScrollView>
      </BlurView>
    </View>
  );
};
```

### Option Card Component

```typescript
import { useState, useRef, useEffect } from "react";
import { Pressable, Text, Animated } from "react-native";

const TVOptionCard: React.FC<{
  label: string;
  isSelected: boolean;
  hasTVPreferredFocus?: boolean;
  onPress: () => void;
}> = ({ label, isSelected, hasTVPreferredFocus, onPress }) => {
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const animateTo = (toValue: number) => {
    Animated.spring(scale, {
      toValue,
      useNativeDriver: true,
      tension: 50,
      friction: 7,
    }).start();
  };

  return (
    <Pressable
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
        animateTo(1.05);
      }}
      onBlur={() => {
        setFocused(false);
        animateTo(1);
      }}
      hasTVPreferredFocus={hasTVPreferredFocus}
    >
      <Animated.View
        style={{
          transform: [{ scale }],
          backgroundColor: focused ? "#fff" : "rgba(255,255,255,0.08)",
          paddingHorizontal: 24,
          paddingVertical: 16,
          borderRadius: 12,
          borderWidth: isSelected ? 2 : 0,
          borderColor: "#fff",
        }}
      >
        <Text style={{ color: focused ? "#000" : "#fff", fontSize: 18 }}>
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};
```

### Reference Implementation

See `TVOptionSelector` and `TVOptionCard` in `components/ItemContent.tv.tsx`.

---

## Focus Management for Overlays

**CRITICAL**: When displaying overlays on TV, you must explicitly disable focus on all background elements. Without this, the TV focus engine will rapidly switch between overlay and background elements, causing a focus loop.

### Solution

Add a `disabled` prop to every focusable component and pass `disabled={isModalOpen}` when an overlay is visible:

```typescript
// 1. Track modal state
const [openModal, setOpenModal] = useState<ModalType | null>(null);
const isModalOpen = openModal !== null;

// 2. Each focusable component accepts disabled prop, and forwards a ref to
// its pressable so the screen can give it the focus back
const TVFocusableButton = React.forwardRef<
  ViewInstance,
  { onPress: () => void; disabled?: boolean }
>(({ onPress, disabled }, ref) => (
  <Pressable ref={ref} onPress={onPress} disabled={disabled} focusable={!disabled}>
    {/* content */}
  </Pressable>
));

// 3. Pass disabled to all background components when modal is open
const openerRef = useRef<ViewInstance>(null);
<TVFocusableButton
  ref={openerRef}
  onPress={() => setOpenModal("subtitles")}
  disabled={isModalOpen}
/>

// 4. When the overlay closes, hand the focus back to what opened it: the
// overlay took the focus with it. An inline overlay pops no route, so the
// screen never refocuses. Call requestTVFocus when the overlay closes.
const wasOpen = useRef(false);
useEffect(() => {
  if (wasOpen.current && !isModalOpen) requestTVFocus(openerRef.current);
  wasOpen.current = isModalOpen;
}, [isModalOpen]);
```

### Reference Implementation

On Android TV, `tv-user-switch-modal.tsx` keeps PIN and password entry in the picker
route, and back returns to the cards before closing the route. On tvOS the Menu press never
reaches JavaScript inside a modal route and pops it natively in one press, so the step
is [a route of its own](#stepping-back-on-apple-tv) there, `tv-user-switch-entry-modal.tsx`.
A switch closes both routes with `router.dismiss(2)`: it leaves a user signed in, so
`useTVSheetEndsWithSession` does not run. Neither a PIN nor a password goes into an atom
or a route parameter.

While the picker is open, `TVAccountPage` blocks background focus with
`TVFocusGuideView`. Keep `autoFocus` on the guide on tvOS. Setting `focusable={false}`
installs a native guide that can survive dismissal when the layout stays the same.
Without `autoFocus`, restoring `focusable` leaves that guide nonselectable and blocks
Select and directional navigation throughout the page.

The JS close handler clears the atom before the pop. On tvOS Menu, unmount clears
it instead. The page waits for both a cleared atom and navigation focus before
handing focus back to the Switch user row. Android TV also waits
`TVSheetTiming.focusReturnDelayMs`, for the route to leave the screen. The row
stays reachable, greyed, once "Forgot PIN?" has left nobody to switch to.

---

## Focus Trapping

For modals that should trap focus (prevent navigation outside the modal), use `TVFocusGuideView` with trap props:

```typescript
import { TVFocusGuideView } from "react-native";

<TVFocusGuideView
  trapFocusUp
  trapFocusDown
  trapFocusLeft
  trapFocusRight
>
  {/* Modal content - focus cannot escape */}
</TVFocusGuideView>
```

**Warning**: Don't use `autoFocus` on focus guide wrappers when you also have bidirectional focus guides - it can interfere with navigation.
This warning applies to wrappers containing bidirectional guides, while a guide that
toggles `focusable` at runtime [still needs `autoFocus` on tvOS](../.claude/learned-facts/tvfocusguideview-focusable-flip-needs-autofocus-on-tvos.md).

---

## Stepping Back on Apple TV

Menu closes the top modal route on tvOS and never reaches JavaScript, so a modal that
swaps its content in place (groups, then the options of one) closes whole. Give the
second step a route of its own, pushed over the first with `router.push()`:

- Menu closes the top route alone, and the focus returns to the card that opened it.
- Keep that card as the lower route's preferred focus while the upper one is open.
- To open the upper route on a card other than the first, make that card the only
  `focusable` one until it has the focus. `hasTVPreferredFocus` and `requestTVFocus`
  do nothing inside a modal route on tvOS.
- Open the list scrolled so that card is in the window: `initialScrollIndex` on a
  `FlatList`, `contentOffset` on a `ScrollView`. Outside it, nothing gets the focus.
- Draw the dimmed backdrop in the lower route only.
- When the session ends, the redirect replaces the top route only. The upper route pops
  the lower one with `useTVSheetEndsWithSession`.

A list of single choices needs no route of its own: call `useTVOptionModal` with `over`
set to the route of the sheet it opens from, as `tv-request-modal.tsx` does. The shared
list then follows every rule above. Sets with several picks have to stay open and live,
so the library sheet keeps `tv-library-list-modal.tsx`.

On Android TV, Back does reach JavaScript, and a closed modal route leaves nothing
focused: the library and request sheets keep their lists in place there, and the user
switch sheet its PIN and password. Do not use `usePreventRemove`
to hold a modal route on tvOS: the screen goes away anyway. See
`.claude/learned-facts/tvos-menu-never-reaches-js-in-modal-routes.md`.

### Reference Implementation

See `app/(auth)/tv-library-sheet-modal.tsx` and `app/(auth)/tv-library-list-modal.tsx`.

---

## Common Mistakes

| Mistake | Result | Fix |
|---------|--------|-----|
| Using React Native `Modal` | Focus chain breaks | Use navigation-based or absolute positioning |
| Overlay without disabling background focus | Focus flickering loop | Add `disabled` prop to all background focusables |
| No `hasTVPreferredFocus` in modal | Focus stuck on background | Set preferred focus on first modal element |
| Missing `presentation: "transparentModal"` | Modal not transparent | Add to Stack.Screen options |
| Not clearing atom on unmount | Stale data on reopen | Clear in useEffect cleanup |
| Opening a modal route from a control that does not restore its focus | Android TV leaves the focus on the tab bar or nowhere after Back | Use `useTVModalOpener`, or call `armFocusRestore` before a push made after an `await` |
| Closing from a press handler without a guard | One remote select can fire twice on Android TV and pop the screen under the modal as well | Close through `createSubmission` (`utils/submission.ts`): `if (!submission.dismiss()) return;`, as in Step 3 |

---

## When to Use Which Pattern

| Scenario | Pattern |
|----------|---------|
| Full-screen modal with back button | Navigation-based modal |
| Confirmation dialogs | Navigation-based modal |
| Option selectors / dropdowns | Bottom sheet (inline) |
| Quick action menus | Bottom sheet (inline) |
| Complex forms | Navigation-based modal |
