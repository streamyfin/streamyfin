/**
 * The subtitle delay rides the player route, in seconds, when the same item
 * reloads (a track or a quality the server streams again): the native player
 * keeps it across such a reload, and only another item starts at 0.
 */
const SUBTITLE_DELAY_PARAM = "subtitleDelay";

/** The part of the player route params that carries the delay. */
export type SubtitleDelayRouteParams = { [SUBTITLE_DELAY_PARAM]?: string };

/** What a reload of the same item adds to its route: nothing at no delay. */
export const subtitleDelayQuery = (seconds: number): Record<string, string> =>
  seconds ? { [SUBTITLE_DELAY_PARAM]: String(seconds) } : {};

/** The delay a route carries, 0 when it names none or nothing readable. */
export const readSubtitleDelay = (params: SubtitleDelayRouteParams): number => {
  const seconds = Number(params[SUBTITLE_DELAY_PARAM]);
  return Number.isFinite(seconds) ? seconds : 0;
};
