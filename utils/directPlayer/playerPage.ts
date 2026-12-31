import {
  type NativeStackNavigationProp,
  router,
  useFocusEffect,
  useIsFocused,
  unstable_useIsNavigating as useIsNavigating,
  useNavigation,
  usePreventRemove,
} from "expo-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";

/** Stops the page for another one. False once it had stopped already. */
type GiveWay = () => boolean;

/** The player pages that are up, the newest last. */
const playerPages = new Set<GiveWay>();

/** The stopped page a new one is on its way over. */
let pushedOver: GiveWay | undefined;

/**
 * Opens the JS player page on a play another client asked for, whatever screen
 * is up. A film already playing gives way to it, as to the next episode:
 * pushed over it, the new page left it playing underneath.
 */
export const openPlayerPage = (request: PlayRequest) => {
  const href =
    `/(auth)/player/direct-player?${toDirectPlayerQuery(request)}` as any;
  const pagesUnder = [...playerPages];
  const giveWay = pagesUnder.pop();
  if (!giveWay || giveWay === pushedOver) {
    // Not push: a second play can arrive before the page of the first is up,
    // and takes that page instead of opening one over it.
    router.navigate(href);
    return;
  }
  const wasPlaying = giveWay();
  // Pages can be under this one, stopped or still playing under a film chosen in
  // Settings: they stop too.
  for (const stopUnder of pagesUnder) stopUnder();
  if (wasPlaying) {
    playerPages.delete(giveWay);
    // The new page is on its way over the next one down, if any.
    pushedOver = pagesUnder.at(-1);
    router.replace(href);
  } else {
    // A stopped page plays nothing more, so it is not one to take. It may be on
    // its way out too, and a replace would then take the screen behind it.
    pushedOver = giveWay;
    router.push(href);
  }
};

/**
 * True for a removal nobody asked for. The turn to landscape can interrupt the
 * opening of the page on an iPhone: UIKit takes the page off, and
 * react-native-screens puts it back but still has the router pop it.
 *
 * Only the opening counts: a pop from the native stack that comes later goes
 * through like any other removal. The tests cover one from the menu of a held
 * back button, on a screen over the film; no device run has. Apple TV keeps its
 * Menu button even as the page opens.
 */
const useIsInterruptedOpening = () => {
  // The player's own screen, not the page in the stack inside it: from the
  // second film on, react-native-screens reuses that stack, which says its page
  // is there as soon as the opening starts.
  const player =
    useNavigation().getParent<
      NativeStackNavigationProp<Record<string, undefined>>
    >();
  // False until an opening starts: the next episode comes up in a player that
  // is open already.
  const isOpeningRef = useRef(false);
  const isInterruptedRef = useRef(false);
  useLayoutEffect(() => {
    // Read as the player starts to go, not when the pop comes: it is back on
    // screen by then on a held up JS thread.
    const offStart = player?.addListener("transitionStart", ({ data }) => {
      if (data.closing) isInterruptedRef.current = isOpeningRef.current;
      else isOpeningRef.current = true;
    });
    const offEnd = player?.addListener("transitionEnd", ({ data }) => {
      if (!data.closing) isOpeningRef.current = false;
    });
    return () => {
      offStart?.();
      offEnd?.();
    };
  }, [player]);
  // Only the native stack names the page it pops.
  return (action: { type: string; source?: string }) =>
    Platform.OS === "ios" &&
    !Platform.isTV &&
    action.type === "POP" &&
    action.source !== undefined &&
    isInterruptedRef.current;
};

/**
 * Stops the JS player page before it is removed, whichever way it is left:
 * stop() destroys the decoder, which has to happen before the next screen
 * mounts. Expo Router 58 removed `beforeRemove`, so the removal is held long
 * enough to stop, then let through.
 *
 * True while the page is stopped under a film that came in.
 * It must not answer the remote there, nor go on to its next episode: both would
 * act on that film.
 */
export const useStopBeforeLeaving = (
  stopRef: RefObject<() => void>,
  isStoppedRef: RefObject<boolean>,
) => {
  const navigation = useNavigation();
  const isFocused = useIsFocused();
  const [leaving, setLeaving] = useState(false);
  const [covered, setCovered] = useState(false);
  /** The page did not leave, for one that was on its way over it. */
  const stayedRef = useRef(false);
  /**
   * True while the effects of the commit that held a removal run. The router
   * hands it over in a layout effect, so they find the page stopped already: a
   * Back from there would close the page that replaces this one.
   */
  const heldRef = useRef(false);
  useLayoutEffect(() => {
    heldRef.current = false;
  });
  const isInterruptedOpening = useIsInterruptedOpening();
  const allowRemoval = usePreventRemove(!leaving, ({ data, repeat }) => {
    if (isInterruptedOpening(data.action)) return;
    heldRef.current = true;
    // Once only: stopping writes the position to the page on top, which is
    // already the next film's when a remote Stop came first.
    if (!isStoppedRef.current) stopRef.current();
    setLeaving(true);
    // Going back closes the page on top, and a play that came in since put its
    // own there, or is about to: this one stays under it, and leaves when it is
    // back on screen.
    const isCovered = pushedOver === giveWay || !navigation.isFocused();
    if (data.action.type === "GO_BACK" && isCovered) {
      setCovered(true);
      stayedRef.current = true;
      return;
    }
    // The next episode replaces the page. A play that comes in before the
    // episode is up takes its page: pushed over this one, it would leave the
    // episode playing underneath.
    if (data.action.type === "REPLACE") playerPages.delete(giveWay);
    repeat();
  });

  const giveWay = useCallback(() => {
    // Under another screen, or stopped already, the page stays under the film.
    setCovered(true);
    if (isStoppedRef.current) return false;
    stopRef.current();
    setLeaving(true);
    allowRemoval();
    return true;
  }, [allowRemoval, stopRef, isStoppedRef]);

  // A layout effect: a second play finds the page as soon as it is up.
  useLayoutEffect(() => {
    playerPages.add(giveWay);
    return () => {
      playerPages.delete(giveWay);
    };
  }, [giveWay]);

  // Once the router is done, the new page is up, or never will be: this one may
  // be back on screen, and is still not one to take. A layout effect, so that no
  // play comes in between.
  const navigating = useIsNavigating();
  useLayoutEffect(() => {
    if (!navigating) pushedOver = undefined;
  }, [navigating]);

  // The page it stayed for can be gone before it is up, with a Back sent right
  // after the play: this one was never covered, so no focus sends it back.
  useEffect(() => {
    if (navigating || (heldRef.current && isFocused)) return;
    if (stayedRef.current && isFocused && router.canGoBack()) router.back();
    stayedRef.current = false;
  }, [navigating, isFocused]);

  // Stopped under another screen (a TV sheet, Settings), which the next film
  // replaced: this page is still behind it, and nothing to come back to. It may
  // have to stay up all the same, so it is listed again: a stopped page.
  useFocusEffect(
    useCallback(() => {
      if (!isStoppedRef.current || heldRef.current) return;
      playerPages.add(giveWay);
      if (router.canGoBack()) router.back();
    }, [isStoppedRef, giveWay]),
  );

  return covered && !isFocused;
};
