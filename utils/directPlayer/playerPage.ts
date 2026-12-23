import {
  router,
  useFocusEffect,
  unstable_useIsNavigating as useIsNavigating,
  useNavigation,
  usePreventRemove,
} from "expo-router";
import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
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
  const giveWay = [...playerPages].at(-1);
  if (!giveWay || giveWay === pushedOver) {
    // Not push: a second play can arrive before the page of the first is up,
    // and takes that page instead of opening one over it.
    router.navigate(href);
  } else if (giveWay()) {
    playerPages.delete(giveWay);
    // A stopped page can be under this one: the new page is on its way over it.
    pushedOver = [...playerPages].at(-1);
    router.replace(href);
  } else {
    // A stopped page plays nothing more, so it is not one to take. It may be on
    // its way out too, and a replace would then take the screen behind it.
    pushedOver = giveWay;
    router.push(href);
  }
};

/**
 * Stops the JS player page before it is removed, whichever way it is left:
 * stop() destroys the decoder, which has to happen before the next screen
 * mounts. Expo Router 58 removed `beforeRemove`, so the removal is held long
 * enough to stop, then let through.
 */
export const useStopBeforeLeaving = (
  stopRef: RefObject<() => void>,
  isStoppedRef: RefObject<boolean>,
) => {
  const navigation = useNavigation();
  const [leaving, setLeaving] = useState(false);
  const allowRemoval = usePreventRemove(!leaving, ({ data, repeat }) => {
    stopRef.current();
    setLeaving(true);
    // Going back closes the page on top, and a play that came in since put its
    // own there, or is about to: this one stays under it, and leaves when it is
    // back on screen.
    const covered = pushedOver === giveWay || !navigation.isFocused();
    if (data.action.type === "GO_BACK" && covered) return;
    // The next episode replaces the page. A play that comes in before the
    // episode is up takes its page: pushed over this one, it would leave the
    // episode playing underneath.
    if (data.action.type === "REPLACE") playerPages.delete(giveWay);
    repeat();
  });

  const giveWay = useCallback(() => {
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

  // Stopped under another screen (a TV sheet, Settings), which the next film
  // replaced: this page is still behind it, and nothing to come back to. It may
  // have to stay up all the same, so it is listed again: a stopped page.
  useFocusEffect(
    useCallback(() => {
      if (!isStoppedRef.current) return;
      playerPages.add(giveWay);
      if (router.canGoBack()) router.back();
    }, [isStoppedRef, giveWay]),
  );
};
