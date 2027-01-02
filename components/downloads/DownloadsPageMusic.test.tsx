// Expo Router treats files under app/ as routes, so the downloads page is tested here.
import "@/augmentations/number";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import DownloadsPage from "@/app/(auth)/(tabs)/(home)/downloads";
import {
  cancelDownload,
  clearPermanentDownloads,
  downloadTrack,
  getUnknownSongDownloads,
} from "@/providers/AudioStorage";
import { fakeAudioDownloads } from "@/test-utils/fakeAudioDownloads";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);
jest.mock(
  "@/modules",
  () =>
    jest.requireActual("@/test-utils/fakeAudioDownloads").audioDownloadsModule,
);
jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    downloadedItems: [],
    processes: [],
    deleteFileByType: async () => {},
  }),
}));
jest.mock("@/components/downloads/DownloadCard", () => ({
  DownloadCard: () => null,
}));
jest.mock("@/components/audiobooks/DownloadedAudiobooksRow", () => ({
  DownloadedAudiobooksRow: () => null,
}));
jest.mock("@/components/cards/CardRow", () => ({ CardRow: () => null }));
const mockGetItems = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getLibraryApi: () => ({ getItems: mockGetItems }),
}));
const mockConfirm = jest.fn();
jest.mock("@/hooks/useConfirmDelete", () => ({
  useConfirmDelete: () => mockConfirm,
}));

const song = (Id: string): BaseItemDto => ({
  Id,
  Name: `Song ${Id}`,
  AlbumId: "album",
  Album: "Golden Hour",
  AlbumArtist: "Mira Sol",
  ServerId: "server",
});
const start = (itemId: string, item?: BaseItemDto) =>
  downloadTrack(itemId, "https://jellyfin.example/stream", {
    permanent: true,
    song: item,
  });
const nothingActive = () =>
  screen.queryByText("home.downloads.no_active_downloads");
const nothingHere = () =>
  screen.queryByText("home.downloads.no_downloaded_items");

beforeEach(() => {
  jest.clearAllMocks();
  mockGetItems.mockResolvedValue({ data: { Items: [] } });
  getDefaultStore().set(apiAtom, makeApi());
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
});
afterEach(async () => {
  await act(async () => {
    for (const itemId of fakeAudioDownloads.running()) cancelDownload(itemId);
    await clearPermanentDownloads();
  });
});

// #1759: downloaded music showed nowhere on this page.
test("music shows while it downloads, how far it is, and once it is here", async () => {
  await render(<DownloadsPage />);
  expect(nothingActive()).toBeOnTheScreen();
  expect(nothingHere()).toBeOnTheScreen();

  await act(async () => {
    await start("a", song("a"));
    await start("b", song("b"));
  });
  expect(nothingActive()).toBeNull();
  expect(screen.getByText("Golden Hour")).toBeOnTheScreen();

  await act(async () => fakeAudioDownloads.progress("a", 0.5));
  expect(screen.getByText(/^25%/)).toBeOnTheScreen();

  await act(async () => {
    fakeAudioDownloads.complete("a");
    fakeAudioDownloads.complete("b");
  });
  expect(nothingActive()).toBeOnTheScreen();
  expect(nothingHere()).toBeNull();
  expect(screen.getByText("music.title")).toBeOnTheScreen();
  expect(screen.getByText("Golden Hour")).toBeOnTheScreen();
});

test("the cross stops an album's download", async () => {
  await render(<DownloadsPage />);
  await act(async () => {
    await start("a", song("a"));
    await start("b", song("b"));
  });

  await fireEvent.press(screen.getByRole("button", { name: "common.cancel" }));
  expect(fakeAudioDownloads.running()).toEqual([]);
  expect(nothingActive()).toBeOnTheScreen();
  expect(nothingHere()).toBeOnTheScreen();
});

test("a long press on an album asks, then takes it off the phone", async () => {
  await render(<DownloadsPage />);
  await act(async () => {
    await start("a", song("a"));
    fakeAudioDownloads.complete("a");
  });

  await fireEvent(screen.getByText("Golden Hour"), "longPress");
  expect(mockConfirm).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Golden Hour")).toBeOnTheScreen();

  await act(async () => mockConfirm.mock.calls[0][0].onConfirm());
  expect(nothingHere()).toBeOnTheScreen();
});

// Music is kept apart from the video downloads: both buttons left it there.
test.each([
  "home.downloads.delete_all_music_button",
  "home.downloads.delete_all_button",
])(
  "%s takes the music off the phone, with what is on its way",
  async (button) => {
    await render(<DownloadsPage />);
    await act(async () => {
      await start("a", song("a"));
      fakeAudioDownloads.complete("a");
      await start("b", song("b"));
    });

    await fireEvent.press(screen.getByText(button));
    await act(async () => mockConfirm.mock.calls[0][0].onConfirm());
    expect(fakeAudioDownloads.running()).toEqual([]);
    expect(nothingActive()).toBeOnTheScreen();
    expect(nothingHere()).toBeOnTheScreen();
  },
);

// Downloaded before the app kept what a song is, and the server does not know
// it any more: on no album's card, so only these buttons reach it.
test.each([
  "home.downloads.delete_all_music_button",
  "home.downloads.delete_all_button",
])("%s takes a song that shows nowhere", async (button) => {
  await start("old");
  fakeAudioDownloads.complete("old");
  mockGetItems.mockResolvedValue({ data: { Items: [] } });
  await render(<DownloadsPage />);
  expect(nothingHere()).toBeOnTheScreen();
  expect(getUnknownSongDownloads()).toEqual(["old"]);

  await fireEvent.press(screen.getByText(button));
  await act(async () => mockConfirm.mock.calls[0][0].onConfirm());
  expect(getUnknownSongDownloads()).toEqual([]);
});

// Downloaded before the app kept what a song is.
test("songs of an older version show once the server has named them", async () => {
  await start("old");
  fakeAudioDownloads.complete("old");
  mockGetItems.mockResolvedValue({ data: { Items: [song("old")] } });

  await render(<DownloadsPage />);
  expect(await screen.findByText("Golden Hour")).toBeOnTheScreen();
  expect(mockGetItems).toHaveBeenCalledWith({ userId: "user", ids: ["old"] });
});
