import { renderHook, waitFor } from "@testing-library/react-native";
import {
  type AskedDownload,
  putOnItsWay,
} from "@/test-utils/downloadsOnTheirWay";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";

const mockGetActiveDownloads = jest.fn();
const mockEnqueueDownload = jest.fn();
const mockCancelQueuedDownload = jest.fn();
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  managedDownload: (options: unknown) => options,
  default: {
    takeFailedDownloads: async () => [],
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: (...args: unknown[]) => mockEnqueueDownload(...args),
    cancelQueuedDownload: (url: string) => mockCancelQueuedDownload(url),
  },
}));
const mockProxyHeaders = { "X-Proxy-Auth": "proxy" };
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: (url: string) =>
    url.includes("/proxied") ? mockProxyHeaders : undefined,
}));

import { apiAtom, userAtom } from "@/utils/atoms/api";
import { store } from "@/utils/store";
import { resetStoreCache } from "../store/store";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const SERVER = "https://jellyfin.example.com";
const AUTHORIZATION = {
  Authorization: 'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
};

const urlOf = (itemId: string, server = SERVER, token = "SECRET_TOKEN") =>
  `${server}/Videos/${itemId}/stream.mp4?ApiKey=${token}`;

const ELSEWHERE = urlOf("elsewhere", "https://other.example");
const OTHER_ACCOUNT = urlOf("other-account", SERVER, "OTHER_TOKEN");

const waiting = (itemId: string, inputUrl = urlOf(itemId)): AskedDownload => ({
  itemId,
  status: "queued",
  enqueuedAt: "2026-12-23T12:00:00.000Z",
  inputUrl,
  videoFileName: `${itemId}.mp4`,
  item: { Id: itemId, Type: "Movie" },
  mediaSource: {},
  maxBitrate: { key: "8 Mb/s", value: 8_000_000 },
  deviceId: "device-1",
});

// The hook settles the records once per JS runtime, so every case shares its one run.
describe("the headers of a download handed back to native", () => {
  // Jest clears the mocks before each test, so what the run did is kept here.
  const sentHeaders = new Map<string, unknown>();
  const takenOutOfQueue: string[] = [];

  beforeAll(async () => {
    clearMmkv();
    resetStoreCache();
    jest.spyOn(console, "log").mockImplementation(() => {});
    store.set(apiAtom, makeApi());
    store.set(userAtom, { Id: "user-1" });

    putOnItsWay(waiting("lost"));
    putOnItsWay(waiting("proxied-lost"));
    putOnItsWay(waiting("elsewhere", ELSEWHERE));
    putOnItsWay(waiting("other-account", OTHER_ACCOUNT));
    putOnItsWay(waiting("queued"));
    putOnItsWay(waiting("proxied-queued"));

    mockGetActiveDownloads.mockResolvedValue(
      ["queued", "proxied-queued"].map((itemId) => ({
        taskId: -1,
        itemId,
        url: urlOf(itemId),
        state: "queued",
      })),
    );
    mockCancelQueuedDownload.mockImplementation((url: string) =>
      takenOutOfQueue.push(url),
    );
    mockEnqueueDownload.mockImplementation(
      async (url: string, _destination, _metadata, headers) => {
        sentHeaders.set(url, headers);
        return -1;
      },
    );

    const setProcesses = jest.fn();
    await renderHook(() => useDownloadReconciliation({ setProcesses }));
    await waitFor(() => expect(setProcesses).toHaveBeenCalled());
  });

  afterAll(() => {
    store.set(apiAtom, null);
    store.set(userAtom, null);
    jest.restoreAllMocks();
  });

  // Cloudflare cuts a long conversion that is asked for without it.
  it("include Authorization when native lost it", () => {
    expect(sentHeaders.get(urlOf("lost"))).toEqual(AUTHORIZATION);
  });

  it.each(["proxied-lost", "proxied-queued"])(
    "include Authorization next to the proxy headers, for %s",
    (itemId) => {
      expect(sentHeaders.get(urlOf(itemId))).toEqual({
        ...mockProxyHeaders,
        ...AUTHORIZATION,
      });
    },
  );

  // The header wins over the token in the link: a download another account started would be asked
  // for with the rights of the one signed in now.
  it.each([
    ["a server that is not the connected one", ELSEWHERE],
    ["a download of another account", OTHER_ACCOUNT],
  ])("leave Authorization out for %s", (_label, url) => {
    expect(sentHeaders.has(url)).toBe(true);
    expect(sentHeaders.get(url)).toBeUndefined();
  });

  // Only proxy headers are worth asking native again for, and it keeps the place of the download.
  it("take no download out of the native queue", () => {
    expect(takenOutOfQueue).toEqual([]);
    expect(sentHeaders.has(urlOf("queued"))).toBe(false);
  });
});
