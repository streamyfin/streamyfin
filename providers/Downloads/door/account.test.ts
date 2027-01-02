import type { Api } from "@jellyfin/sdk";
import { File } from "expo-file-system";
import type { ActiveDownload } from "@/modules/background-downloader";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  FILE,
  film,
  given,
  ID,
  kept,
  original,
  REQUEST,
  request,
  SERVER,
  transfer,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { savePendingDownload } from "@/test-utils/pendingDownloads";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import {
  addServerToList,
  updateServerLocalConfig,
} from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import {
  getRecord,
  getRequest,
  putRequest,
  resetStoreCache,
} from "../store/store";
import type { DownloadRequest } from "../store/types";
import { cancelForServer } from "./account";
import { applyNetwork } from "./nativeEvents";
import { watchOpenings } from "./openings";
import {
  deleteTransfer,
  getTransfer,
  listTransferIds,
  putTransfer,
} from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: (...args: unknown[]) => mockStreamUrl(...args),
}));
const VIDEO = `${DOCUMENTS}/film.src.mkv`;
const HOUR_TICKS = 36_000_000_000;
const OTHER_SERVER = "https://other.example.com";
const NEW_LINK = `${SERVER}/Items/film/Download?api_key=NEW`;
const answerWith = (url: string) =>
  mockStreamUrl.mockImplementation(async () => ({
    url,
    mediaSource: original,
  }));

const signIn = (
  Id = "user-1",
  basePath = SERVER,
  ServerId: string | undefined = "server-1",
) => {
  storage.set("token", "token");
  storage.set("serverUrl", basePath);
  store.set(apiAtom, { ...context.api, basePath } as Api);
  store.set(userAtom, { Id, ServerId });
};
/** As the app does: the user leaves first, which is when the door hears of it. */
const signOut = () => {
  storage.remove("token");
  store.set(userAtom, null);
  store.set(apiAtom, null);
};

let stop = () => {};
const watch = () => {
  stop = watchOpenings(() => {});
};
const leaveAndReturn = () => {
  emitAppState("background");
  emitAppState("active");
};
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const listed = (
  itemId = "film",
  overrides: Partial<ActiveDownload> = {},
): ActiveDownload => ({
  taskId: 7,
  url: urlOf(itemId),
  itemId,
  destinationPath: `/documents/${itemId}.src.mkv`,
  state: "running",
  ...overrides,
});
/** What native has. A pause takes a title out of it, with `bytes` kept. */
function inNative(downloads: ActiveDownload[], bytes = 40): void {
  let active = downloads;
  nativeDownloads.setActive(active);
  nativeDownloads.answerPause((path) => {
    const isThere = active.some((one) => one.destinationPath === path);
    active = active.filter((one) => one.destinationPath !== path);
    nativeDownloads.setActive(active);
    return isThere ? bytes : null;
  });
}
const pausedPaths = () =>
  nativeDownloads.callsTo("pauseDownloadTo").map(([, path]) => path);
const everythingStored = () =>
  storage
    .getAllKeys()
    .map((key) => storage.getString(key))
    .join("\n");
const askedBy = (itemId: string, account: Partial<DownloadRequest>) =>
  putRequest(request(itemId, account));

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  nativeDownloads.clear();
  fakeFiles.clear();
  mockStreamUrl.mockReset();
  answerWith(NEW_LINK);
  stubReactNative({ OS: "android" });
  store.set(settingsAtom, null);
  signIn();
});
afterEach(async () => {
  stop();
  stop = () => {};
  await settle();
  jest.restoreAllMocks();
});

describe("signing out", () => {
  test("takes every title out of native, and keeps them in line", async () => {
    given("running", { taskId: 7 });
    given("queued", { itemId: "second" });
    given("waiting", { itemId: "third", waitReason: "server" });
    inNative([
      listed(),
      listed("second", { taskId: -1, state: "queued" }),
      listed("third", { taskId: -1, state: "waiting" }),
    ]);
    watch();
    await settle();

    signOut();
    await settle();

    // Native starts the next title as soon as the running one leaves, so that one goes last.
    expect(pausedPaths()).toEqual([
      "/documents/third.src.mkv",
      "/documents/second.src.mkv",
      FILE,
    ]);
    expect(
      [ID, "second.src", "third.src"].map((id) => getRecord(id)?.state),
    ).toEqual(["queued", "queued", "queued"]);
    expect(kept()).toBe(40);
    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([]);
  });

  // The app can be closed right after: nothing of the account may wait for native to answer.
  test("drops the addresses at once, also one no record names", async () => {
    given("running", { taskId: 7 });
    given("paused", { itemId: "second" });
    putTransfer("orphan.src", transfer("orphan"));
    inNative([listed()]);
    watch();
    await settle();

    signOut();

    expect(listTransferIds()).toEqual([]);
    expect(everythingStored()).not.toContain("/Download");
  });

  // The server's answer is saved with the title, and its links have the token too.
  test("drops the token from what is saved of a title, at once", async () => {
    const source = {
      ...conversion,
      TranscodingUrl: "/videos/film/stream.mp4?mediaSourceId=src&ApiKey=SECRET",
      MediaStreams: [
        {
          Type: "Subtitle" as const,
          Index: 2,
          DeliveryUrl: "/subs/2.srt?api_key=SECRET",
        },
      ],
    };
    given("running", { taskId: 7, source });
    given("failed", {
      itemId: "second",
      source,
      lastError: { code: "http_500", at: 1 },
    });
    inNative([listed()]);
    watch();
    await settle();

    signOut();
    expect(everythingStored()).not.toContain("SECRET");
    await settle();
    expect(everythingStored()).not.toContain("SECRET");
    // Still told as a conversion, which starts over.
    expect(getRecord(ID)?.media?.mediaSource.TranscodingUrl).toContain(
      "mediaSourceId=src",
    );
  });

  // A quote ends a value: taken out of the saved text as it is, it would leave a broken one, and
  // the titles behind it with their token.
  test("drops the token next to a quote, and goes on with the other titles", async () => {
    const TranscodingUrl = '/videos/film/stream.mp4?ApiKey=SECRET"a"';
    given("queued", { source: { ...conversion, TranscodingUrl } });
    given("queued", {
      itemId: "second",
      source: { ...conversion, TranscodingUrl },
    });
    watch();
    await settle();

    signOut();
    await settle();
    expect(everythingStored()).not.toContain("SECRET");
    expect(listTransferIds()).toEqual([]);
  });

  // Its resume data holds the whole request: the address, the token and the proxy's headers.
  test("on iOS, also forgets the bytes that say where they come from", async () => {
    stubReactNative({ OS: "ios" });
    given("running", { taskId: 7 });
    given("paused", { itemId: "second", resume: { keptBytes: 30 } });
    given("failed", {
      itemId: "third",
      lastError: { code: "http-500", at: 1 },
      resume: { keptBytes: 20 },
    });
    inNative([listed()]);
    watch();
    await settle();

    signOut();
    await settle();

    expect(
      nativeDownloads
        .callsTo("forgetPausedDownload")
        .map(([, path]) => path)
        .sort(),
    ).toEqual([FILE, "/documents/second.src.mkv", "/documents/third.src.mkv"]);
    for (const id of [ID, "second.src", "third.src"]) {
      expect(kept(id) ?? 0).toBe(0);
    }
  });

  // A conversion has one new try: the cut would use it up, and the next one be a failure.
  test("on iOS, still gives back the try of a cut when the network turns out to have gone", async () => {
    stubReactNative({ OS: "ios" });
    given("waiting", {
      waitReason: "server",
      source: conversion,
      attempts: 1,
      resume: { keptBytes: 0, cutAt: Date.now() },
    });
    inNative([listed("film", { taskId: -1, state: "waiting" })]);
    watch();
    await settle();

    signOut();
    await settle();
    applyNetwork("none");

    expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 0 });
  });

  test("leaves a paused title paused, a failed one failed and a finished one as it is", async () => {
    given("paused", { resume: { keptBytes: 30 } });
    given("failed", {
      itemId: "second",
      lastError: { code: "http-500", at: 1 },
      resume: { keptBytes: 20 },
    });
    const done = given("done", { itemId: "third" });
    watch();
    await settle();

    signOut();
    await settle();

    expect(getRecord(ID)).toMatchObject({ state: "paused" });
    expect(kept()).toBe(30);
    expect(getRecord("second.src")).toMatchObject({ state: "failed" });
    expect(kept("second.src")).toBe(20);
    expect(getRecord("third.src")).toBe(done);
  });

  test("stops what a pause left in native, and nothing of the music", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.setActive([
      listed(),
      listed("song", { itemId: undefined, taskId: 9 }),
    ]);
    watch();
    await settle();
    nativeDownloads.answerPause(() => {
      throw new Error("no answer");
    });

    signOut();
    await settle();

    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([
      ["cancelDownload", 7],
    ]);
    expect(getRecord(ID)?.state).toBe("queued");
  });

  // Native starts the next one in line by itself, with the token of the account that left.
  test("stops the others when native refuses to stop one", async () => {
    const items = ["film", "second", "third"];
    for (const itemId of items) given("queued", { itemId });
    nativeDownloads.setActive(
      items.map((id) => listed(id, { taskId: -1, state: "queued" })),
    );
    watch();
    await settle();
    nativeDownloads.answerPause(async (path) => {
      if (path === FILE) throw new Error("no answer");
      return null;
    });

    signOut();
    await settle();

    const paths = items.map((id) => `/documents/${id}.src.mkv`);
    // Once by its record, once more as native still lists it.
    expect(pausedPaths().sort()).toEqual([...paths, ...paths].sort());
  });

  test("does not keep the address the server was asked for meanwhile", async () => {
    given("queued");
    let answer = (_link: unknown) => {};
    mockStreamUrl.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    deleteTransfer(ID);
    watch();
    await settle();

    signOut();
    answer({ url: NEW_LINK, mediaSource: original });
    await settle();

    expect(listTransferIds()).toEqual([]);
    expect(enqueued()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("is noticed at launch, when the app was closed before native had let go", async () => {
    signOut();
    given("running", { taskId: 7 });
    inNative([listed()]);
    watch();
    await settle();

    expect(listTransferIds()).toEqual([]);
    expect(pausedPaths()).toEqual([FILE]);
  });

  test("is not what a launch looks like before the session is read", async () => {
    store.set(userAtom, null);
    store.set(apiAtom, null);
    given("running", { taskId: 7 });
    inNative([listed()]);
    watch();
    await settle();

    expect(listTransferIds()).toEqual([ID]);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is not what a move to another address of the server is", async () => {
    given("running", { taskId: 7 });
    inNative([listed()]);
    watch();
    await settle();

    store.set(apiAtom, { ...context.api, basePath: "http://10.0.0.2" } as Api);
    await settle();

    expect(getTransfer(ID)?.url).toBe(urlOf("film"));
    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("signing in", () => {
  /** A film the account of `signIn()` was downloading when it signed out. */
  async function leftBehind(): Promise<void> {
    given("running", { taskId: 7 });
    inNative([listed()]);
    watch();
    await settle();
    signOut();
    await settle();
    nativeDownloads.clear();
  }

  test("again goes on from the bytes kept, with a new address", async () => {
    await leftBehind();

    signIn();
    await settle();

    expect(enqueued()).toEqual([{ url: NEW_LINK, path: FILE, keptBytes: 40 }]);
    expect(getTransfer(ID)?.url).toBe(NEW_LINK);
  });

  test.each([
    ["another account of the server", "user-2", SERVER, "server-1"],
    ["the same user on a copy of the server", "user-1", SERVER, "server-2"],
    ["another server", "user-9", OTHER_SERVER, "server-9"],
  ])(
    "as %s leaves the title in line, and asks nothing for it",
    async (_case, user, server, serverId) => {
      await leftBehind();

      signIn(user, server, serverId);
      await settle();
      expect(mockStreamUrl).not.toHaveBeenCalled();
      expect(nativeDownloads.calls()).toEqual([]);
      expect(getRecord(ID)?.state).toBe("queued");

      signOut();
      signIn();
      await settle();
      expect(enqueued()).toEqual([
        expect.objectContaining({ url: NEW_LINK, keptBytes: 40 }),
      ]);
    },
  );

  test("as another account without signing out stops the titles of the first", async () => {
    given("running", { taskId: 7 });
    inNative([listed()]);
    watch();
    await settle();

    signIn("user-2");
    await settle();

    expect(pausedPaths()).toEqual([FILE]);
    expect(listTransferIds()).toEqual([]);
    expect(enqueued()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("waits for native to let go of what the sign-out stopped", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.setActive([listed()]);
    watch();
    await settle();
    let letGo = () => {};
    nativeDownloads.answerPause(
      () =>
        new Promise((resolve) => {
          letGo = () => {
            nativeDownloads.setActive([]);
            resolve(40);
          };
        }),
    );

    signOut();
    signIn();
    await settle();
    expect(enqueued()).toEqual([]);

    letGo();
    await settle();
    expect(enqueued()).toEqual([
      expect.objectContaining({ url: NEW_LINK, keptBytes: 40 }),
    ]);
  });

  test("stops a title of another account that native still has, and drops its token", async () => {
    const TranscodingUrl = "/videos/film/stream.mp4?ApiKey=SECRET";
    given("running", { taskId: 7, source: { ...conversion, TranscodingUrl } });
    askedBy("film", { userId: "user-2" });
    inNative([listed()]);
    watch();
    await settle();

    expect(pausedPaths()).toEqual([FILE]);
    expect(listTransferIds()).toEqual([]);
    expect(everythingStored()).not.toContain("SECRET");
    expect(getRecord(ID)?.state).toBe("queued");
  });

  // Left by a version that let it go on: it ended short once its account had gone.
  test.each([
    // In line again with its new try, for the return of its account.
    ["running", "queued"],
    ["paused", "paused"],
  ] as const)(
    "drops the token of a title of another account whose video is cut short: %s",
    async (state, after) => {
      const TranscodingUrl = "/videos/film/stream.mp4?ApiKey=SECRET";
      const source = {
        ...conversion,
        TranscodingUrl,
        RunTimeTicks: HOUR_TICKS,
      };
      given(state, { source });
      askedBy("film", { userId: "user-2" });
      fakeFiles.add(VIDEO);
      fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 600 }));
      watch();
      await settle();

      expect(getRecord(ID)?.state).toBe(after);
      expect(new File(VIDEO).exists).toBe(false);
      expect(everythingStored()).not.toContain("SECRET");
    },
  );
});

// Carried over from a version that did not note who asked.
describe("a title without an account", () => {
  const withoutAccount = (serverUrl?: string) =>
    askedBy("film", { userId: undefined, serverId: undefined, serverUrl });
  const accountOf = () => {
    const { serverId, userId } = getRequest(REQUEST) ?? {};
    return { serverId, userId };
  };

  test("is of the first account signed in on the server of its address, for good", async () => {
    given("queued");
    withoutAccount(`${SERVER}/Items/film/Download`);
    signIn("user-9", OTHER_SERVER, "server-9");
    watch();
    await settle();
    expect(accountOf()).toEqual({ serverId: undefined, userId: undefined });
    expect(enqueued()).toEqual([]);

    signOut();
    signIn("user-2");
    await settle();
    expect(accountOf()).toEqual({ serverId: "server-1", userId: "user-2" });

    signOut();
    signIn("user-3");
    await settle();
    expect(accountOf()).toEqual({ serverId: "server-1", userId: "user-2" });
  });

  // Its address leaves the device, and the title would then pass for one of any server.
  test("still says its server once its address is gone, without the token", async () => {
    given("queued");
    withoutAccount();
    putTransfer(ID, { ...transfer(), url: `${urlOf("film")}?api_key=OLD` });
    signIn("user-9", OTHER_SERVER, "server-9");
    watch();
    await settle();
    leaveAndReturn();
    await settle();
    expect(accountOf().userId).toBeUndefined();
    expect(everythingStored()).not.toContain("OLD");

    signOut();
    signIn("user-2");
    await settle();
    expect(accountOf().userId).toBe("user-2");
  });

  // Else the one signed in would download with the rights of whoever asked in that version.
  test("goes on with a new address when its own is of another account", async () => {
    given("running", { taskId: 7 });
    given("queued", { itemId: "second" });
    for (const itemId of ["film", "second"]) {
      askedBy(itemId, { userId: undefined, serverUrl: undefined });
      putTransfer(`${itemId}.src`, {
        ...transfer(itemId),
        url: `${urlOf(itemId)}?api_key=OLD`,
      });
    }
    inNative([listed()]);
    watch();
    await settle();

    expect(accountOf().userId).toBe("user-1");
    expect(pausedPaths()).toEqual([FILE]);
    expect(enqueued().map(({ url }) => url)).toEqual([NEW_LINK, NEW_LINK]);
    expect(kept()).toBe(40);
    expect(everythingStored()).not.toContain("OLD");
  });

  test("can have been asked for on the local address of the server", async () => {
    addServerToList(SERVER);
    updateServerLocalConfig(SERVER, {
      localUrl: "http://10.0.0.2:8096",
      homeWifiSSIDs: [],
      enabled: true,
    });
    given("queued");
    withoutAccount("http://10.0.0.2:8096/Items/film/Download");
    watch();
    await settle();
    expect(accountOf().userId).toBe("user-1");
  });
});

describe("the list an earlier version left", () => {
  const leavePending = (itemId = "film") =>
    savePendingDownload({
      itemId,
      status: "queued",
      enqueuedAt: "2026-12-20T10:00:00.000Z",
      inputUrl: `${urlOf(itemId)}?api_key=OLD`,
      videoFileName: `${itemId}.src.mkv`,
      item: { ...film, Id: itemId },
      mediaSource: original,
      maxBitrate: { key: "Max", value: undefined },
      deviceId: "device-1",
    });

  test("goes at the sign-out, and its titles go on once signed in again", async () => {
    leavePending();
    watch();
    await settle();
    signOut();
    await settle();
    expect(everythingStored()).not.toMatch(/OLD|\/Download/);
    expect(getRecord(ID)?.state).toBe("queued");

    nativeDownloads.clear();
    signIn();
    await settle();
    expect(enqueued()).toEqual([expect.objectContaining({ url: NEW_LINK })]);
  });

  // Signed out before the update, or refused by the server before the first opening came to it.
  test("is carried over first when nobody had signed in since the update", async () => {
    signOut();
    leavePending();
    watch();
    await settle();
    expect(everythingStored()).not.toMatch(/OLD/);

    signIn("user-9", OTHER_SERVER, "server-9");
    await settle();
    expect(enqueued()).toEqual([]);

    signOut();
    signIn();
    await settle();
    expect(getRequest(REQUEST)?.userId).toBe("user-1");
    expect(enqueued()).toEqual([expect.objectContaining({ url: NEW_LINK })]);
  });

  test("stays when the phone has no room to carry it over", async () => {
    signOut();
    leavePending();
    const { freeSpace } = fillDisk();
    watch();
    await settle();
    freeSpace();
    expect(getRecord(ID)).toBeUndefined();

    signIn();
    await settle();
    expect(getRecord(ID)?.state).toBe("queued");
  });
});

describe("removing a server from the list", () => {
  test("gives up what is not finished there, and only there", () => {
    given("queued");
    given("paused", { itemId: "second" });
    given("failed", {
      itemId: "third",
      lastError: { code: "http-500", at: 1 },
    });
    given("done", { itemId: "fourth" });
    given("queued", { itemId: "elsewhere" });
    askedBy("elsewhere", { serverUrl: OTHER_SERVER });

    cancelForServer(SERVER);

    expect(
      [ID, "second.src", "third.src", "fourth.src", "elsewhere.src"].map(
        (id) => getRecord(id)?.state,
      ),
    ).toEqual([undefined, undefined, undefined, "done", "queued"]);
    expect(getRequest(REQUEST)).toBeUndefined();
    expect(getRequest("movie:fourth:src")).toBeDefined();
    expect(listTransferIds()).toEqual(["elsewhere.src"]);
  });

  test("leaves those of another saved server under its address", () => {
    addServerToList(`${SERVER}/second`);
    given("queued");
    given("queued", { itemId: "second" });
    askedBy("second", { serverUrl: `${SERVER}/second` });

    cancelForServer(SERVER);

    expect(getRecord(ID)).toBeUndefined();
    expect(getRecord("second.src")).toBeDefined();
  });

  // Carried over with nobody signed in: all that says its server is the address of its file.
  test("leaves those of a longer address, told by the address of a file", () => {
    addServerToList(SERVER);
    addServerToList(`${SERVER}/second`);
    given("queued");
    given("queued", { itemId: "second" });
    for (const id of ["film", "second"]) {
      askedBy(id, { serverUrl: `${SERVER}/second/Items/${id}/Download` });
    }

    cancelForServer(SERVER);
    expect(getRecord(ID)).toBeDefined();

    cancelForServer(`${SERVER}/second`);
    expect(getRecord(ID)).toBeUndefined();
  });

  test("goes on when one title cannot be removed", () => {
    given("paused");
    given("paused", { itemId: "second" });
    jest.spyOn(storage, "remove").mockImplementationOnce(() => {
      throw new Error("no room");
    });

    cancelForServer(SERVER);

    expect(getRecord("second.src")).toBeUndefined();
  });

  test("does nothing on TV", () => {
    stubReactNative({ isTV: true });
    given("queued");
    cancelForServer(SERVER);
    expect(getRecord(ID)).toBeDefined();
  });
});
