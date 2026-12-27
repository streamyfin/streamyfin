// Imported from expo-router's bundled copy, NOT "@react-navigation/*": since
// SDK 58 Expo CLI no longer points those imports at it, so a direct one loads
// a second copy whose contexts the router never provides.
import { useRouter } from "expo-router";
import { NavigationContext } from "expo-router/react-navigation";
import { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { useOfflineMode } from "@/providers/OfflineModeProvider";

/**
 * Drop-in replacement for expo-router's useRouter that automatically
 * preserves offline state across navigation and guards against duplicate
 * screens from rapid taps.
 *
 * - For object-form navigation, automatically adds offline=true when in offline context
 * - For string URLs, passes through unchanged (caller handles offline param)
 * - push() is a no-op while the source screen is not focused, so taps fired
 *   before the pushed screen has rendered (slow devices) can't stack duplicates.
 *   It returns whether the push went through
 *
 * @example
 * import useRouter from "@/hooks/useAppRouter";
 *
 * const router = useRouter();
 * router.push({ pathname: "/items/page", params: { id: item.Id } }); // offline added automatically
 */
export function useAppRouter() {
  const router = useRouter();
  const isOffline = useOfflineMode();

  // Optional: undefined outside expo-router's tree. When present it reflects
  // the focus state of the screen this hook lives in. The root layout and its
  // providers have one too: expo-router renders them inside its own root
  // route, which has no parent and never takes the focus again.
  const navigation = useContext(NavigationContext);
  const onScreen = Boolean(navigation?.getParent?.());

  // Synchronous re-entry guard for TV: a single remote "select" on Android TV
  // can fire onPress more than once within the same JS batch
  // (react-native-tvos#110/#138), BEFORE react-navigation commits the pushed
  // route — so isFocused() still reads true for the duplicate. The ref flips
  // synchronously on the first push and resets when the screen regains focus;
  // in the root route, which never does, once the push has landed.
  const pushInFlightRef = useRef(false);

  useEffect(() => {
    if (!navigation) return;
    return navigation.addListener(onScreen ? "focus" : "state", () => {
      pushInFlightRef.current = false;
    });
  }, [navigation, onScreen]);

  const push = useCallback(
    (href: Parameters<typeof router.push>[0]): boolean => {
      // Rapid-push guard: a push blurs the source screen synchronously in the
      // navigation state (only the native render is slow). Any further push from
      // this screen — duplicate or not — is dropped until focus returns, so taps
      // fired before the pushed screen renders can't stack screens.
      // No navigation context => nothing to guard.
      if (navigation) {
        if (navigation.isFocused?.() === false || pushInFlightRef.current)
          return false;
        pushInFlightRef.current = true;
      }
      try {
        if (typeof href === "string") {
          router.push(href as any);
        } else {
          const callerParams = (href.params ?? {}) as Record<string, unknown>;
          const hasExplicitOffline = "offline" in callerParams;
          router.push({
            ...href,
            params: {
              // Only add offline if caller hasn't explicitly set it
              ...(isOffline && !hasExplicitOffline && { offline: "true" }),
              ...callerParams,
            },
          } as any);
        }
      } catch (e) {
        // A push that throws never blurs the screen, so the focus listener
        // would never reset the guard — release it here to avoid a stuck lock.
        pushInFlightRef.current = false;
        throw e;
      }
      return true;
    },
    [router, isOffline, navigation],
  );

  const replace = useCallback(
    (
      href: Parameters<typeof router.replace>[0],
      options?: Parameters<typeof router.replace>[1],
    ) => {
      if (typeof href === "string") {
        router.replace(href as any, options);
      } else {
        const callerParams = (href.params ?? {}) as Record<string, unknown>;
        const hasExplicitOffline = "offline" in callerParams;
        router.replace(
          {
            ...href,
            params: {
              // Only add offline if caller hasn't explicitly set it
              ...(isOffline && !hasExplicitOffline && { offline: "true" }),
              ...callerParams,
            },
          } as any,
          options,
        );
      }
    },
    [router, isOffline],
  );

  const setParams = useCallback(
    (params: Parameters<typeof router.setParams>[0]) => {
      const callerParams = (params ?? {}) as Record<string, unknown>;
      const hasExplicitOffline = "offline" in callerParams;
      router.setParams({
        // Only add offline if caller hasn't explicitly set it
        ...(isOffline && !hasExplicitOffline && { offline: "true" }),
        ...callerParams,
      });
    },
    [router, isOffline],
  );

  return useMemo(
    () => ({
      ...router,
      push,
      replace,
      setParams,
    }),
    [router, push, replace, setParams],
  );
}

export default useAppRouter;
