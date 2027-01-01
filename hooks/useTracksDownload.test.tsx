import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { audioStorageEvents, downloadTrack } from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { useTracksDownload } from "./useTracksDownload";

const mockDownloaded = new Set<string>();
const mockCached = new Set<string>();
const mockDownloading = new Set<string>();
jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return {
    audioStorageEvents: new EventEmitter(),
    downloadTrack: jest.fn(async () => {}),
    getLocalPath: (id: string) =>
      mockDownloaded.has(id) || mockCached.has(id) ? `file:///${id}` : null,
    isCached: (id: string) => mockCached.has(id),
    isPermanentDownloading: (id: string) => mockDownloading.has(id),
    isPermanentlyDownloaded: (id: string) => mockDownloaded.has(id),
  };
});
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const tracks: BaseItemDto[] = [{ Id: "a" }, { Id: "b" }];
const show = async (list: BaseItemDto[] | undefined) =>
  (await renderHook(() => useTracksDownload(list))).result;

/** The storage says so once a file is there, and forgets the download just after. */
const arrives = (itemId: string) =>
  act(async () => {
    mockDownloaded.add(itemId);
    audioStorageEvents.emit("complete", {
      itemId,
      localPath: `/${itemId}`,
      permanent: true,
    });
    mockDownloading.delete(itemId);
  });

/** The addresses come after the press has rendered, as over the network. */
const press = async (result: Awaited<ReturnType<typeof show>>) => {
  const answered = Promise.withResolvers<void>();
  const answer = jest.mocked(getAudioStreamUrl).getMockImplementation();
  jest.mocked(getAudioStreamUrl).mockImplementationOnce(async (...asked) => {
    await answered.promise;
    return answer?.(...asked) ?? null;
  });
  await act(async () => void result.current.download());
  expect(result.current.isDownloading).toBe(true);
  await act(async () => answered.resolve());
};

beforeEach(() => {
  mockDownloaded.clear();
  mockCached.clear();
  mockDownloading.clear();
  jest.mocked(downloadTrack).mockReset();
  jest
    .mocked(getAudioStreamUrl)
    .mockImplementation(async (_api, _user, id) => ({
      url: `stream:${id}`,
      sessionId: null,
      mediaSource: { Container: "flac" },
      isTranscoding: false,
    }));
  getDefaultStore().set(apiAtom, makeApi());
  getDefaultStore().set(userAtom, { Id: "user" });
});

// The files arrive one by one, long after the button was pressed.
test("says downloaded once the last song has arrived, and not after one is removed", async () => {
  const result = await show(tracks);
  expect(result.current.isDownloaded).toBe(false);

  await arrives("a");
  expect(result.current.isDownloaded).toBe(false);
  await arrives("b");
  expect(result.current.isDownloaded).toBe(true);

  await act(async () => {
    mockDownloaded.delete("a");
    audioStorageEvents.emit("removed", { itemId: "a" });
  });
  expect(result.current.isDownloaded).toBe(false);
});

test("a list with no song, or still loading, is not downloaded", async () => {
  expect((await show([])).current.isDownloaded).toBe(false);
  expect((await show(undefined)).current.isDownloaded).toBe(false);
});

// The cache drops them: a playlist said to be downloaded lost its songs offline.
test("downloads a song the look-ahead cached, and leaves one already downloaded", async () => {
  mockCached.add("a");
  mockDownloaded.add("b");
  const result = await show(tracks);
  expect(result.current.isDownloaded).toBe(false);

  await act(async () => {
    await result.current.download();
  });
  expect(jest.mocked(downloadTrack).mock.calls).toEqual([
    ["a", "stream:a", expect.objectContaining({ permanent: true })],
  ]);
  expect(result.current.isDownloading).toBe(false);
});

// A start answers at once: the button offered the download again while the songs came.
test("stays busy until the songs have arrived, and offers one that failed again", async () => {
  jest.mocked(downloadTrack).mockImplementation(async (id) => {
    mockDownloading.add(id);
  });
  const result = await show(tracks);
  await press(result);
  expect(result.current.isDownloading).toBe(true);
  await arrives("a");
  expect(result.current.isDownloading).toBe(true);

  await act(async () => {
    audioStorageEvents.emit("error", { itemId: "b", error: "lost" });
    mockDownloading.delete("b");
  });
  expect(result.current).toMatchObject({
    isDownloading: false,
    isDownloaded: false,
  });

  await press(result);
  expect(result.current.isDownloading).toBe(true);
  await arrives("b");
  expect(result.current).toMatchObject({
    isDownloading: false,
    isDownloaded: true,
  });
});

test("one song on its way leaves the rest of the list to download", async () => {
  mockDownloading.add("a");
  expect((await show(tracks)).current.isDownloading).toBe(false);
});
