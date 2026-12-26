import type { Api } from "@jellyfin/sdk";
import type { AudioEngineTrack } from "@/modules/mpv-player/src/audio/Audio.types";
import {
  type AudioDoubleState,
  emitAudioEvent,
} from "@/test-utils/audioEngine";
import { settingsAtom } from "@/utils/atoms/settings";
import type { resolveTrackSource } from "@/utils/audio/trackSource";
import { store } from "@/utils/store";
import { audioSession } from "./AudioSession";

// The app's session subscribes to the engine as it is imported, so the double is made with the module.
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => {
  const engine = require("@/test-utils/audioEngine");
  const state = engine.createAudioDoubleState();
  return {
    __esModule: true,
    AudioNative: engine.audioDoubleModule(() => state),
    state,
  };
});
jest.mock("@/utils/audio/trackSource", () => ({
  resolveTrackSource: async (
    ...[entry, { api, localPath }]: Parameters<typeof resolveTrackSource>
  ) => ({
    track: {
      id: entry.key,
      url: localPath(entry.item.Id ?? "") ?? `${api.basePath}/${entry.item.Id}`,
      title: "",
    },
    playSessionId: null,
    mediaSource: null,
    isTranscoding: false,
  }),
}));
const mockKept = new Set<string>();
const mockArrivals: Record<string, () => void> = {};
jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: (itemId: string) =>
    itemId.startsWith("kept") || mockKept.has(itemId)
      ? `file:///cache/${itemId}`
      : null,
  whenDownloaded: (itemId: string) =>
    itemId.startsWith("copying") && !mockKept.has(itemId)
      ? new Promise<void>((resolve) => {
          mockArrivals[itemId] = resolve;
        })
      : Promise.resolve(),
}));

const { state: engine } = jest.requireMock<{ state: AudioDoubleState }>(
  "@/modules/mpv-player/src/audio/AudioModule",
);
const flush = async () => {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};
const at = (basePath: string) => ({
  api: { basePath } as Api,
  userId: "user-a",
  serverId: "server-1",
});
const urlsOf = (name: "load" | "setNext") =>
  engine.calls
    .filter((call) => call.name === name)
    .map((call) => (call.args[0] as AudioEngineTrack | null)?.url);

test("away from home the engine keeps its track and gets the next one from the new address", async () => {
  audioSession.configure(at("http://home.example"));
  await audioSession.playEntries("music", [{ Id: "a" }, { Id: "b" }], {
    index: 0,
  });
  await flush();

  audioSession.configure(at("https://away.example"));
  await flush();

  expect(urlsOf("load")).toEqual(["http://home.example/a"]);
  expect(urlsOf("setNext")).toEqual([
    "http://home.example/b",
    "https://away.example/b",
  ]);
  expect(engine.calls.map((call) => call.name)).not.toContain("stop");
});

test("a copy on the phone that cannot be opened gives way to the server's stream", async () => {
  engine.calls.length = 0;
  audioSession.configure(at("https://away.example"));
  await audioSession.playEntries(
    "music",
    [{ Id: "kept-a" }, { Id: "kept-b" }],
    {
      index: 0,
    },
  );
  await flush();
  const [load] = engine.calls.filter((call) => call.name === "load");
  emitAudioEvent(engine, "onAudioError", {
    trackId: (load.args[0] as AudioEngineTrack).id,
    message: "loading failed",
    positionSeconds: 0,
  });
  await flush();

  expect(urlsOf("load")).toEqual([
    "file:///cache/kept-a",
    "https://away.example/kept-a",
  ]);
  // The next track still plays from its own copy.
  expect(urlsOf("setNext").at(-1)).toBe("file:///cache/kept-b");
});

// The look-ahead copy and the engine's own stream of the next track fetched it twice.
test("a next track being copied waits for its copy, and plays from it", async () => {
  engine.calls.length = 0;
  await audioSession.playEntries("music", [{ Id: "a" }, { Id: "copying-b" }], {
    index: 0,
  });
  await flush();
  expect(urlsOf("setNext")).toEqual([]);

  mockKept.add("copying-b");
  mockArrivals["copying-b"]();
  await flush();
  expect(urlsOf("setNext")).toEqual(["file:///cache/copying-b"]);
});

// "Prefer downloaded songs" is about songs: a downloaded book did not play offline with it off.
test("with downloaded songs not preferred, a book still plays from its download", async () => {
  store.set(settingsAtom, { preferLocalAudio: false });
  engine.calls.length = 0;
  await audioSession.playEntries("music", [{ Id: "kept-a" }], { index: 0 });
  await audioSession.playEntries(
    "book",
    [{ Id: "kept-p1" }, { Id: "kept-p2" }],
    { index: 0 },
  );
  await flush();
  store.set(settingsAtom, null);

  expect(urlsOf("load")).toEqual([
    "https://away.example/kept-a",
    "file:///cache/kept-p1",
  ]);
  expect(urlsOf("setNext").at(-1)).toBe("file:///cache/kept-p2");
});
