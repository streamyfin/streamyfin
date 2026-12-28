import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import { nativePlayerShowNotice } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  type AudioPlayerScreenState,
  LIST_CLOSED,
  NOTHING_OPEN,
} from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { useAudioPlayerPlaylists } from "./useAudioPlayerPlaylists";

// The mutations are the real ones: what they say of an answer is what this spec is about.
jest.mock("@/hooks/useMusicPlaylists", () => ({
  useMusicPlaylists: () => ({
    data: [{ Id: "p1", Name: "Calm" }],
    status: "success",
  }),
}));
jest.mock("@/modules/mpv-player/src/NativePlayerPresentation", () => ({
  nativePlayerShowNotice: jest.fn(async () => {}),
}));

const ADD = /\/Playlists\/p1\/Items/;
const CREATE = /\/Playlists$/;

const setup = async ({ screenOpen = false } = {}) => {
  const api = makeApi();
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  store.set(audioPlayerOpenAtom, screenOpen);
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <Provider store={store}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </Provider>
  );
  let state: AudioPlayerScreenState = NOTHING_OPEN;
  const screen = {
    get: () => state,
    change: (patch: Partial<AudioPlayerScreenState>) => {
      state = { ...state, ...patch };
    },
  };
  const { result } = await renderHook(
    () => useAudioPlayerPlaylists(screen, true),
    { wrapper },
  );
  await act(async () =>
    result.current.openFor({ Id: "track-1", Name: "So What" }),
  );
  return {
    api,
    screen,
    pick: (id: string) => act(async () => result.current.pick(id)),
    create: (name: string) => act(async () => result.current.create(name)),
  };
};
const toasts = () => [
  ...jest.mocked(toast.success).mock.calls.map(([text]) => text),
  ...jest.mocked(toast.error).mock.calls.map(([text]) => text),
];

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("an add says itself in the panel alone", async () => {
  const { api, screen, pick } = await setup();
  api.mock.onPost(ADD).reply(204);
  await pick("p1");

  expect(screen.get().playlistAdd).toEqual({ id: "p1", state: "added" });
  expect(toasts()).toEqual([]);
});

test("an add the network refuses is said once, in the user's words", async () => {
  const { api, screen, pick } = await setup();
  api.mock.onPost(ADD).networkError();
  await pick("p1");

  expect(screen.get().playlistError).toBe("music.playlists.failed_to_add");
  expect(toasts()).toEqual([]);
});

test("a new playlist closes the panel and says nothing over it", async () => {
  const { api, screen, pick, create } = await setup();
  api.mock.onPost(CREATE).reply(200, { Id: "p2" });
  await pick("playlist.new");
  await create("Road trip");

  expect(screen.get().list).toBeNull();
  expect(toasts()).toEqual([]);
});

test("a playlist the network refuses is said once, under its field", async () => {
  const { api, screen, pick, create } = await setup();
  api.mock.onPost(CREATE).networkError();
  await pick("playlist.new");
  await create("Road trip");

  expect(screen.get().playlistName).toEqual({
    error: "music.playlists.failed_to_create",
    busy: false,
  });
  expect(toasts()).toEqual([]);
});

// Closed meanwhile, the panel has nowhere to say it: a failure would go unheard.
test.each<[string, number, string]>([
  ["added", 204, "music.playlists.added_to"],
  ["refused", 500, "music.playlists.failed_to_add"],
])(
  "an add %s once the panel is closed is said by a toast",
  async (_, status, said) => {
    const { api, screen, pick } = await setup();
    api.mock.onPost(ADD).reply(() => {
      screen.change(LIST_CLOSED);
      return [status];
    });
    await pick("p1");

    expect(screen.get()).toMatchObject(LIST_CLOSED);
    expect(toasts()).toEqual([said]);
  },
);

test.each<[string, number, string]>([
  ["made", 200, "music.playlists.created"],
  ["refused", 500, "music.playlists.failed_to_create"],
])(
  "a playlist %s once the panel is closed is said by a toast",
  async (_, status, said) => {
    const { api, screen, pick, create } = await setup();
    api.mock.onPost(CREATE).reply(() => {
      screen.change(LIST_CLOSED);
      return [status, { Id: "p2" }];
    });
    await pick("playlist.new");
    await create("Road trip");

    expect(screen.get()).toMatchObject(LIST_CLOSED);
    expect(toasts()).toEqual([said]);
  },
);

// Android draws the audio screen over the app's window, its toasts included.
describe("once the panel alone is closed, the screen still up", () => {
  const platform = Platform.OS;
  afterEach(() => {
    Platform.OS = platform;
  });

  test.each<[typeof Platform.OS, string[], string[]]>([
    ["android", ["music.playlists.added_to"], []],
    ["ios", [], ["music.playlists.added_to"]],
  ])("%s says it where it is seen", async (os, onScreen, inToasts) => {
    Platform.OS = os;
    const { api, screen, pick } = await setup({ screenOpen: true });
    api.mock.onPost(ADD).reply(() => {
      screen.change(LIST_CLOSED);
      return [204];
    });
    await pick("p1");

    expect(
      jest.mocked(nativePlayerShowNotice).mock.calls.map(([text]) => text),
    ).toEqual(onScreen);
    expect(toasts()).toEqual(inToasts);
  });
});
