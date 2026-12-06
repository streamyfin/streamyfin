import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { Image } from "expo-image";
import { Linking } from "react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import {
  clearDevAppCaches,
  isDevClearCacheLink,
  useDevClearCacheLink,
} from "./devClearCache";

jest.mock("expo-image", () => ({
  Image: {
    clearDiskCache: jest.fn(),
    clearMemoryCache: jest.fn(),
  },
}));

const DEV_LINK = "streamyfin://dev/clear-cache";
const devFlag = __DEV__;
const setDev = (value: boolean) => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = value;
};

const queryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

const mockDiskCache = jest.mocked(Image.clearDiskCache);
const mockMemoryCache = jest.mocked(Image.clearMemoryCache);

const mockLinking = (initialUrl: string | null) => {
  let listener: ((event: { url: string }) => void) | undefined;
  const remove = jest.fn();
  jest.spyOn(Linking, "getInitialURL").mockResolvedValue(initialUrl);
  jest.spyOn(Linking, "addEventListener").mockImplementation((_type, next) => {
    listener = next;
    return { remove };
  });
  return {
    emit: (url: string) => listener?.({ url }),
    remove,
  };
};

describe("isDevClearCacheLink", () => {
  beforeEach(() => setDev(true));
  afterAll(() => setDev(devFlag));

  test("matches the dev cache reset link in a dev build", () => {
    for (const url of [
      DEV_LINK,
      `${DEV_LINK}/`,
      `${DEV_LINK}?from=test`,
      "STREAMYFIN://dev/clear-cache",
    ]) {
      expect(isDevClearCacheLink(url, true)).toBe(true);
    }
  });

  test("does not match outside a dev build", () => {
    expect(isDevClearCacheLink(DEV_LINK, false)).toBe(false);
  });

  test("does not match other or partial links", () => {
    for (const url of [
      null,
      undefined,
      "streamyfin://dev/clear-cache-extra",
      "streamyfin://dev/other",
      "streamyfin://topshelf/item?id=1",
    ]) {
      expect(isDevClearCacheLink(url, true)).toBe(false);
    }
  });
});

describe("clearDevAppCaches", () => {
  beforeEach(() => {
    clearMmkv();
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockDiskCache.mockResolvedValue(true);
    mockMemoryCache.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("clears the react-query and image caches without touching other keys", async () => {
    storage.set("REACT_QUERY_OFFLINE_CACHE", "persisted-queries");
    storage.set("serverUrl", "https://jellyfin.example.test");
    const client = queryClient();
    const clear = jest.spyOn(client, "clear");

    await clearDevAppCaches(client);

    expect(storage.contains("REACT_QUERY_OFFLINE_CACHE")).toBe(false);
    expect(storage.getString("serverUrl")).toBe(
      "https://jellyfin.example.test",
    );
    expect(clear).toHaveBeenCalledTimes(1);
    expect(mockDiskCache).toHaveBeenCalledTimes(1);
    expect(mockMemoryCache).toHaveBeenCalledTimes(1);
    expect(console.log).toHaveBeenCalledWith(
      "[DEV-CACHE] cleared react-query and image caches",
    );
  });
});

describe("useDevClearCacheLink", () => {
  beforeEach(() => {
    setDev(true);
    clearMmkv();
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockDiskCache.mockResolvedValue(true);
    mockMemoryCache.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => setDev(devFlag));

  test("clears the caches for the link that started the app", async () => {
    mockLinking(DEV_LINK);
    const client = queryClient();

    await renderHook(() => useDevClearCacheLink(client));

    await waitFor(() => expect(mockDiskCache).toHaveBeenCalledTimes(1));
    expect(mockMemoryCache).toHaveBeenCalledTimes(1);
  });

  test("clears the caches when the link arrives while the app runs", async () => {
    const linking = mockLinking(null);
    const client = queryClient();
    await renderHook(() => useDevClearCacheLink(client));

    await act(async () => linking.emit(DEV_LINK));

    await waitFor(() => expect(mockDiskCache).toHaveBeenCalledTimes(1));
    expect(mockMemoryCache).toHaveBeenCalledTimes(1);
  });

  test("ignores another link and unsubscribes on unmount", async () => {
    const linking = mockLinking(null);
    const client = queryClient();
    const { unmount } = await renderHook(() => useDevClearCacheLink(client));

    await act(async () => linking.emit("streamyfin://topshelf/item?id=1"));
    await unmount();

    expect(mockDiskCache).not.toHaveBeenCalled();
    expect(linking.remove).toHaveBeenCalledTimes(1);
  });

  test("does not listen outside a dev build", async () => {
    setDev(false);
    const getInitialURL = jest
      .spyOn(Linking, "getInitialURL")
      .mockResolvedValue(null);
    const addEventListener = jest
      .spyOn(Linking, "addEventListener")
      .mockReturnValue({ remove: jest.fn() });
    const client = queryClient();

    await renderHook(() => useDevClearCacheLink(client));

    expect(getInitialURL).not.toHaveBeenCalled();
    expect(addEventListener).not.toHaveBeenCalled();
  });
});
