import type { SessionInfoDto } from "@jellyfin/sdk/lib/generated-client/models";
import { playOn } from "@/services/playOn";
import type { makeApi } from "./jellyfinApi";

/**
 * The Play On device "playon:tablet" for a spec of a screen or a helper that asks the app's own controller
 * (`services/playOn`), which runs for real on top of the `makeApi()` double: `listed.session` is what the server lists
 * for the device, changed by the spec as it plays on.
 */
export const listed: { session: SessionInfoDto | null } = { session: null };

const TICKS_PER_SECOND = 10_000_000;

/** The device's session as it plays `item` at `positionSec`. */
export const tabletPlays = (
  item: SessionInfoDto["NowPlayingItem"],
  positionSec: number,
  state: SessionInfoDto["PlayState"] = {},
): SessionInfoDto => ({
  Id: "session-tablet",
  DeviceId: "tablet",
  DeviceName: "Kitchen Tablet",
  NowPlayingItem: item,
  PlayState: { PositionTicks: positionSec * TICKS_PER_SECOND, ...state },
});

/**
 * Signs the controller in and puts it on the device, which the spec's Cast double has as its target already
 * (`playOnDoubleTarget()`); `letGoOfTablet` in `afterEach` stops its timer.
 */
export const controlTablet = async (
  api: ReturnType<typeof makeApi>,
  session: SessionInfoDto,
): Promise<void> => {
  listed.session = session;
  api.mock
    .onGet(/\/Sessions/)
    .reply(() => [200, listed.session ? [listed.session] : []]);
  api.mock.onPost(/\/Sessions\//).reply(204);
  playOn.configure({
    api,
    userId: "user-1",
    serverId: "server-1",
    userName: null,
  });
  playOn.followTarget();
  await playOn.ask();
};

export const letGoOfTablet = (): void => playOn.configure(null);
