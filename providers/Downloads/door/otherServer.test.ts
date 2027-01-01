import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  given,
  ID,
  REQUEST,
  SERVER,
} from "@/test-utils/downloadDoor";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { updateServerCustomHeaders } from "@/utils/secureCredentials";
import {
  getRecord,
  getRequest,
  putRequest,
  resetStoreCache,
} from "../store/store";
import { applyError } from "./nativeEvents";
import { reconcile } from "./reconcile";
import { putTransfer } from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);

const A = {
  server: "https://a.example",
  token: "TOKEN_OF_A",
  proxy: { "X-Proxy": "PROXY_OF_A" },
};
/** The connected one, as `makeApi` builds it. */
const B = {
  server: SERVER,
  token: "SECRET_TOKEN",
  proxy: { "X-Proxy": "PROXY_OF_B" },
};
const LINK_OF_A = `${A.server}/videos/film/stream.mp4?ApiKey=${A.token}`;

/** A film of the account signed in on B, whose address is still the one it had on A. */
function filmOfA() {
  const answer = {
    MediaSources: [
      {
        ...conversion,
        TranscodingUrl: `/videos/film/stream.mp4?ApiKey=${B.token}`,
      },
    ],
  };
  const api = makeApi(answer);
  given("running", {
    taskId: 7,
    source: {
      ...conversion,
      TranscodingUrl: `/videos/film/stream.mp4?ApiKey=${A.token}`,
    },
  });
  putTransfer(ID, {
    url: LINK_OF_A,
    deviceId: "device-1",
    maxBitrate: { key: "Max", value: undefined },
    taskId: 7,
  });
  return { api, contextOfB: { ...context, api } };
}
const handedOver = () => {
  const [, url, , , headers] = nativeDownloads.callsTo("enqueueDownload")[0]!;
  return { url, headers };
};

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  nativeDownloads.clear();
  for (const { server, proxy } of [A, B]) {
    updateServerCustomHeaders(
      server,
      Object.entries(proxy).map(([key, value]) => ({
        key,
        value,
        enabled: true,
      })),
    );
  }
});

describe("a title whose address is on another server than the connected one", () => {
  test("goes back to its own, with nothing of the connected one", async () => {
    const { api, contextOfB } = filmOfA();

    await reconcile(contextOfB);

    expect(handedOver()).toEqual({ url: LINK_OF_A, headers: A.proxy });
    expect(api.mock.history).toHaveLength(0);
  });

  test("asks the connected one for an address with nothing of its own", async () => {
    const { api, contextOfB } = filmOfA();

    await applyError(
      {
        itemId: "film",
        taskId: 7,
        error: "refused",
        failure: { kind: "http", status: 401 },
        keptBytes: 0,
      },
      contextOfB,
    );

    const asked = api.mock.history.map(({ baseURL, url, headers, data }) =>
      JSON.stringify({ baseURL, url, headers, data }),
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(B.token);
    expect(asked[0]).not.toMatch(/a\.example|_OF_A/);
    expect(handedOver()).toEqual({
      url: `${B.server}/videos/film/stream.mp4?ApiKey=${B.token}`,
      headers: {
        ...B.proxy,
        Authorization: expect.stringContaining(B.token),
      },
    });
    expect(JSON.stringify(nativeDownloads.calls())).not.toMatch(
      /a\.example|_OF_A/,
    );
    expect(getRecord(ID)?.state).toBe("queued");
  });
});

// The connected server would answer 404, and the title fail for good.
test("a title of an account of another server waits for it, and asks the connected one nothing", async () => {
  const { api, contextOfB } = filmOfA();
  putRequest({ ...getRequest(REQUEST)!, serverId: "server-a" });
  api.mock.reset();
  api.mock.onAny().reply(404);
  const signedInOnB = { ...contextOfB, userId: "user-of-b" };

  await applyError(
    {
      itemId: "film",
      taskId: 7,
      error: "refused",
      failure: { kind: "http", status: 401 },
      keptBytes: 40,
    },
    signedInOnB,
  );
  const settled = await reconcile(signedInOnB);

  expect(getRecord(ID)?.state).toBe("queued");
  expect(settled?.failed).toEqual([]);
  expect(api.mock.history).toHaveLength(0);
  expect(nativeDownloads.callsTo("enqueueDownload")).toEqual([]);
});
