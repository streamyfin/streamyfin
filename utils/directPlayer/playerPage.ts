import { router, useFocusEffect, usePreventRemove } from "expo-router";
import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";

/** Stops the page for another one. False once it had stopped already. */
type GiveWay = () => boolean;

/** The player pages that are up, the newest last. */
const playerPages = new Set<GiveWay>();

/**
 * Opens the JS player page on a play another client asked for, whatever screen
 * is up. A film already playing gives way to it, as to the next episode:
 * pushed over it, the new page left it playing underneath.
 */
export const openPlayerPage = (request: PlayRequest) => {
  const href =
    `/(auth)/player/direct-player?${toDirectPlayerQuery(request)}` as any;
  const giveWay = [...playerPages].at(-1);
  if (!giveWay) {
    // Not push: a second play can arrive before the page of the first is up,
    // and takes that page instead of opening one over it.
    router.navigate(href);
  } else if (giveWay()) {
    playerPages.delete(giveWay);
    router.replace(href);
  } else {
    // A stopped page plays nothing more, so it is not one to take. It may be on
    // its way out too, and a replace would then take the screen behind it.
    router.push(href);
  }
};

/**
 * Stops the JS player page before it is removed, whichever way it is left:
 * stop() destroys the decoder, which has to happen before the next screen
 * mounts. Expo Router 58 removed `beforeRemove`, so the removal is held long
 * enough to stop, then let through. Returns whether the page is on its way out.
 */
export const useStopBeforeLeaving = (
  stopRef: RefObject<() => void>,
  isStoppedRef: RefObject<boolean>,
) => {
  const [leaving, setLeaving] = useState(false);
  const allowRemoval = usePreventRemove(!leaving, ({ repeat }) => {
    stopRef.current();
    setLeaving(true);
    repeat();
  });

  // A layout effect: a second play finds the page as soon as it is up.
  useLayoutEffect(() => {
    const giveWay = () => {
      if (isStoppedRef.current) return false;
      stopRef.current();
      setLeaving(true);
      allowRemoval();
      return true;
    };
    playerPages.add(giveWay);
    return () => {
      playerPages.delete(giveWay);
    };
  }, [allowRemoval, stopRef, isStoppedRef]);

  // Stopped under another screen (a TV sheet, Settings), which the next film
  // replaced: this page is still behind it, and nothing to come back to.
  useFocusEffect(
    useCallback(() => {
      if (isStoppedRef.current && router.canGoBack()) router.back();
    }, [isStoppedRef]),
  );

  return leaving;
};
