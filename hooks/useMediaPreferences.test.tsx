import { Api } from "@jellyfin/sdk";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import { toast } from "sonner-native";
import { PROFILE_READ_WAIT_MS } from "@/constants/Jellyfin";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom } from "@/utils/atoms/api";
import {
  defaultValues,
  type PluginLockableSettings,
  pluginSettingsAtom,
  type Settings,
  settingsAtom,
} from "@/utils/atoms/settings";
import { ORIGINAL_LANGUAGE } from "@/utils/jellyfin/serverVersion";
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
const api = store.get(apiAtom) as unknown as ReturnType<typeof makeApi>;
const { mock } = api;
// The app on another address, or signed in with another token.
const connectTo = (basePath: string, accessToken: string) =>
  store.set(
    apiAtom,
    new Api(
      basePath,
      api.clientInfo,
      api.deviceInfo,
      accessToken,
      api.axiosInstance,
    ),
  );

// The user's profile as the server holds it; a write waits for `answer`.
let profile: Record<string, unknown>;
let userId: string;
// Set by a test to hold a read the server has already served.
let landing: Promise<void> | undefined;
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
type Page = Awaited<ReturnType<typeof open>>;
// Changes a setting, and waits for its write to reach the server.
const change = async (page: Page, update: Partial<Settings>) => {
  const writes = answer.length;
  await act(async () => {
    void page.result.current.updateMediaSettings(update);
  });
  await waitFor(() => expect(answer).toHaveLength(writes + 1));
};
// Opening the page reads the profile again: waits for that read to land.
const landed = (page: Page) =>
  waitFor(() => {
    expect(client.isFetching()).toBe(0);
    expect(page.result.current.user).toBe(client.getQueryData(["authUser"]));
  });
// Holds the reads the server serves from now on, until the function it returns.
const holdReads = () => {
  let land = () => {};
  landing = new Promise((resolve) => {
    land = resolve;
  });
  return () => {
    landing = undefined;
    land();
  };
};
const reopen = async () => {
  const page = await open();
  await landed(page);
  return page;
};
const shown = () => {
  const settings = store.get(settingsAtom);
  return {
    RememberSubtitleSelections: settings?.rememberSubtitleSelections,
    RememberAudioSelections: settings?.rememberAudioSelections,
  };
};

beforeEach(() => {
  clearMmkv();
  client.clear();
  profile = {
    RememberSubtitleSelections: true,
    RememberAudioSelections: true,
  };
  userId = "user-1";
  landing = undefined;
  answer = [];
  store.set(apiAtom, api);
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  mock.reset();
  mock.onGet(/\/Users\/Me$/).reply(async () => {
    const read = { Id: userId, Configuration: profile };
    await landing;
    return [200, read];
  });
  mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "10.11.0" });
  mock.onGet(/\/Localization\/Cultures$/).reply(200, []);
  mock.onPost(/\/Configuration/).reply(
    ({ data }) =>
      new Promise((resolve) => {
        const writer = userId;
        answer.push((status) => {
          // `profile` is the current user's: another one's write is not in it.
          if (status < 300 && writer === userId) profile = JSON.parse(data);
          resolve([status]);
        });
      }),
  );
});

// A write left without an answer would still be waiting in the next test.
afterEach(async () => {
  await act(async () => {
    for (const settle of answer) settle(500);
  });
});

// The TV's page of choices keeps the writer its row had when it opened.
describe("a writer kept from an earlier render", () => {
  const FRENCH = { ThreeLetterISOLanguageName: "fra" };
  beforeEach(() => {
    profile = {
      AudioLanguagePreference: ORIGINAL_LANGUAGE,
      PlayDefaultAudioTrack: false,
    };
    mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "12.4.0" });
    mock.onGet(/\/Localization\/Cultures$/).reply(200, [FRENCH]);
  });

  it("goes by the language as it is at the write", async () => {
    const page = await open();
    const kept = page.result.current.updateMediaSettings;
    expect(store.get(settingsAtom)?.defaultAudioLanguage).toEqual({
      ThreeLetterISOLanguageName: ORIGINAL_LANGUAGE,
    });
    await act(async () =>
      store.set(settingsAtom, (now) => ({
        ...(now as Settings),
        defaultAudioLanguage: FRENCH,
      })),
    );

    await act(async () => {
      void kept({ defaultAudioLanguage: null });
    });
    await waitFor(() => expect(answer).toHaveLength(1));
    // Only leaving the original language turns the default track back on.
    expect(sent()[0].PlayDefaultAudioTrack).toBe(false);
    expect(store.get(settingsAtom)?.playDefaultAudioTrack).toBe(false);
  });

  it("goes by the locks as they are at the write", async () => {
    const page = await open();
    const kept = page.result.current.updateMediaSettings;
    await act(async () =>
      store.set(pluginSettingsAtom, {
        playDefaultAudioTrack: { locked: true, value: false },
      } as PluginLockableSettings),
    );

    let accepted: boolean | undefined;
    await act(async () => {
      void kept({ defaultAudioLanguage: null }).then((done) => {
        accepted = done;
      });
    });
    expect(accepted).toBe(false);
    expect(sent()).toEqual([]);
  });
});

it("stops waiting for the languages once the server refused them", async () => {
  mock.onGet(/\/Localization\/Cultures$/).reply(500);
  const page = await renderHook(() => useMediaPreferences(), { wrapper });
  await waitFor(() =>
    expect(page.result.current.areCulturesPending).toBe(false),
  );
  expect(page.result.current.isReady).toBe(false);
  await page.unmount();
});

describe("a setting of the Jellyfin profile", () => {
  it("takes what the profile became since it was last read", async () => {
    const first = await open();
    await first.unmount();
    profile = { ...profile, RememberSubtitleSelections: false };

    const second = await reopen();
    expect(shown().RememberSubtitleSelections).toBe(false);
    await second.unmount();
  });

  // The read asked for by the screen that opens leaves before the change.
  it("keeps a change when an older read lands before its write is answered", async () => {
    const first = await open();
    await first.unmount();
    const land = holdReads();
    const page = await open();
    await act(async () => {
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    expect(shown().RememberSubtitleSelections).toBe(false);

    await act(async () => land());
    await waitFor(() => expect(answer).toHaveLength(1));
    expect(shown().RememberSubtitleSelections).toBe(false);
    await act(async () => answer[0](204));
    await landed(page);
    expect(shown().RememberSubtitleSelections).toBe(false);
    await page.unmount();
  });

  it("takes nothing from a read that failed", async () => {
    const first = await open();
    await first.unmount();
    mock.onGet(/\/Users\/Me$/).reply(500);
    const page = await open();
    await act(async () =>
      store.set(settingsAtom, (now) => ({
        ...(now as Settings),
        rememberSubtitleSelections: false,
      })),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(shown().RememberSubtitleSelections).toBe(false);
    await page.unmount();
  });

  // On the TV the settings screen stays mounted under the page it opened.
  it("keeps a change made on a page over another screen that read the profile", async () => {
    const root = await open();
    const page = await reopen();
    await change(page, { rememberSubtitleSelections: false });
    expect(shown().RememberSubtitleSelections).toBe(false);

    await act(async () => answer[0](200));
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
      expect(root.result.current.user).toBe(client.getQueryData(["authUser"]));
    });
    expect(shown().RememberSubtitleSelections).toBe(false);
    expect(sent()).toHaveLength(1);
  });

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

  it("sends a change still on its way along with the next one, after a read of the old profile", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();

    const second = await reopen();
    await change(second, { rememberAudioSelections: false });
    const both = {
      RememberSubtitleSelections: false,
      RememberAudioSelections: false,
    };
    expect(sent()[1]).toMatchObject(both);

    await act(async () => answer[0](204));
    await act(async () => answer[1](204));
    expect(profile).toMatchObject(both);
    await second.unmount();

    const third = await reopen();
    expect(shown()).toEqual(both);
    await third.unmount();
  });

  it("keeps a change accepted with no screen open, after a read of the old profile", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();
    const second = await reopen();
    await second.unmount();
    await act(async () => answer[0](204));

    const third = await open();
    expect(shown().RememberSubtitleSelections).toBe(false);
    await third.unmount();
  });

  it("keeps an accepted change when a read from before it lands after", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();

    let land = () => {};
    landing = new Promise((resolve) => {
      land = resolve;
    });
    const reads = mock.history.get.length;
    const second = await open();
    await waitFor(() => expect(mock.history.get).toHaveLength(reads + 1));
    await second.unmount();
    await act(async () => answer[0](204));
    await act(async () => {
      land();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const third = await open();
    expect(shown().RememberSubtitleSelections).toBe(false);
    await third.unmount();
  });

  it("goes back to the server's once it refused two changes in a row", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await change(first, { rememberAudioSelections: false });
    await act(async () => answer[0](500));
    await act(async () => answer[1](500));
    await first.unmount();

    const second = await open();
    expect(shown()).toEqual({
      RememberSubtitleSelections: true,
      RememberAudioSelections: true,
    });
    await second.unmount();
  });

  // The second write carries the first change: accepted, it saves both.
  it("shows what the server holds once it refused a change and accepted the next", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await change(first, { rememberAudioSelections: false });
    await act(async () => answer[0](500));
    await first.unmount();

    // Opened between the two answers, then after both.
    const second = await reopen();
    const between = shown();
    await second.unmount();
    await act(async () => answer[1](204));
    const third = await open();

    expect(profile).toMatchObject({
      RememberSubtitleSelections: false,
      RememberAudioSelections: false,
    });
    expect(shown()).toEqual(profile);
    expect(between).toEqual(profile);
    await third.unmount();
  });

  it("keeps the last value when the answers come back in the other order", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await change(first, { rememberSubtitleSelections: true });
    await first.unmount();
    await act(async () => answer[1](204));
    await act(async () => answer[0](204));
    // The server applied them in the order they were sent.
    profile = sent()[1];

    const second = await open();
    expect(shown().RememberSubtitleSelections).toBe(true);
    await second.unmount();
  });

  // Jellyfin resets what a write leaves out: one sent alone clears the rest.
  it("sends the whole profile for changes made before its first read landed", async () => {
    profile = { ...profile, SubtitleMode: "Always" };
    let land = () => {};
    landing = new Promise((resolve) => {
      land = resolve;
    });
    const page = await renderHook(() => useMediaPreferences(), { wrapper });
    await act(async () => {
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await act(async () => {
      void page.result.current.updateMediaSettings({
        rememberAudioSelections: false,
      });
    });
    await act(async () => land());
    await waitFor(() => expect(page.result.current.isReady).toBe(true));
    await waitFor(() => expect(answer).toHaveLength(1));

    const both = {
      RememberSubtitleSelections: false,
      RememberAudioSelections: false,
    };
    expect(shown()).toEqual(both);
    await act(async () => answer[0](204));
    expect(profile).toEqual({ ...both, SubtitleMode: "Always" });
    expect(sent()).toHaveLength(1);
    await page.unmount();
  });

  it("never writes the profile of the account switched to during that read", async () => {
    let land = () => {};
    landing = new Promise((resolve) => {
      land = resolve;
    });
    const first = await renderHook(() => useMediaPreferences(), { wrapper });
    await act(async () => {
      void first.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await first.unmount();

    client.clear();
    userId = "user-2";
    profile = { ...profile, SubtitleMode: "Always" };
    landing = undefined;
    const other = await reopen();
    await act(async () => {
      land();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(sent().filter((write) => write.SubtitleMode)).toEqual([]);
    expect(shown().RememberSubtitleSelections).toBe(true);
    await other.unmount();
  });

  it("sends nothing when the profile cannot be read", async () => {
    mock.onGet(/\/Users\/Me$/).reply(500);
    const page = await renderHook(() => useMediaPreferences(), { wrapper });
    await act(async () => {
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });
    await waitFor(() =>
      expect(client.getQueryState(["authUser"])).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(sent()).toEqual([]);
    await page.unmount();
  });

  it("leaves the profile of another account alone", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();

    // As a switch of account does.
    client.clear();
    userId = "user-2";
    const other = await reopen();
    expect(shown().RememberSubtitleSelections).toBe(true);
    await change(other, { rememberAudioSelections: false });
    expect(sent()[1]).toMatchObject({
      RememberSubtitleSelections: true,
      RememberAudioSelections: false,
    });
    await other.unmount();

    await act(async () => answer[0](204));
    const again = await reopen();
    expect(shown()).toEqual({
      RememberSubtitleSelections: true,
      RememberAudioSelections: false,
    });
    await again.unmount();
  });

  // A server restored from another one has the same users, ids included.
  it("leaves the same user of another server alone", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();

    client.clear();
    connectTo("https://restored.example.com", "OTHER_TOKEN");
    const other = await reopen();
    expect(shown().RememberSubtitleSelections).toBe(true);
    await change(other, { rememberAudioSelections: false });
    const restored = {
      RememberSubtitleSelections: true,
      RememberAudioSelections: false,
    };
    expect(sent()[1]).toEqual(restored);
    await act(async () => answer[1](204));
    await other.unmount();

    // The first server answers late.
    await act(async () => answer[0](204));
    profile = restored;
    const again = await open();
    expect(shown()).toEqual(restored);
    await again.unmount();
  });

  it("keeps a change on its way when the app moves to the server's local address", async () => {
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();

    connectTo("http://jellyfin.local:8096", api.accessToken);
    const second = await reopen();
    expect(shown().RememberSubtitleSelections).toBe(false);
    await second.unmount();
    await act(async () => answer[0](204));

    const third = await open();
    expect(shown().RememberSubtitleSelections).toBe(false);
    await third.unmount();
  });

  it("keeps what another client changed while the answer was on its way", async () => {
    profile = { ...profile, SubtitleMode: "Default" };
    const first = await open();
    await change(first, { rememberSubtitleSelections: false });
    await first.unmount();
    // Applied by the server, then the other client's change: read here before
    // the answer comes.
    const held = { ...sent()[0], SubtitleMode: "Always" };
    profile = held;
    const second = await reopen();
    await second.unmount();
    await act(async () => answer[0](204));
    profile = held;

    // The next write goes out with no other read of the profile.
    mock.onGet(/\/Users\/Me$/).networkError();
    const third = await open();
    await change(third, { rememberAudioSelections: false });
    expect(sent()[1]).toEqual({ ...held, RememberAudioSelections: false });
    await third.unmount();
  });

  // Jellyfin replaces the whole profile: composed from the cached one, a write
  // put back what another device had just changed.
  describe("while the profile is being read again", () => {
    const openOverOldProfile = async () => {
      profile = { ...profile, SubtitleMode: "Default" };
      const first = await reopen();
      await first.unmount();
      profile = { ...profile, SubtitleMode: "Always" };
      const land = holdReads();
      const page = await open();
      await act(async () => {
        void page.result.current.updateMediaSettings({
          rememberSubtitleSelections: false,
        });
      });
      return { land, page };
    };

    it("shows a change at once and sends it over what the server holds", async () => {
      const { land, page } = await openOverOldProfile();
      expect(shown().RememberSubtitleSelections).toBe(false);
      await act(async () => land());
      await waitFor(() => expect(sent()).toHaveLength(1));

      expect(sent()[0]).toEqual({
        RememberSubtitleSelections: false,
        RememberAudioSelections: true,
        SubtitleMode: "Always",
      });
      await page.unmount();
    });

    // Sent together, the server could take the older one last.
    it("sends several changes at once, in the last one's write", async () => {
      const { land, page } = await openOverOldProfile();
      await act(async () => {
        void page.result.current.updateMediaSettings({
          rememberSubtitleSelections: true,
          rememberAudioSelections: false,
        });
      });
      await act(async () => land());
      await waitFor(() => expect(sent()).toHaveLength(1));

      expect(sent()[0]).toEqual({
        RememberSubtitleSelections: true,
        RememberAudioSelections: false,
        SubtitleMode: "Always",
      });
      await act(async () => answer[0](204));
      await landed(page);
      expect(shown()).toEqual({
        RememberSubtitleSelections: true,
        RememberAudioSelections: false,
      });
      await page.unmount();
    });

    // The first write's answer cancels the read, and asks for another one.
    it("waits for the next read when an accepted write replaced that one", async () => {
      profile = { ...profile, SubtitleMode: "Default" };
      const first = await reopen();
      await change(first, { rememberSubtitleSelections: false });
      await first.unmount();
      holdReads();
      const second = await open();
      await act(async () => {
        void second.result.current.updateMediaSettings({
          rememberAudioSelections: false,
        });
      });
      await act(async () => {
        answer[0](204);
        // Changed on another device before that second read is served.
        profile = { ...profile, SubtitleMode: "Always" };
        landing = undefined;
      });
      await waitFor(() => expect(sent()).toHaveLength(2));

      expect(sent()[1]).toEqual({
        RememberSubtitleSelections: false,
        RememberAudioSelections: false,
        SubtitleMode: "Always",
      });
      await second.unmount();
    });

    it("stops waiting for a read that never ends", async () => {
      jest.useFakeTimers();
      try {
        const { page } = await openOverOldProfile();
        expect(sent()).toEqual([]);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(PROFILE_READ_WAIT_MS);
        });
        expect(sent()).toHaveLength(1);
        await page.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    // Each change in turn would otherwise hold the ones before it back.
    it("does not wait longer for a change made meanwhile", async () => {
      jest.useFakeTimers();
      try {
        const { page } = await openOverOldProfile();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(PROFILE_READ_WAIT_MS - 1_000);
        });
        await act(async () => {
          void page.result.current.updateMediaSettings({
            rememberAudioSelections: false,
          });
        });
        expect(sent()).toEqual([]);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(1_000);
        });
        expect(sent()).toEqual([
          expect.objectContaining({
            RememberSubtitleSelections: false,
            RememberAudioSelections: false,
          }),
        ]);
        await page.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    it("sends it over the known profile when that read fails", async () => {
      const first = await reopen();
      await first.unmount();
      let fail = () => {};
      mock.onGet(/\/Users\/Me$/).reply(
        () =>
          new Promise((resolve) => {
            fail = () => resolve([500]);
          }),
      );
      const page = await open();
      await act(async () => {
        void page.result.current.updateMediaSettings({
          rememberSubtitleSelections: false,
        });
      });
      await act(async () => fail());

      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toEqual({
        ...profile,
        RememberSubtitleSelections: false,
      });
      await page.unmount();
    });

    it("keeps the change on a screen opened before it could leave", async () => {
      const { land, page } = await openOverOldProfile();
      await page.unmount();
      const second = await open();
      expect(shown().RememberSubtitleSelections).toBe(false);
      await act(async () => land());
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(shown().RememberSubtitleSelections).toBe(false);
      await second.unmount();
    });

    it("never sends the profile of the account signed in meanwhile", async () => {
      const { land, page } = await openOverOldProfile();
      await page.unmount();
      client.clear();
      connectTo("https://restored.example.com", "OTHER_TOKEN");
      profile = { ...profile, SubtitleMode: "None" };
      landing = undefined;
      const other = await reopen();
      await act(async () => {
        land();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(sent().filter((write) => write.SubtitleMode === "None")).toEqual(
        [],
      );
      await other.unmount();
    });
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

describe("a change the profile did not take", () => {
  const NOT_SAVED = "home.settings.profile_not_saved";
  const refusals = () =>
    jest
      .mocked(toast.error)
      .mock.calls.filter(([message]) => message === NOT_SAVED).length;
  const mode = () => store.get(settingsAtom)?.subtitleMode;

  it.each([403, 500])(
    "goes back to the server's value and says so when the write gets a %i",
    async (status) => {
      const page = await reopen();
      await change(page, { rememberSubtitleSelections: false });
      expect(shown().RememberSubtitleSelections).toBe(false);
      expect(refusals()).toBe(0);

      await act(async () => answer[0](status));
      expect(shown().RememberSubtitleSelections).toBe(true);
      expect(refusals()).toBe(1);
      await page.unmount();
    },
  );

  // It showed on the device and was never sent, without a word.
  it("goes back and says so when the server refuses the first read", async () => {
    mock.onGet(/\/Users\/Me$/).reply(403);
    const page = await renderHook(() => useMediaPreferences(), { wrapper });
    await act(async () => {
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: true,
      });
      void page.result.current.updateMediaSettings({
        rememberSubtitleSelections: false,
      });
    });

    await waitFor(() => expect(refusals()).toBeGreaterThan(0));
    expect(shown().RememberSubtitleSelections).toBe(
      defaultValues.rememberSubtitleSelections,
    );
    expect(sent()).toEqual([]);
    await page.unmount();
  });

  // Offline, the setting still decides the tracks of a downloaded film.
  it.each([
    ["with a profile already read", true],
    ["with no profile read yet", false],
  ])("stays on the device without an answer, %s", async (_, known) => {
    let accepted: boolean | undefined;
    if (known) await (await reopen()).unmount();
    mock.onGet(/\/Users\/Me$/).networkError();
    mock.onPost(/\/Configuration/).networkError();
    const page = await renderHook(() => useMediaPreferences(), { wrapper });
    await act(async () => {
      void page.result.current
        .updateMediaSettings({ rememberSubtitleSelections: false })
        .then((done) => {
          accepted = done;
        });
    });

    await waitFor(() => expect(accepted).toBe(false));
    expect(shown().RememberSubtitleSelections).toBe(false);
    expect(refusals()).toBe(0);
    await page.unmount();
  });

  it("takes the value another device gave it, not the one it had here", async () => {
    profile = { ...profile, SubtitleMode: "Default" };
    const page = await reopen();
    await change(page, { subtitleMode: "Always" as Settings["subtitleMode"] });
    profile = { ...profile, SubtitleMode: "Smart" };
    await act(async () => {
      await client.refetchQueries({ queryKey: ["authUser"] });
    });

    await act(async () => answer[0](403));
    expect(mode()).toBe("Smart");
    await page.unmount();
  });

  it("leaves another setting still waiting for its answer", async () => {
    const page = await reopen();
    await change(page, { rememberSubtitleSelections: false });
    await change(page, { rememberAudioSelections: false });

    await act(async () => answer[1](403));
    expect(shown()).toEqual({
      RememberSubtitleSelections: false,
      RememberAudioSelections: true,
    });
    await page.unmount();
  });

  it("goes back to the choice before it while that one still waits", async () => {
    profile = { ...profile, SubtitleMode: "Default" };
    const page = await reopen();
    await change(page, { subtitleMode: "Always" as Settings["subtitleMode"] });
    await change(page, { subtitleMode: "Smart" as Settings["subtitleMode"] });

    await act(async () => answer[1](403));
    expect(mode()).toBe("Always");
    await act(async () => answer[0](403));
    expect(mode()).toBe("Default");
    await page.unmount();
  });

  // What a later write carried along is on the server once that one is accepted.
  it.each([
    ["accepted before the refusal", [1, 0]],
    ["accepted after it", [0, 1]],
  ])(
    "keeps a refused change that the next write carried, %s",
    async (_, order) => {
      const page = await reopen();
      await change(page, { rememberSubtitleSelections: false });
      await change(page, { rememberAudioSelections: false });

      for (const write of order) {
        await act(async () => answer[write](write === 0 ? 403 : 204));
      }
      await landed(page);
      expect(profile).toMatchObject({
        RememberSubtitleSelections: false,
        RememberAudioSelections: false,
      });
      expect(shown()).toEqual(profile);
      expect(refusals()).toBe(0);
      await page.unmount();
    },
  );

  it("goes back whole when every write that carried it was refused", async () => {
    const page = await reopen();
    await change(page, { rememberSubtitleSelections: false });
    await change(page, { rememberAudioSelections: false });
    await act(async () => answer[0](403));
    await act(async () => answer[1](403));

    expect(shown()).toEqual({
      RememberSubtitleSelections: true,
      RememberAudioSelections: true,
    });
    expect(refusals()).toBeGreaterThan(0);
    await page.unmount();
  });

  it("brings a language back whole", async () => {
    const FRENCH = { ThreeLetterISOLanguageName: "fra", Name: "French" };
    mock.onGet(/\/Localization\/Cultures$/).reply(200, [FRENCH]);
    profile = { ...profile, SubtitleLanguagePreference: "fra" };
    const page = await reopen();
    await change(page, { defaultSubtitleLanguage: null });

    await act(async () => answer[0](403));
    expect(store.get(settingsAtom)?.defaultSubtitleLanguage).toEqual(FRENCH);
    await page.unmount();
  });

  // The languages the server names cannot be told without their list.
  it("brings a language back without the list of languages", async () => {
    const FRENCH = { ThreeLetterISOLanguageName: "fra", Name: "French" };
    store.set(settingsAtom, {
      ...defaultValues,
      defaultSubtitleLanguage: FRENCH,
    });
    mock.onGet(/\/Localization\/Cultures$/).reply(500);
    profile = { ...profile, SubtitleLanguagePreference: "fra" };
    const page = await renderHook(() => useMediaPreferences(), { wrapper });
    await waitFor(() =>
      expect(page.result.current.areCulturesPending).toBe(false),
    );
    await change(page, { defaultSubtitleLanguage: null });

    await act(async () => answer[0](403));
    expect(store.get(settingsAtom)?.defaultSubtitleLanguage).toEqual(FRENCH);
    await page.unmount();
  });

  it("goes back when the refused change's follower gets no answer", async () => {
    const page = await reopen();
    await change(page, { rememberSubtitleSelections: false });
    await change(page, { rememberAudioSelections: false });
    await act(async () => answer[0](403));
    await act(async () => answer[1](503));

    expect(shown()).toEqual({
      RememberSubtitleSelections: true,
      RememberAudioSelections: false,
    });
    expect(refusals()).toBe(1);
    await page.unmount();
  });

  // Cloudflare Access, a firewall: Jellyfin was not reached.
  it("stays on the device when a gateway answered in the server's place", async () => {
    let accepted: boolean | undefined;
    const page = await reopen();
    mock.onPost(/\/Configuration/).reply(403, "<!doctype html><p>Blocked</p>", {
      "content-type": "text/html",
    });
    await act(async () => {
      void page.result.current
        .updateMediaSettings({ rememberSubtitleSelections: false })
        .then((done) => {
          accepted = done;
        });
    });

    await waitFor(() => expect(accepted).toBe(false));
    expect(shown().RememberSubtitleSelections).toBe(false);
    expect(refusals()).toBe(0);
    await page.unmount();
  });

  // A captive portal, a proxy whose session ran out: axios resolves these.
  it("does not take a sign-in page for a saved change", async () => {
    const results: boolean[] = [];
    const page = await reopen();
    mock.onPost(/\/Configuration/).reply(200, "<!doctype html><p>Sign in</p>", {
      "content-type": "text/html",
    });
    const write = (isReset: boolean) =>
      act(async () => {
        results.push(
          await page.result.current.updateMediaSettings(
            { rememberSubtitleSelections: false },
            { isReset },
          ),
        );
      });
    await write(true);
    expect(shown().RememberSubtitleSelections).toBe(true);
    await write(false);
    expect(shown().RememberSubtitleSelections).toBe(false);

    expect(results).toEqual([false, false]);
    expect(refusals()).toBe(0);
    await page.unmount();
  });

  it("does not take a sign-in page for the profile", async () => {
    const first = await reopen();
    await first.unmount();
    mock.onGet(/\/Users\/Me$/).reply(200, "<!doctype html><p>Sign in</p>", {
      "content-type": "text/html",
    });
    const page = await open();
    await waitFor(() =>
      expect(client.getQueryState(["authUser"])?.fetchStatus).toBe("idle"),
    );

    expect(client.getQueryData(["authUser"])).toMatchObject({
      Configuration: { RememberSubtitleSelections: true },
    });
    await page.unmount();
  });

  it("leaves an offline choice as it was when a reset gets no answer either", async () => {
    const results: boolean[] = [];
    const page = await reopen();
    mock.onPost(/\/Configuration/).networkError();
    const write = (rememberSubtitleSelections: boolean, isReset: boolean) =>
      act(async () => {
        results.push(
          await page.result.current.updateMediaSettings(
            { rememberSubtitleSelections },
            { isReset },
          ),
        );
      });
    await write(false, false);
    await write(true, true);

    expect(results).toEqual([false, false]);
    expect(shown().RememberSubtitleSelections).toBe(false);
    await page.unmount();
  });

  it("touches nothing of the account signed in since", async () => {
    const page = await reopen();
    await change(page, { rememberSubtitleSelections: false });
    await page.unmount();
    connectTo("https://jellyfin.example.com", "OTHER_TOKEN");

    await act(async () => answer[0](403));
    expect(shown().RememberSubtitleSelections).toBe(false);
    expect(refusals()).toBe(0);
  });
});
