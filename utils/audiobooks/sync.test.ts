import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { getLocalProgress, setLocalProgress } from "@/utils/audiobooks/storage";
import { sendPendingBookSaves } from "@/utils/audiobooks/sync";

const STOPPED = /\/Sessions\/Playing\/Stopped$/;
const ACCOUNT = "server:user";
const api = makeApi();

beforeEach(() => {
  clearMmkv();
  api.mock.reset();
  api.mock.resetHistory();
});

test("a position saved offline is told to the server, then kept as told", async () => {
  api.mock.onPost(STOPPED).reply(204);
  setLocalProgress(ACCOUNT, {
    bookId: "b1",
    partIndex: 1,
    partPosition: 120,
    updatedAt: 1,
    pendingSyncItemId: "part-2",
    pickedAt: 1,
  });

  await sendPendingBookSaves(api, ACCOUNT);

  const sent = (api.mock.history.post ?? []).map((request) =>
    JSON.parse(request.data),
  );
  expect(sent).toEqual([{ ItemId: "part-2", PositionTicks: 1_200_000_000 }]);
  expect(getLocalProgress(ACCOUNT, "b1")).toMatchObject({
    pendingSyncItemId: null,
    pickedAt: null,
    told: { partIndex: 1, partPosition: 120 },
  });
});

test("a send that fails leaves the save pending", async () => {
  api.mock.onPost(STOPPED).reply(500);
  setLocalProgress(ACCOUNT, {
    bookId: "b1",
    partIndex: 0,
    partPosition: 30,
    updatedAt: 1,
    pendingSyncItemId: "part-1",
  });

  await sendPendingBookSaves(api, ACCOUNT);

  expect(getLocalProgress(ACCOUNT, "b1")?.pendingSyncItemId).toBe("part-1");
});
