import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import type { PropsWithChildren } from "react";
import { AppState } from "react-native";
import { useMusicPlayQueue } from "@/hooks/useMusicPlayQueue";
import { usePlayFromSongList } from "@/hooks/usePlayFromSongList";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import { store } from "@/utils/store";
import { createAudioSession } from "./AudioSession";
import { createMusicContent } from "./musicContent";
import { createRemotePlay } from "./remotePlay";

jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: () => null,
  isDownloading: () => false,
  downloadTrack: async () => {},
  setMaxCacheSizeMB: () => {},
}));
jest.mock("@/constants/Audio", () => ({
  ...jest.requireActual("@/constants/Audio"),
  REMOTE_PLAY_QUEUE_TIMEOUT_MS: 400,
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: async () => null,
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("@/utils/atoms/api").apiAtom,
}));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));
let mockPlayer: Record<string, unknown> = {};
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => mockPlayer,
}));
jest.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
jest.mock("sonner-native", () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));

const song = (Id: string): BaseItemDto => ({ Id, Type: "Audio" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const SOURCE = { userId: "user-a", parentId: "folder", recursive: true };
const PAGE = () => ({ parentId: "folder" });

/** The app with `left` in its queue, and a server that holds its answer to a list pressed here. */
const setup = async (left: string[]) => {
  const api = makeApi();
  let answer = (_reply: [number, unknown]) => {};
  api.mock.onGet().reply((config) => {
    const url = new URL(config.url ?? "", "https://jellyfin.example.com");
    const single = url.pathname.split("/Items/")[1];
    if (single) return [200, song(single)];
    const ids = url.searchParams.getAll("ids");
    if (ids.length > 0) return [200, { Items: ids.map(song) }];
    return new Promise((resolve) => {
      answer = resolve;
    });
  });
  store.set(apiAtom, api);
  const output = fakeAudioOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api, userId: "user-a" });
  session.append(left.map(song));
  const content = createMusicContent({ session });
  const receive = createRemotePlay({ session, content });
  const playQueue = (items: BaseItemDto[], index = 0) =>
    void content.start(items, { index });
  mockPlayer = {
    claimPlay: session.claimPlay,
    playQueue,
    playTrack: (_track: BaseItemDto, items: BaseItemDto[]) => playQueue(items),
  };
  const { result } = await renderHook(
    () => ({
      list: useMusicPlayQueue(SOURCE),
      tap: usePlayFromSongList([song("c")], true, PAGE),
    }),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <JotaiProvider store={store}>{children}</JotaiProvider>
      ),
    },
  );
  const handlers = new Set<(data: unknown) => void>();
  return {
    session,
    content,
    /** Presses here, then lets the answer of the list wait for `finish`. */
    press: async (what: "Play all" | "a song of a long list") => {
      let pressed: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pressed =
          what === "Play all"
            ? result.current.list.playAll()
            : result.current.tap(song("c"));
        await settle();
      });
      return (reply: [number, unknown]) =>
        act(async () => {
          answer(reply);
          await pressed;
        });
    },
    receive: (PlayCommand: string, ...ItemIds: string[]) =>
      receive(
        { ItemIds, PlayCommand },
        {
          subscribe: (_type, handler) => {
            handlers.add(handler);
            return () => void handlers.delete(handler);
          },
        },
      ),
    sayStop: () => {
      for (const handler of [...handlers]) handler({ Command: "Stop" });
    },
    queue: () => session.getSnapshot().entries.map(({ item }) => item.Id),
    playing: () => {
      const { entries, index, live } = session.getSnapshot();
      return live ? entries[index]?.item.Id : null;
    },
    starts: () => output.argsOf("start").length,
  };
};

const LIST: [number, unknown] = [200, { Items: [song("c"), song("d")] }];

beforeEach(() => {
  clearMmkv();
  AppState.currentState = "active";
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
});

describe("songs added while a play pressed here before them reads its songs", () => {
  test.each([
    ["Play all", "an empty queue", []],
    ["Play all", "a queue left there", ["a", "b"]],
    ["a song of a long list", "an empty queue", []],
    ["a song of a long list", "a queue left there", ["a", "b"]],
  ] as const)(
    "%s plays, they go behind it, over %s",
    async (what, _name, left) => {
      const phone = await setup([...left]);
      const finish = await phone.press(what);
      const added = [
        phone.receive("PlayLast", "x"),
        phone.receive("PlayLast", "y"),
      ];
      await settle();
      expect(phone.starts()).toBe(0);
      await finish(what === "Play all" ? LIST : [200, { Items: [song("d")] }]);
      await Promise.all(added);
      expect(phone.queue()).toEqual(["c", "d", "x", "y"]);
      expect(phone.playing()).toBe("c");
      expect(phone.starts()).toBe(1);
    },
  );

  test.each<[string, [number, unknown]]>([
    ["fails", [500, {}]],
    ["finds nothing", [200, { Items: [] }]],
  ])("they start when it %s", async (_name, reply) => {
    const phone = await setup(["a"]);
    const finish = await phone.press("Play all");
    const added = phone.receive("PlayLast", "x");
    await settle();
    await finish(reply);
    await added;
    expect(phone.queue()).toEqual(["a", "x"]);
    expect(phone.playing()).toBe("x");
  });

  test("a Stop sent meanwhile drops them", async () => {
    const phone = await setup([]);
    const finish = await phone.press("Play all");
    const added = phone.receive("PlayLast", "x");
    await settle();
    phone.sayStop();
    await finish(LIST);
    await added;
    expect(phone.queue()).toEqual(["c", "d"]);
  });

  test("a PlayNow sent meanwhile waits for nothing", async () => {
    const phone = await setup([]);
    const finish = await phone.press("Play all");
    const added = phone.receive("PlayLast", "x");
    await settle();
    await phone.receive("PlayNow", "y");
    expect(phone.playing()).toBe("y");
    await finish(LIST);
    await added;
    expect(phone.queue()).toEqual(["y"]);
  });

  test("an answer that never comes does not hold them, nor lose its turn", async () => {
    const phone = await setup(["a"]);
    const finish = await phone.press("Play all");
    await phone.receive("PlayLast", "x");
    expect(phone.queue()).toEqual(["a", "x"]);
    expect(phone.starts()).toBe(0);
    await finish(LIST);
    expect(phone.playing()).toBe("c");
  });

  test("the phone's clock set back meanwhile does not hold them longer", async () => {
    const phone = await setup(["a"]);
    const finish = await phone.press("Play all");
    const wallNow = Date.now;
    const clock = jest
      .spyOn(Date, "now")
      .mockImplementation(() => wallNow() - 3_600_000);
    try {
      const added = phone.receive("PlayLast", "x");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(phone.queue()).toEqual(["a", "x"]);
      await added;
    } finally {
      clock.mockRestore();
    }
    await finish(LIST);
  });

  test("an answer that never comes holds several of them no longer than one", async () => {
    const phone = await setup(["a"]);
    const finish = await phone.press("Play all");
    const joined: number[] = [];
    await Promise.all(
      ["x", "y", "z"].map((id) =>
        phone.receive("PlayLast", id).then(() => joined.push(Date.now())),
      ),
    );
    expect(phone.queue()).toEqual(["a", "x", "y", "z"]);
    expect(joined[2] - joined[0]).toBeLessThan(200);
    await finish(LIST);
  });

  test("they start at once when a PlayNow, stopped since, took its place", async () => {
    const phone = await setup([]);
    const finish = await phone.press("Play all");
    await phone.receive("PlayNow", "y");
    await phone.content.stop();
    const sentAt = Date.now();
    await phone.receive("PlayLast", "x");
    expect(Date.now() - sentAt).toBeLessThan(200);
    expect(phone.playing()).toBe("x");
    await finish(LIST);
    expect(phone.queue()).toEqual(["x"]);
  });

  test("a song tapped here meanwhile ends their wait", async () => {
    const phone = await setup([]);
    await phone.press("Play all");
    const added = phone.receive("PlayLast", "x");
    await settle();
    const tappedAt = Date.now();
    await phone.content.start([song("e")], { index: 0 });
    await added;
    expect(Date.now() - tappedAt).toBeLessThan(200);
    expect(phone.queue()).toEqual(["e", "x"]);
    expect(phone.playing()).toBe("e");
  });

  test("another account does not wait for it", async () => {
    const phone = await setup([]);
    await phone.press("Play all");
    store.set(userAtom, { Id: "user-b" });
    phone.session.configure({ api: makeApi(), userId: "user-b" });
    await phone.receive("PlayLast", "x");
    expect(phone.playing()).toBe("x");
  });
});
