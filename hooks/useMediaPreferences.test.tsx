import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom } from "@/utils/atoms/api";
import {
  defaultValues,
  pluginSettingsAtom,
  settingsAtom,
} from "@/utils/atoms/settings";
import { useMediaPreferences } from "./useMediaPreferences";

jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const store = getDefaultStore();
const { mock } = store.get(apiAtom) as unknown as ReturnType<typeof makeApi>;

// The user's profile as the server holds it; a write waits for `answer`.
let profile: Record<string, unknown>;
let answer: ((status: number) => void)[];
const sent = () =>
  mock.history.post
    .filter(({ url }) => url?.includes("/Configuration"))
    .map(({ data }) => JSON.parse(data));

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: Infinity } },
});
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const open = async () => {
  const page = await renderHook(() => useMediaPreferences(), { wrapper });
  await waitFor(() => expect(page.result.current.isReady).toBe(true));
  return page;
};

beforeEach(() => {
  clearMmkv();
  client.clear();
  profile = {
    RememberSubtitleSelections: true,
    RememberAudioSelections: true,
  };
  answer = [];
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  mock.reset();
  mock
    .onGet(/\/Users\/Me$/)
    .reply(() => [200, { Id: "user-1", Configuration: profile }]);
  mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "10.11.0" });
  mock.onGet(/\/Localization\/Cultures$/).reply(200, []);
  mock.onPost(/\/Configuration/).reply(
    ({ data }) =>
      new Promise((resolve) => {
        answer.push((status) => {
          if (status < 300) profile = JSON.parse(data);
          resolve([status]);
        });
      }),
  );
});

describe("a setting of the Jellyfin profile", () => {
  // The search of the settings mounts the writer again on nearly every query.
  it("keeps the change made just before its screen closed, once opened again", async () => {
    const first = await open();
    await act(async () => {
      void first.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await first.unmount();
    await waitFor(() => expect(answer).toHaveLength(1));
    await act(async () => answer[0](204));

    const second = await open();
    expect(store.get(settingsAtom)?.rememberSubtitleSelections).toBe(false);

    // The server replaces the whole profile: the next write must carry it too.
    await act(async () => {
      void second.result.current.updateMediaSettings({
        rememberAudioSelections: false,
      });
    });
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toMatchObject({
      RememberSubtitleSelections: false,
      RememberAudioSelections: false,
    });
    await second.unmount();
  });

  it("keeps it with the write still on its way", async () => {
    const first = await open();
    await act(async () => {
      void first.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await first.unmount();

    const second = await open();
    expect(store.get(settingsAtom)?.rememberSubtitleSelections).toBe(false);
    await second.unmount();
  });

  it("goes back to the server's once the server refused it", async () => {
    const first = await open();
    await act(async () => {
      void first.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await waitFor(() => expect(answer).toHaveLength(1));
    await act(async () => answer[0](500));
    await first.unmount();

    const second = await open();
    expect(store.get(settingsAtom)?.rememberSubtitleSelections).toBe(true);
    await second.unmount();
  });

  // Clearing it turns the default track on, unless the same write says otherwise:
  // a reset to a server's default that keeps it off.
  it.each([
    [{ defaultAudioLanguage: null }, true],
    [{ defaultAudioLanguage: null, playDefaultAudioTrack: false }, false],
  ])("clears the original language with %j", async (update, playsDefault) => {
    profile = {
      AudioLanguagePreference: "OriginalLanguage",
      PlayDefaultAudioTrack: false,
    };
    mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "12.4.0" });
    const page = await open();
    await act(async () => {
      void page.result.current.updateMediaSettings(update);
    });

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual({
      AudioLanguagePreference: "",
      PlayDefaultAudioTrack: playsDefault,
    });
    await page.unmount();
  });

  // Jellyfin 12 with both the original language and the default track: the
  // app turns the second off there by itself, and tries it once per answer.
  it("does not send its own correction over and over to a server that refuses it", async () => {
    profile = {
      AudioLanguagePreference: "OriginalLanguage",
      PlayDefaultAudioTrack: true,
    };
    mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "12.4.0" });
    mock.onPost(/\/Configuration/).reply(500);
    const page = await open();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(sent()).toHaveLength(1);
    await page.unmount();
  });
});
