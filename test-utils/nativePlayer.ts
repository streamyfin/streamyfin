/**
 * Double for the native `NativePlayer` module as `modules/mpv-player/src` uses it to present a player:
 * presentations are recorded in a state the test owns, and `addListener` keeps the listeners so a test can
 * fire native events with `emitNativePlayerEvent`, as the native side does, to every listener of the name.
 *
 * `jest.mock` factories run when the module under test is first imported, so the double reads the state
 * through a getter rather than capturing it:
 *
 *   jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
 *     __esModule: true,
 *     NativePlayerNativeModule: require("@/test-utils/nativePlayer").nativePlayerDoubleModule(() => mockPlayer),
 *   }));
 */
import type { NativePlayerEvents } from "@/modules/mpv-player/src/NativePlayerPresentation.types";

type Listener = (payload: unknown) => void;

export interface NativePlayerDoubleState {
  /** Configs handed to `presentPlayer`, in order. */
  presented: unknown[];
  /** Configs handed to `presentRemotePlayer`, in order. */
  remotePresented: unknown[];
  /** When set, `presentRemotePlayer` rejects with it, as a native refusal does. */
  remoteRefusal: Error | null;
  /** Tints handed to `updateRemotePlayerTint`, in order. */
  remoteTints: unknown[];
  /** Configs handed to `updateRemotePlayer`, in order. */
  remoteUpdates: unknown[];
  /** What `updateRemotePlayer` answers: false is no remote screen up. */
  remoteUpdateAnswer: boolean;
  /** Place and way back handed to `updateRemotePlayerPlace`, in order. */
  remotePlaces: [string, boolean][];
  /** Configs handed to `presentAudioPlayer`, in order. */
  audioPresented: unknown[];
  /** When set, `presentAudioPlayer` rejects with it, as a native refusal does. */
  audioRefusal: Error | null;
  /** Configs handed to `updateAudioPlayer`, in order. */
  audioUpdates: unknown[];
  /** What `updateAudioPlayer` answers: false is no audio screen up. */
  audioUpdateAnswer: boolean;
  /** Position and duration pairs handed to `updateAudioPlayerPosition`, in order. */
  audioPositions: [number, number][];
  /** Calls to `dismissAudioPlayer`, which closes the audio screen only. */
  audioDismissals: number;
  /** What `isPresented` answers: true is a player up, the local one or the remote one. */
  presentedAnswer: boolean;
  /** Menus handed to `updateTrackMenus`, in order: the screen's track and quality rows. */
  trackMenuUpdates: unknown[];
  /** Texts handed to `showNotice`, in order. */
  notices: string[];
  /** Failures handed to `showRemotePlayerFailure`, in order, null for a clear. */
  remoteFailures: unknown[];
  /** Lines handed to `updateRemoteTechnicalInfo`, in order. */
  technicalInfoUpdates: unknown[];
  /** States handed to `updateSubtitleSearch`, in order: the search sheet's results, errors and outcome. */
  subtitleSearchUpdates: unknown[];
  /** Calls to `dismiss`, which closes whichever player is up. */
  dismissals: number;
  listeners: Map<string, Listener[]>;
}

export const createNativePlayerDoubleState = (): NativePlayerDoubleState => ({
  presented: [],
  remotePresented: [],
  remoteRefusal: null,
  remoteTints: [],
  remoteUpdates: [],
  trackMenuUpdates: [],
  notices: [],
  remoteUpdateAnswer: true,
  remotePlaces: [],
  audioPresented: [],
  audioRefusal: null,
  audioUpdates: [],
  audioUpdateAnswer: true,
  audioPositions: [],
  audioDismissals: 0,
  presentedAnswer: false,
  remoteFailures: [],
  technicalInfoUpdates: [],
  subtitleSearchUpdates: [],
  dismissals: 0,
  listeners: new Map(),
});

/** A native event, sent to every listener of its name with the body as the native side builds it. */
export const emitNativePlayerEvent = <K extends keyof NativePlayerEvents>(
  state: NativePlayerDoubleState,
  event: K,
  payload: Parameters<NativePlayerEvents[K]>[0] & {
    remote?: boolean;
    audio?: boolean;
  },
): void => {
  for (const listener of [...(state.listeners.get(event) ?? [])])
    listener(payload);
};

export const nativePlayerDoubleModule = (
  state: () => NativePlayerDoubleState,
) => ({
  presentPlayer: jest.fn(async (config: unknown) => {
    state().presented.push(config);
  }),
  presentRemotePlayer: jest.fn(async (config: unknown) => {
    const refusal = state().remoteRefusal;
    if (refusal) throw refusal;
    state().remotePresented.push(config);
  }),
  updateRemotePlayerTint: jest.fn(async (tint: unknown) => {
    state().remoteTints.push(tint);
  }),
  updateRemotePlayer: jest.fn(async (config: unknown) => {
    state().remoteUpdates.push(config);
    return state().remoteUpdateAnswer;
  }),
  updateRemotePlayerPlace: jest.fn(
    async (place: string, closesToPanel: boolean) => {
      state().remotePlaces.push([place, closesToPanel]);
    },
  ),
  presentAudioPlayer: jest.fn(async (config: unknown) => {
    const refusal = state().audioRefusal;
    if (refusal) throw refusal;
    state().audioPresented.push(config);
  }),
  updateAudioPlayer: jest.fn(async (config: unknown) => {
    state().audioUpdates.push(config);
    return state().audioUpdateAnswer;
  }),
  updateAudioPlayerPosition: jest.fn(
    async (positionSec: number, durationSec: number) => {
      state().audioPositions.push([positionSec, durationSec]);
    },
  ),
  dismissAudioPlayer: jest.fn(async () => {
    state().audioDismissals += 1;
  }),
  showNotice: jest.fn(async (text: string) => {
    state().notices.push(text);
  }),
  updateTrackMenus: jest.fn(async (menus: unknown) => {
    state().trackMenuUpdates.push(menus);
  }),
  showRemotePlayerFailure: jest.fn(async (failure: unknown) => {
    state().remoteFailures.push(failure);
  }),
  updateRemoteTechnicalInfo: jest.fn(async (lines: unknown) => {
    state().technicalInfoUpdates.push(lines);
  }),
  updateSubtitleSearch: jest.fn(async (search: unknown) => {
    state().subtitleSearchUpdates.push(search);
  }),
  dismiss: jest.fn(async () => {
    state().dismissals += 1;
  }),
  isPresented: jest.fn(() => state().presentedAnswer),
  addListener: jest.fn((event: string, listener: Listener) => {
    const listeners = state().listeners;
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    return {
      remove: () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((held) => held !== listener),
        );
      },
    };
  }),
});
