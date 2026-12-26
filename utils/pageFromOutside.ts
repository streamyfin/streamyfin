import { PLAYER_PAGE_LEAVE_WAIT_MS } from "@/constants/Playback";

/**
 * A player making room for a page opened from outside the app, by a link or a
 * notification. True when the player is itself a page, which the router has to
 * take out before the new one goes in.
 */
type GiveWay = () => boolean;

/** The players there are, each with who waits for it to be gone. */
const players = new Map<GiveWay, (() => void)[]>();

/** Registers a player. The answer takes it off again: call it on unmount only. */
export const onPageFromOutside = (giveWay: GiveWay) => {
  players.set(giveWay, []);
  return () => {
    const waiting = players.get(giveWay);
    players.delete(giveWay);
    for (const goOn of waiting ?? []) goOn();
  };
};

/**
 * Tells the players that such a page is about to open, or it would open under
 * the film. Null when it can open right away; otherwise a player page has to be
 * left first, and the promise says when it is gone, or that it took too long.
 */
export const announcePageFromOutside = (): Promise<void> | null => {
  const leaving = [...players].filter(([giveWay]) => giveWay());
  if (!leaving.length) return null;

  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, PLAYER_PAGE_LEAVE_WAIT_MS);
    const gone = leaving.map(
      ([, waiting]) => new Promise<void>((goOn) => waiting.push(goOn)),
    );
    void Promise.all(gone).then(() => {
      clearTimeout(timeout);
      resolve();
    });
  });
};
