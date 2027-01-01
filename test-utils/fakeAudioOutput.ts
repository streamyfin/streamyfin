/**
 * An `AudioOutput` for audio session specs: it records every call in `calls`
 * and lets the spec play the output's part with `emit(event)`. Not wired
 * globally; a spec creates one per session.
 *
 * By default it answers a start or an upcoming list the way the phone does:
 * it announces the current entry, and the first upcoming one, as resolved,
 * each with a play session id of its own (`ps-<key>-<n>`). `autoResolve:
 * false` leaves that to the spec.
 */
import type {
  AudioOutput,
  OutputEvent,
  OutputFeatures,
  OutputStart,
  SessionEntry,
} from "@/services/audio/output";

export interface FakeAudioOutput extends AudioOutput {
  calls: { name: string; args: unknown[] }[];
  /** The calls by name only, in order. */
  callNames(): string[];
  /** The calls of one name, their first argument each. */
  argsOf(name: string): unknown[];
  emit(event: OutputEvent): void;
  listenerCount(): number;
}

export const fakeAudioOutput = (
  options: {
    id?: AudioOutput["id"];
    reportsItself?: boolean;
    autoResolve?: boolean;
    features?: OutputFeatures;
    upcomingLimit?: number;
    /** An output that keeps the sleep timer itself, as the TV does: it has `setSleepAtEnd`. */
    keepsSleepTimer?: boolean;
  } = {},
): FakeAudioOutput => {
  const listeners = new Set<(event: OutputEvent) => void>();
  const calls: { name: string; args: unknown[] }[] = [];
  let resolutions = 0;
  const autoResolve = options.autoResolve ?? true;

  const emit = (event: OutputEvent) => {
    for (const listener of [...listeners]) listener(event);
  };
  const resolve = (entry: SessionEntry | undefined) => {
    if (!autoResolve || !entry) return;
    resolutions += 1;
    emit({
      type: "resolved",
      key: entry.key,
      playSessionId: `ps-${entry.key}-${resolutions}`,
      mediaSource: { Id: `source-${entry.item.Id}` },
      isTranscoding: false,
      url: `stream:${entry.item.Id}`,
    });
  };
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push({ name, args });
    };

  return {
    id: options.id ?? "phone",
    reportsItself: options.reportsItself ?? false,
    upcomingLimit: options.upcomingLimit,
    calls,
    callNames: () => calls.map((call) => call.name),
    argsOf: (name) =>
      calls.filter((call) => call.name === name).map((call) => call.args[0]),
    emit,
    listenerCount: () => listeners.size,
    features: () =>
      options.features ?? {
        rate: { min: 0.5, max: 3 },
        queueEdit: true,
        sleepTimer: true,
      },
    async start(request: OutputStart) {
      calls.push({ name: "start", args: [request] });
      resolve(request.current);
      resolve(request.upcoming[0]);
    },
    async setUpcoming(upcoming: SessionEntry[]) {
      calls.push({ name: "setUpcoming", args: [upcoming] });
      resolve(upcoming[0]);
    },
    play: record("play"),
    pause: record("pause"),
    seekTo: record("seekTo"),
    setRate: record("setRate"),
    setVolume: record("setVolume"),
    setStopAt: record("setStopAt"),
    setSleepTimer: record("setSleepTimer"),
    ...(options.keepsSleepTimer
      ? { setSleepAtEnd: record("setSleepAtEnd") }
      : {}),
    setRemoteControls: record("setRemoteControls"),
    setNowPlaying: record("setNowPlaying"),
    stop: record("stop"),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
