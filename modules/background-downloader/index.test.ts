import { Platform } from "react-native";
import {
  DOWNLOAD_CONVERSION_RETRY_LIMIT,
  DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  DOWNLOAD_ORIGINAL_RETRY_LIMIT,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import { stubReactNative } from "@/test-utils/reactNative";
import BackgroundDownloader, { managedDownload } from ".";

const mockEnqueue = jest.fn(async (..._args: unknown[]) => 7);

jest.mock("./src/BackgroundDownloaderModule", () => ({
  __esModule: true,
  default: {
    enqueueDownload: (...args: unknown[]) => mockEnqueue(...args),
  },
}));

const URL = "https://jellyfin.example/Items/1/Download";
const PATH = "/data/film.mkv";

beforeEach(() => mockEnqueue.mockClear());

describe("managedDownload", () => {
  // The native queue tries again with the app closed: it must wait and give up as the app does.
  test("carries the retry policy of the constants", () => {
    expect(
      managedDownload({ transcoded: false, keptBytes: 12, allowMetered: true }),
    ).toEqual({
      transcoded: false,
      keptBytes: 12,
      allowMetered: true,
      retry: {
        limit: DOWNLOAD_ORIGINAL_RETRY_LIMIT,
        delaysMs: DOWNLOAD_RETRY_DELAYS_MS,
        intervalMs: DOWNLOAD_RETRY_INTERVAL_MS,
        networkLossGraceMs: DOWNLOAD_NETWORK_LOSS_GRACE_MS,
      },
    });
  });

  test("gives a conversion the single new try it is allowed", () => {
    const { retry } = managedDownload({
      transcoded: true,
      keptBytes: 0,
      allowMetered: true,
    });
    expect(retry.limit).toBe(DOWNLOAD_CONVERSION_RETRY_LIMIT);
  });
});

describe("enqueueDownload", () => {
  const options = managedDownload({
    transcoded: false,
    keptBytes: 0,
    allowMetered: false,
  });
  const original = Platform.OS;
  afterEach(() => stubReactNative({ OS: original }));

  test("hands the options to Android", async () => {
    stubReactNative({ OS: "android" });
    await BackgroundDownloader.enqueueDownload(
      URL,
      PATH,
      undefined,
      undefined,
      options,
    );
    expect(mockEnqueue).toHaveBeenCalledWith(
      URL,
      PATH,
      undefined,
      undefined,
      options,
    );
  });

  // Expo rejects a call that has more arguments than the native function declares.
  test("sends iOS the four arguments it declares", async () => {
    stubReactNative({ OS: "ios" });
    await BackgroundDownloader.enqueueDownload(
      URL,
      PATH,
      undefined,
      undefined,
      options,
    );
    expect(mockEnqueue.mock.calls[0]).toHaveLength(4);
  });
});
