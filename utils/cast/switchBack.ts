import NetInfo from "@react-native-community/netinfo";
import { SWITCH_LOAD_WINDOW_MS } from "@/constants/Cast";
import {
  CastMediaPlayerState,
  type CastMediaStatus,
  connectToCastDevice,
  onCastMediaStatusChanged,
  onRemoteTargetChanged,
  type RemoteTarget,
  type RemoteTargetState,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import { receiverItemId } from "@/utils/cast/jellyfinReceiver";
import { isLatestPlayChoice } from "@/utils/cast/playTarget";
import { networkKey } from "@/utils/jellyfin/bitrateTest";

/**
 * What a switch carrier took to the next TV: the item, which may be unknown, and the play choice it goes with when it
 * has one, which a Play chosen since wins over.
 */
type Carried = { itemId: string | null; choice?: number };

/** The TV left connected again, or null once the way back failed too. */
type WayBack = Promise<RemoteTargetState | null>;

let inFlight: (() => WayBack | null) | null = null;
let latest: (() => WayBack | null) | null = null;
let carrying: ((carried: Carried) => () => void) | null = null;
let undecided: (() => boolean) | null = null;

/** The way back of a failed Change on its way, or null when there is none. */
export const switchBackInFlight = (): WayBack | null => inFlight?.() ?? null;

/**
 * The way back on its way, or the one that reached the TV left while the app is still on it: a carrier that was still
 * reading what it carries goes with it. Null when there is neither.
 */
export const currentSwitchBack = (): WayBack | null => latest?.() ?? null;

/**
 * A switch carrier took what the TV left played, for the Change on its way. Only then does a next TV lost while it
 * loads undo the Change: with nothing carried, it is a TV lost. `itemId` is the item carried, which the next TV takes
 * the Change with once it plays it; `choice` the play choice the carry goes with, which a Play chosen since wins over.
 */
export const markSwitchCarried = (
  itemId: string | null | undefined,
  choice?: number,
): (() => void) => carrying?.({ itemId: itemId ?? null, choice }) ?? (() => {});

/** The next TV holds what a Change carried and has not played it: lost now, it sends the app back to the TV left. */
export const isSwitchUndecided = (): boolean => undecided?.() ?? false;

/**
 * "Change" in the output sheet ends the session on the TV left before the next one starts
 * (cast-switch-ends-the-old-session): a next TV that never took it left nothing playing anywhere (the Streamer
 * unplugged as it was tapped, 03/12). The app then connects the TV left again, once, and the switch carriers send it
 * what it was playing, from where it was. A next TV lost before it played failed the Change too (T4a, 03/12). A way
 * back that fails too leaves things as a failed connection does. Mounted once for the app; returns the stop.
 */
export const watchSwitchBack = ({
  tell,
  read = remoteTarget,
  listen = onRemoteTargetChanged,
  listenMedia = onCastMediaStatusChanged,
  listenNetwork = (listener) =>
    NetInfo.addEventListener((state) => listener(networkKey(state))),
  connect = connectToCastDevice,
}: {
  /** Says the app goes back to `tv`. */
  tell: (tv: RemoteTarget) => void;
  read?: () => RemoteTargetState;
  listen?: (listener: (state: RemoteTargetState) => void) => {
    remove(): void;
  };
  listenMedia?: (listener: (status: CastMediaStatus | null) => void) => {
    remove(): void;
  };
  /** Says which network this phone is on, at once and on a change; returns the stop. */
  listenNetwork?: (listener: (network: string) => void) => () => void;
  connect?: (deviceId: string) => Promise<boolean>;
}): (() => void) => {
  // The TV the session is on; during a Change, the TV it left and the one asked.
  let held: RemoteTarget | null = null;
  let left: RemoteTarget | null = null;
  let asked: string | null = null;
  // Something carried before the next TV connected (the end of the TV left can come first).
  let taken: Carried | null = null;
  // The next TV a Change connected, until it plays what was carried: the TV left stays the way back meanwhile.
  let loading: {
    left: RemoteTarget;
    on: string;
    until: number;
    carried: Carried | null;
  } | null = null;
  let back: {
    tv: RemoteTarget;
    done: WayBack;
    end: (state: RemoteTargetState | null) => void;
    /** The TV left is connecting: from then on, nothing held is the way back failing or cancelled. */
    reached: boolean;
  } | null = null;
  // The way back once it reached the TV left, while the app stays on that TV: a carrier that was still reading the
  // item goes with it.
  let returned: { id: string; done: WayBack } | null = null;

  const endWayBack = (state: RemoteTargetState | null) => {
    const ending = back;
    back = null;
    if (ending && state) returned = { id: ending.tv.id, done: ending.done };
    ending?.end(state);
  };

  const pending = () =>
    !!loading?.carried &&
    // A Play chosen since the carry won over what it took: the TV left has nothing to go back with.
    (loading.carried.choice === undefined ||
      isLatestPlayChoice(loading.carried.choice)) &&
    Date.now() <= loading.until;

  const follow = (state: RemoteTargetState) => {
    const target = state.target?.kind === "cast" ? state.target : null;
    if (state.state !== "connected" || target?.id !== returned?.id)
      returned = null;
    if (back) {
      const own = target?.id === back.tv.id;
      if (state.state === "connecting" && own) {
        back.reached = true;
        return;
      }
      // The sheet closed drops the failure it showed, which reads as nothing held, before the TV left connects.
      if (state.state === "none" && state.error === null && !back.reached)
        return;
      endWayBack(state.state === "connected" && own ? state : null);
    }
    if (state.state === "connected" || state.state === "ending") {
      if (state.state === "connected" && left && target?.id === asked) {
        loading = {
          left,
          on: target.id,
          until: Date.now() + SWITCH_LOAD_WINDOW_MS,
          carried: taken,
        };
      } else if (target?.id !== loading?.on) {
        loading = null;
      } else if (loading?.until === Number.POSITIVE_INFINITY) {
        // Back from a cut, it has the bound of a load again.
        loading.until = Date.now() + SWITCH_LOAD_WINDOW_MS;
      }
      if (state.state === "connected") taken = null;
      held = target;
      left = null;
      asked = null;
      return;
    }
    if (state.state === "connecting") {
      // The SDK reaching a session it lost is the same TV, not a Change. Cut in time, a next TV that never said it
      // played stays undecided however long the SDK tries.
      if (state.reconnecting) {
        if (loading && pending()) loading.until = Number.POSITIVE_INFINITY;
        else loading = null;
        return;
      }
      loading = null;
      if (held && target && target.id !== held.id) left = held;
      held = null;
      asked = target?.id ?? null;
      return;
    }
    // The asked TV failed: a cancel ends with no error, and one refused at once leaves the TV left holding.
    const nextFailed =
      !!left && state.error !== null && state.failedTarget?.id === asked;
    const lostLoading =
      pending() &&
      state.error !== null &&
      state.failedTarget?.id === loading?.on;
    const from = nextFailed
      ? left
      : lostLoading
        ? (loading?.left ?? null)
        : null;
    held = null;
    left = null;
    asked = null;
    loading = null;
    taken = null;
    if (!from) return;
    let end: (state: RemoteTargetState | null) => void = () => {};
    const done: WayBack = new Promise((resolve) => {
      end = resolve;
    });
    back = { tv: from, done, end, reached: false };
    // Refused, the request changes nothing the target would report: the way back ends here, unsaid.
    const refused = () => {
      if (back?.done === done) endWayBack(null);
    };
    connect(from.id).then((accepted) => {
      if (!accepted) refused();
      // Over before the answer (the watcher stopped, another TV asked for): nothing to say.
      else if (last() === done) tell(from);
    }, refused);
  };

  const current = () => back?.done ?? null;
  inFlight = current;
  const last = () => back?.done ?? returned?.done ?? null;
  latest = last;
  const carry = (carried: Carried) => {
    if (loading) loading.carried = carried;
    else taken = carried;
    return () => {
      if (loading?.carried === carried) loading.carried = null;
      if (taken === carried) taken = null;
    };
  };
  carrying = carry;
  undecided = pending;
  const subscription = listen(follow);
  // Played once, the next TV took the Change: a later loss is a TV lost, not a Change that failed. Another item playing
  // there (another phone's cast) is not what was carried.
  const media = listenMedia((status) => {
    if (
      status?.playerState === CastMediaPlayerState.PLAYING &&
      loading?.carried &&
      receiverItemId(status) === loading.carried.itemId
    )
      loading = null;
  });
  // A phone that left its network, even for a moment, may be what lost the next TV, which may play on (two TVs).
  let network: string | null = null;
  const stopNetwork = listenNetwork((now) => {
    if (network !== null && now !== network) loading = null;
    network = now;
  });
  follow(read());
  return () => {
    subscription.remove();
    media.remove();
    stopNetwork();
    endWayBack(null);
    if (inFlight === current) inFlight = null;
    if (latest === last) latest = null;
    if (carrying === carry) carrying = null;
    if (undecided === pending) undecided = null;
  };
};
