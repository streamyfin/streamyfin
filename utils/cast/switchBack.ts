import {
  connectToCastDevice,
  onRemoteTargetChanged,
  type RemoteTarget,
  type RemoteTargetState,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";

/** The TV left connected again, or null once the way back failed too. */
type WayBack = Promise<RemoteTargetState | null>;

let inFlight: (() => WayBack | null) | null = null;

/** The way back of a failed Change on its way, or null when there is none. */
export const switchBackInFlight = (): WayBack | null => inFlight?.() ?? null;

/**
 * "Change" in the output sheet ends the session on the TV left before the next one starts
 * (cast-switch-ends-the-old-session): a next TV that never took it left nothing playing anywhere (the Streamer
 * unplugged as it was tapped, 03/12). The app then connects the TV left again, once, and the switch carriers send it
 * what it was playing, from where it was. A way back that fails too leaves things as a failed connection does.
 * Mounted once for the app; returns the stop.
 */
export const watchSwitchBack = ({
  tell,
  read = remoteTarget,
  listen = onRemoteTargetChanged,
  connect = connectToCastDevice,
}: {
  /** Says the app goes back to `tv`. */
  tell: (tv: RemoteTarget) => void;
  read?: () => RemoteTargetState;
  listen?: (listener: (state: RemoteTargetState) => void) => {
    remove(): void;
  };
  connect?: (deviceId: string) => Promise<boolean>;
}): (() => void) => {
  // The TV the session is on; during a Change, the TV it left and the one asked.
  let held: RemoteTarget | null = null;
  let left: RemoteTarget | null = null;
  let asked: string | null = null;
  let back: {
    tv: RemoteTarget;
    done: WayBack;
    end: (state: RemoteTargetState | null) => void;
    /** The TV left is connecting: from then on, nothing held is the way back failing or cancelled. */
    reached: boolean;
  } | null = null;

  const endWayBack = (state: RemoteTargetState | null) => {
    const ending = back;
    back = null;
    ending?.end(state);
  };

  const follow = (state: RemoteTargetState) => {
    const target = state.target?.kind === "cast" ? state.target : null;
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
      held = target;
      left = null;
      asked = null;
      return;
    }
    if (state.state === "connecting") {
      // The SDK reaching a session it lost is the same TV, not a Change.
      if (state.reconnecting) return;
      if (held && target && target.id !== held.id) left = held;
      held = null;
      asked = target?.id ?? null;
      return;
    }
    const from = left;
    // The asked TV failed: a cancel ends with no error, and one refused at once leaves the TV left holding.
    const nextFailed =
      !!from && state.error !== null && state.failedTarget?.id === asked;
    held = null;
    left = null;
    asked = null;
    if (!from || !nextFailed) return;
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
      if (accepted) tell(from);
      else refused();
    }, refused);
  };

  const current = () => back?.done ?? null;
  inFlight = current;
  const subscription = listen(follow);
  follow(read());
  return () => {
    subscription.remove();
    endWayBack(null);
    if (inFlight === current) inFlight = null;
  };
};
