import { router } from "expo-router";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";

/** Stops the page for another one. False once it had stopped already. */
type GiveWay = () => boolean;

let playerPage: GiveWay | null = null;

/** Called by the JS player page while it is up. */
export const registerPlayerPage = (giveWay: GiveWay) => {
  playerPage = giveWay;
  return () => {
    if (playerPage === giveWay) playerPage = null;
  };
};

/**
 * Opens the JS player page on a play another client asked for, whatever screen
 * is up. A film already playing gives way to it, as to the next episode:
 * pushed over it, the new page left it playing underneath.
 */
export const openPlayerPage = (request: PlayRequest) => {
  const href =
    `/(auth)/player/direct-player?${toDirectPlayerQuery(request)}` as any;
  const giveWay = playerPage;
  if (!giveWay) {
    // Not push: a second play can arrive before the page of the first is up,
    // and takes that page instead of opening one over it.
    router.navigate(href);
  } else if (giveWay()) {
    playerPage = null;
    router.replace(href);
  } else {
    // A stopped page plays nothing more, so it is not one to take. It may be on
    // its way out too, and a replace would then take the screen behind it.
    router.push(href);
  }
};
