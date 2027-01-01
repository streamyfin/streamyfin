import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { toast } from "sonner-native";
import {
  cancelDownload,
  clearPermanentDownloads,
  deleteTrack,
  downloadTrack,
} from "@/providers/AudioStorage";
import { fakeAudioDownloads } from "@/test-utils/fakeAudioDownloads";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { useTracksDownload } from "./useTracksDownload";

jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);
jest.mock(
  "@/modules",
  () =>
    jest.requireActual("@/test-utils/fakeAudioDownloads").audioDownloadsModule,
);
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const tracks: BaseItemDto[] = [{ Id: "a" }, { Id: "b" }];
const show = async (list: BaseItemDto[] | undefined) =>
  (await renderHook(() => useTracksDownload(list))).result;
const stream = (isTranscoding: boolean) =>
  jest
    .mocked(getAudioStreamUrl)
    .mockImplementation(async (_api, _user, id) => ({
      url: `https://jellyfin.example/${id}`,
      sessionId: null,
      mediaSource: { Container: "flac" },
      isTranscoding,
    }));
const press = (result: Awaited<ReturnType<typeof show>>) =>
  act(async () => {
    await result.current.download();
  });
const arrives = (itemId: string) =>
  act(async () => fakeAudioDownloads.complete(itemId));

beforeEach(() => {
  jest.clearAllMocks();
  stream(false);
  getDefaultStore().set(apiAtom, makeApi());
  getDefaultStore().set(userAtom, { Id: "user" });
});
afterEach(async () => {
  for (const itemId of fakeAudioDownloads.running()) cancelDownload(itemId);
  await clearPermanentDownloads();
});

// The files arrive one by one, long after the button was pressed: it said it
// was done as soon as the last one had started (#1759).
test("is downloading, and says how far, until the last song has arrived", async () => {
  const result = await show(tracks);
  expect(result.current).toMatchObject({
    isDownloaded: false,
    isDownloading: false,
  });

  await press(result);
  expect(result.current).toMatchObject({ isDownloading: true, percent: 0 });

  await arrives("a");
  expect(result.current).toMatchObject({
    isDownloaded: false,
    isDownloading: true,
    percent: 50,
  });

  await arrives("b");
  expect(result.current).toMatchObject({
    isDownloaded: true,
    isDownloading: false,
  });
});

// A song that fails is offered again: the button stayed busy for good.
test("offers a song that failed again, and is done once it has arrived", async () => {
  const result = await show(tracks);
  await press(result);
  await arrives("a");
  await act(async () => fakeAudioDownloads.fail("b"));
  expect(result.current).toMatchObject({
    isDownloaded: false,
    isDownloading: false,
  });

  await press(result);
  expect(fakeAudioDownloads.running()).toEqual(["b"]);
  expect(result.current.isDownloading).toBe(true);
  await arrives("b");
  expect(result.current).toMatchObject({
    isDownloaded: true,
    isDownloading: false,
  });
});

// The button was only free again once the last of the others had arrived.
test("offers a failed song again while the others still download", async () => {
  const result = await show(tracks);
  await press(result);
  await act(async () => fakeAudioDownloads.fail("a"));
  expect(fakeAudioDownloads.running()).toEqual(["b"]);
  expect(result.current.isDownloading).toBe(false);

  await press(result);
  expect(fakeAudioDownloads.running()).toEqual(["b", "a"]);
  expect(result.current.isDownloading).toBe(true);
});

test("is not downloaded any more after one song is removed", async () => {
  const result = await show(tracks);
  await press(result);
  await arrives("a");
  await arrives("b");
  await act(async () => {
    await deleteTrack("a");
  });
  expect(result.current.isDownloaded).toBe(false);
});

test("a list with no song, or still loading, is not downloaded", async () => {
  expect((await show([])).current.isDownloaded).toBe(false);
  expect((await show(undefined)).current.isDownloaded).toBe(false);
});

// The cache drops them: a playlist said to be downloaded lost its songs offline.
test("downloads a song the look-ahead cached, and leaves one already downloaded", async () => {
  await downloadTrack("a", "https://jellyfin.example/a", { permanent: false });
  fakeAudioDownloads.complete("a");
  await downloadTrack("b", "https://jellyfin.example/b", { permanent: true });
  fakeAudioDownloads.complete("b");
  const result = await show(tracks);
  expect(result.current.isDownloaded).toBe(false);

  await press(result);
  expect(fakeAudioDownloads.running()).toEqual(["a"]);
});

test("says why nothing is downloaded when the server only transcodes", async () => {
  stream(true);
  const result = await show(tracks);
  await press(result);
  expect(toast.error).toHaveBeenCalledWith("music.download_unavailable");
  expect(result.current.isDownloading).toBe(false);
});

test("one song downloading by itself leaves the button free for the others", async () => {
  const result = await show(tracks);
  await act(async () => {
    await downloadTrack("a", "https://jellyfin.example/a", { permanent: true });
  });
  expect(result.current.isDownloading).toBe(false);

  await press(result);
  expect(fakeAudioDownloads.running()).toEqual(["a", "b"]);
  expect(result.current.isDownloading).toBe(true);
});

test("is busy until the songs it could start are here, others being unavailable", async () => {
  jest
    .mocked(getAudioStreamUrl)
    .mockImplementation(async (_api, _user, id) => ({
      url: `https://jellyfin.example/${id}`,
      sessionId: null,
      mediaSource: { Container: "flac" },
      isTranscoding: id === "b",
    }));
  const result = await show(tracks);
  await press(result);
  expect(result.current.isDownloading).toBe(true);

  await arrives("a");
  expect(result.current).toMatchObject({
    isDownloaded: false,
    isDownloading: false,
  });
});
