/**
 * The pause rides the player route when the same item reloads (a track or a
 * quality the server streams again): the reload is a new page, which would
 * otherwise play a film its viewer had paused.
 */
const PAUSED_PARAM = "paused";

/** The part of the player route params that carries the pause. */
export type PausedRouteParams = { [PAUSED_PARAM]?: string };

/** What a reload of the same item adds to its route: nothing while it plays. */
export const pausedQuery = (paused: boolean): Record<string, string> =>
  paused ? { [PAUSED_PARAM]: "true" } : {};

/** Whether the route asks for its first stream to open paused. */
export const readPaused = (params: PausedRouteParams): boolean =>
  params[PAUSED_PARAM] === "true";
