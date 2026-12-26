import type { Api } from "@jellyfin/sdk";
import type { AudioEngineTrack } from "@/modules/mpv-player/src/audio/Audio.types";
import type { AudioDoubleState } from "@/test-utils/audioEngine";
import type { resolveTrackSource } from "@/utils/audio/trackSource";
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
    ...[entry, { api }]: Parameters<typeof resolveTrackSource>
  ) => ({
    track: {
      id: entry.key,
      url: `${api.basePath}/${entry.item.Id}`,
      title: "",
    },
    playSessionId: null,
    mediaSource: null,
    isTranscoding: false,
  }),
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
