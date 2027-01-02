import { createContext, useEffect } from "react";

/**
 * What the screens under test navigate with. `useAppRouter` wraps this one, so
 * a scenario can assert where a press would have gone:
 * `expect(router.push).toHaveBeenCalledWith(...)`.
 */
export const router = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  navigate: jest.fn(),
  setParams: jest.fn(),
  dismiss: jest.fn(),
  canGoBack: () => false,
};

// Stable across renders, as the real navigator object is: a hook that puts
// `useNavigation()` in a callback's deps would loop on a fresh one each time.
export const navigation = {
  setOptions: (_options: { headerRight?: unknown }) => {},
  addListener: () => () => {},
  getState: () => ({ routes: [] }),
  reset: () => {},
};

/**
 * An `expo-router` module double for perf scenarios: a screen rendered on its
 * own, with no navigator above it. A spec that needs route params spreads it
 * and overrides `useLocalSearchParams`.
 */
export const expoRouterModule = {
  useRouter: () => router,
  useSegments: () => ["(auth)", "(tabs)"],
  useNavigation: () => navigation,
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  useIsFocused: () => true,
  useFocusEffect: (callback: () => undefined | (() => void)) => {
    useEffect(() => callback?.(), [callback]);
  },
};

/** `expo-router/react-navigation`, with no navigator, so no navigation context. */
export const reactNavigationModule = {
  NavigationContext: createContext(undefined),
  HeaderHeightContext: createContext(undefined),
  useHeaderHeight: () => 64,
  useNavigationState: <T>(select: (state: { routes: never[] }) => T) =>
    select({ routes: [] }),
  useStateForPath: () => undefined,
};
