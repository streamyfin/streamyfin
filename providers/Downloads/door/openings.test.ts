import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";
import {
  DOWNLOAD_ADDRESS_TIMEOUT_MS,
  DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  DOWNLOAD_PENDING_CARRIED_KEY,
} from "@/constants/Downloads";
import type { ManagedDownloadOptions } from "@/modules/background-downloader";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  film,
  given,
  ID,
  original,
  request,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { savePendingDownload } from "@/test-utils/pendingDownloads";
import {
  appStateRemovalCount,
  emitAppState,
  stubReactNative,
} from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { AudioTranscodeMode, settingsAtom } from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { getRecord, putRequest, resetStoreCache } from "../store/store";
import { pauseDownloads, resumeDownloads } from "./door";
import { applyCompleted, applyRetrying, applyStarted } from "./nativeEvents";
import { currentDoorContext, watchOpenings } from "./openings";
import type { Settled } from "./reconcile";
import { deleteTransfer } from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: (...args: unknown[]) => mockStreamUrl(...args),
}));
const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    response: { status },
  });

const native = jest.requireMock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
).default;

// The door listens to the system once, from the first time it asks.
currentDoorContext();
const sayNetwork = jest.mocked(NetInfo.addEventListener).mock.calls[0][0];
const say = (isConnected: boolean) =>
  sayNetwork({
    type: isConnected ? "wifi" : "none",
    isConnected,
    details: isConnected ? { isConnectionExpensive: false } : null,
  } as NetInfoState);

let stop = () => {};
/** Watches as the app does. The result fills up as openings are settled. */
function watch(): Settled[] {
  const settled: Settled[] = [];
  stop = watchOpenings((result) => settled.push(result));
  return settled;
}
/** Lets what an opening started come to its end. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
const signIn = () => {
  store.set(apiAtom, context.api);
  store.set(userAtom, { Id: "user-1" });
};
const signOut = () => {
  store.set(apiAtom, null);
  store.set(userAtom, null);
};
const leaveAndReturn = () => {
  emitAppState("inactive");
  emitAppState("background");
  emitAppState("active");
};
/** A film the previous version of the app had not finished. */
const leavePending = () =>
  savePendingDownload({
    itemId: "film",
    status: "queued",
    enqueuedAt: "2026-12-20T10:00:00.000Z",
    inputUrl: urlOf("film"),
    videoFileName: "a_film.mp4",
    item: film,
    mediaSource: original,
    maxBitrate: { key: "Max", value: undefined },
    deviceId: "device-1",
  });
const arrived = () => {
  fakeFiles.add(`${DOCUMENTS}/film.src.mkv`);
  fakeFiles.setSize(`${DOCUMENTS}/film.src.mkv`, 1024);
};

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
  stubReactNative();
  store.set(settingsAtom, null);
  signIn();
});
afterEach(async () => {
  stop();
  stop = () => {};
  await settle();
  jest.restoreAllMocks();
});

describe("what the door knows of the session", () => {
  test("is what the app holds now", async () => {
    store.set(settingsAtom, {
      audioTranscodeMode: AudioTranscodeMode.ForceStereo,
    });
    expect(currentDoorContext()).toMatchObject({
      api: context.api,
      userId: "user-1",
      audioMode: AudioTranscodeMode.ForceStereo,
    });
    signOut();
    expect(currentDoorContext()).toMatchObject({
      api: null,
      userId: undefined,
    });
  });
});

describe("an opening of the app", () => {
  test("carries over what the previous version left, then compares with native", async () => {
    leavePending();
    const settled = watch();
    await settle();

    expect(getRecord(ID)?.state).toBe("queued");
    expect(storage.getBoolean(DOWNLOAD_PENDING_CARRIED_KEY)).toBe(true);
    // Given to native by the comparison, which found it in the store.
    expect(enqueued()).toEqual([
      expect.objectContaining({ url: urlOf("film") }),
    ]);
    // Before it is given, so that its card shows, and after.
    expect(settled).toEqual([
      { finished: [], failed: [] },
      { finished: [], failed: [] },
    ]);
  });

  test("compares with native even when the storage refuses the carry-over", async () => {
    leavePending();
    const { freeSpace } = fillDisk();
    const settled = watch();
    await settle();
    freeSpace();

    expect(jest.mocked(writeErrorLog).mock.calls.map(([line]) => line)).toEqual(
      expect.arrayContaining(["Could not carry over the waiting downloads"]),
    );
    expect(settled).toHaveLength(1);
    expect(getRecord(ID)).toBeUndefined();

    // The refusal is made up for at the next return.
    leaveAndReturn();
    await settle();
    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("tells what ended without the app, once", async () => {
    given("running");
    arrived();
    const settled = watch();
    leaveAndReturn();
    await settle();

    expect(settled).toEqual([
      { finished: [expect.objectContaining({ id: ID })], failed: [] },
      { finished: [], failed: [] },
    ]);
  });

  // A title that lost its address asks the server for another, which can take minutes to give up.
  test("does not wait for the server to show what is here", async () => {
    given("queued", { itemId: "refused" });
    deleteTransfer("refused.src");
    given("running");
    arrived();
    let answer = (_error: Error) => {};
    mockStreamUrl.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          answer = reject;
        }),
    );
    const settled = watch();
    await settle();
    expect(settled).toEqual([
      { finished: [expect.objectContaining({ id: ID })], failed: [] },
    ]);

    // Told on its own, and what was told before is not told again.
    answer(httpError(404));
    await settle();
    expect(settled.slice(1)).toEqual([
      {
        finished: [],
        failed: [expect.objectContaining({ itemId: "refused" })],
      },
    ]);
  });

  test("does not hold back the next one when the server takes the question and never answers", async () => {
    jest.useFakeTimers();
    try {
      given("queued");
      deleteTransfer(ID);
      mockStreamUrl.mockImplementation(
        (_params: unknown, signal?: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("canceled")),
            );
          }),
      );
      const compared = jest.spyOn(native, "getActiveDownloads");
      watch();
      await jest.advanceTimersByTimeAsync(DOWNLOAD_ADDRESS_TIMEOUT_MS - 1);
      leaveAndReturn();
      await jest.advanceTimersByTimeAsync(0);
      expect(compared).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);

      expect(compared).toHaveBeenCalledTimes(2);
      // Like a server that cannot be reached: no try is lost, and it is asked again.
      expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 0 });
      expect(mockStreamUrl).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(DOWNLOAD_ADDRESS_TIMEOUT_MS);
    } finally {
      jest.useRealTimers();
    }
  });

  // On a full phone every opening ended there, before the removals that make room.
  test("compares with native when it cannot note who asked", async () => {
    given("running", { taskId: 7 });
    putRequest(request("film", { serverUrl: undefined }));
    const { freeSpace } = fillDisk();
    const settled = watch();
    await settle();
    freeSpace();
    expect(settled).not.toEqual([]);
  });

  test("ends all the same when native could not be asked, with nothing to tell", async () => {
    given("running");
    const asked = jest
      .spyOn(native, "getActiveDownloads")
      .mockRejectedValue(new Error("no answer"));
    const settled = watch();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([{ finished: [], failed: [] }]);
  });

  test("stops there when the user signs out meanwhile", async () => {
    leavePending();
    jest.mocked(NetInfo.refresh).mockImplementationOnce(async () => {
      signOut();
      throw new Error("no answer");
    });
    const onSettled = jest.fn();
    stop = watchOpenings(onSettled);
    await settle();
    // Carried over by the sign-out, for its account to go on with.
    expect(getRecord(ID)?.state).toBe("queued");
    expect(enqueued()).toEqual([]);
    // Only for the cards of the account that left to go.
    expect(onSettled.mock.calls).toEqual([[{ finished: [], failed: [] }]]);
  });

  test("asks for the network first: it can have changed while the app was away", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.setActive([]);
    jest.mocked(NetInfo.refresh).mockResolvedValueOnce({
      type: "none",
      isConnected: false,
      details: null,
    } as Awaited<ReturnType<typeof NetInfo.refresh>>);
    watch();
    await settle();
    expect(getRecord(ID)).toMatchObject({
      state: "waiting",
      waitReason: "network",
    });
  });
});

describe("the app is opened", () => {
  const openings = () => jest.spyOn(native, "getActiveDownloads");

  test("at launch and at each return to the front", async () => {
    const asked = openings();
    watch();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
    leaveAndReturn();
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  // iOS goes through inactive for a call, a banner or the control center.
  test("not when it never left the screen", async () => {
    const asked = openings();
    watch();
    leaveAndReturn();
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
    emitAppState("inactive");
    emitAppState("active");
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  test("once the session is known, and again for another one", async () => {
    signOut();
    // Without it, the launch is one of somebody who signed out.
    storage.set("token", "token");
    leavePending();
    const asked = openings();
    watch();
    leaveAndReturn();
    await settle();
    expect(asked).not.toHaveBeenCalled();
    expect(getRecord(ID)).toBeUndefined();

    signIn();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(getRecord(ID)).toBeDefined();

    store.set(userAtom, { Id: "user-1", Name: "Renamed" });
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);

    // Once to stop the downloads of the first, once for the opening.
    store.set(userAtom, { Id: "user-2" });
    await settle();
    expect(asked).toHaveBeenCalledTimes(3);
  });

  // The next opening can wait minutes for one still asking its server: the cards of the account
  // that left stayed until then, for the next one to cancel.
  test("and the cards are told to go as soon as the account leaves", async () => {
    const onSettled = jest.fn();
    stop = watchOpenings(onSettled);
    await settle();
    onSettled.mockClear();
    let answer = () => {};
    jest.mocked(NetInfo.refresh).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        answer = () => reject(new Error("no answer"));
      }),
    );
    leaveAndReturn();
    await settle();

    store.set(userAtom, { Id: "user-2" });
    expect(onSettled.mock.calls).toEqual([[{ finished: [], failed: [] }]]);
    answer();
  });

  test("never on TV", async () => {
    stubReactNative({ isTV: true });
    const asked = openings();
    watch();
    leaveAndReturn();
    await settle();
    expect(asked).not.toHaveBeenCalled();
  });

  test("no more once nobody watches", async () => {
    const asked = openings();
    watch();
    await settle();
    stop();
    expect(appStateRemovalCount()).toBe(1);
    leaveAndReturn();
    signOut();
    signIn();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

// The transfer breaks first, and the system says why a moment later.
describe("a conversion cut on the way", () => {
  const source = { ...conversion, RunTimeTicks: 36_000_000_000 };
  const cut = async () => {
    given("running", { source, taskId: 7 });
    nativeDownloads.setActive([
      { taskId: 7, itemId: "film", url: urlOf("film"), state: "running" },
    ]);
    watch();
    await settle();
    applyRetrying(
      {
        taskId: 7,
        itemId: "film",
        failure: { kind: "cut" },
        keptBytes: 0,
        retryAt: Date.now() + 1_000,
      },
      currentDoorContext(),
    );
    expect(getRecord(ID)?.attempts).toBe(1);
  };
  const limitOnceResumed = async () => {
    await pauseDownloads();
    await resumeDownloads(currentDoorContext());
    const [call] = nativeDownloads.callsTo("enqueueDownload");
    return (call?.[5] as ManagedDownloadOptions | undefined)?.retry.limit;
  };
  afterEach(() => say(true));

  test("keeps its new try when the network was gone", async () => {
    await cut();
    say(false);
    say(true);
    expect(await limitOnceResumed()).toBe(1);
  });

  test("keeps it too when the network goes while it is paused", async () => {
    await cut();
    await pauseDownloads();
    say(false);
    say(true);
    expect(await limitOnceResumed()).toBe(1);
  });

  // iOS leaves the new try running, to wait for the network by itself.
  test("keeps it when the network goes once the new try runs", async () => {
    await cut();
    applyStarted(
      { taskId: 7, itemId: "film", url: urlOf("film") },
      currentDoorContext(),
    );
    say(false);
    expect(getRecord(ID)).toMatchObject({ state: "running", attempts: 0 });
  });

  // Native tells each failure once: a record changed meanwhile would be passed over.
  test("still fails when the network goes while native is asked", async () => {
    await cut();
    nativeDownloads.setActive([]);
    jest.spyOn(native, "takeFailedDownloads").mockImplementation(async () => {
      say(false);
      return [
        {
          itemId: "film",
          destinationPath: "/documents/film.src.mkv",
          failure: { kind: "other" },
          keptBytes: 0,
          failedAt: Date.now() + 1,
        },
      ];
    });
    leaveAndReturn();
    await settle();
    expect(getRecord(ID)?.state).toBe("failed");
  });

  // Passed over at that moment, the loss is heard once the comparison is done.
  test.each([
    ["answers", async () => []],
    [
      "cannot be asked",
      async () => {
        throw new Error("busy");
      },
    ],
  ])(
    "keeps it when the network goes and comes back while native %s",
    async (_label, answer) => {
      await cut();
      jest
        .spyOn(native, "takeFailedDownloads")
        .mockImplementationOnce(async () => {
          say(false);
          say(true);
          expect(getRecord(ID)?.attempts).toBe(1);
          return answer();
        });
      leaveAndReturn();
      await settle();
      expect(getRecord(ID)?.attempts).toBe(0);
    },
  );

  // The cut is recent when the loss is heard, and no longer when native answers at last.
  test("keeps it when native is slow to answer", async () => {
    await cut();
    jest
      .spyOn(native, "takeFailedDownloads")
      .mockImplementationOnce(async () => {
        say(false);
        say(true);
        const answeredAt = Date.now() + DOWNLOAD_NETWORK_LOSS_GRACE_MS + 1_000;
        jest.spyOn(Date, "now").mockReturnValue(answeredAt);
        return [];
      });
    leaveAndReturn();
    await settle();
    expect(getRecord(ID)?.attempts).toBe(0);
  });

  // The title is handed over right after the comparison, with the tries it has left.
  test("is handed over with it when native no longer has the title", async () => {
    await cut();
    nativeDownloads.setActive([]);
    jest
      .spyOn(native, "takeFailedDownloads")
      .mockImplementationOnce(async () => {
        say(false);
        say(true);
        return [];
      });
    leaveAndReturn();
    await settle();
    const [call] = nativeDownloads.callsTo("enqueueDownload");
    const options = call?.[5] as ManagedDownloadOptions | undefined;
    expect(options?.retry.limit).toBe(1);
  });

  // Its video is found cut short by the very comparison the loss was heard in.
  test("still has it for a short file found once native has answered", async () => {
    await cut();
    nativeDownloads.setActive([]);
    const video = `${DOCUMENTS}/film.src.mkv`;
    fakeFiles.add(video);
    fakeFiles.setContent(video, transcodedMp4({ mediaSeconds: 600 }));
    mockStreamUrl.mockResolvedValue({
      url: `${urlOf("film")}?again=1`,
      mediaSource: source,
    });
    jest
      .spyOn(native, "takeFailedDownloads")
      .mockImplementationOnce(async () => {
        say(false);
        say(true);
        return [];
      });
    leaveAndReturn();
    await settle();
    expect(getRecord(ID)?.state).not.toBe("failed");
    expect(enqueued()).toHaveLength(1);
  });

  test("still has it for a file that then ends short", async () => {
    await cut();
    say(false);
    say(true);
    const video = `${DOCUMENTS}/film.src.mkv`;
    fakeFiles.add(video);
    fakeFiles.setContent(video, transcodedMp4({ mediaSeconds: 600 }));
    mockStreamUrl.mockResolvedValue({
      url: `${urlOf("film")}?again=1`,
      mediaSource: source,
    });
    const record = await applyCompleted(
      { taskId: 7, itemId: "film", filePath: video, url: urlOf("film") },
      currentDoorContext(),
    );
    expect(record?.state).toBe("queued");
    expect(enqueued()).toHaveLength(1);
  });

  test("has used it when the network was there", async () => {
    await cut();
    expect(await limitOnceResumed()).toBe(0);
  });

  test("is left as it is once nobody watches", async () => {
    await cut();
    stop();
    say(false);
    expect(getRecord(ID)?.attempts).toBe(1);
  });
});
