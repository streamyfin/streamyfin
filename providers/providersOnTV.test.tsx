import { act, renderHook } from "@testing-library/react-native";
import { getSSID } from "@/modules/wifi-ssid";
import { stubReactNative } from "@/test-utils/reactNative";

// Neither the location API nor the mobile intro sheet can load on TV.
jest.mock("expo-location", () => {
  throw new Error("TV loaded expo-location");
});
jest.mock("@/components/IntroSheet", () => {
  throw new Error("TV loaded the mobile intro sheet");
});
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  default: { addStartedListener: jest.fn() },
}));

// The Wi-Fi and intro providers decide which modules to load at import time.
stubReactNative({ isTV: true });

test("TV exposes unavailable Wi-Fi without requesting permission or polling", async () => {
  const { WifiSsidProvider, useWifiSsid } =
    require("./WifiSsidProvider") as typeof import("./WifiSsidProvider");
  const { result } = await renderHook(useWifiSsid, {
    wrapper: WifiSsidProvider,
  });
  expect(result.current).toMatchObject({
    ssid: null,
    connectedToWifi: false,
    permissionStatus: "unavailable",
    isLoading: false,
  });
  expect(await result.current.requestPermission()).toBe(false);
  expect(getSSID).not.toHaveBeenCalled();
});

test("TV can refresh the server URL without a Wi-Fi or Jellyfin provider", async () => {
  const { ServerUrlProvider, useServerUrl } =
    require("./ServerUrlProvider") as typeof import("./ServerUrlProvider");
  const { result } = await renderHook(useServerUrl, {
    wrapper: ServerUrlProvider,
  });
  result.current.refreshUrlState();
  expect(result.current).toMatchObject({
    effectiveServerUrl: null,
    isUsingLocalUrl: false,
    currentSSID: null,
    connectedToWifi: false,
  });
});

test("TV children can call both intro actions without loading a sheet", async () => {
  const { IntroSheetProvider, useIntroSheet } =
    require("./IntroSheetProvider") as typeof import("./IntroSheetProvider");
  const { result } = await renderHook(useIntroSheet, {
    wrapper: IntroSheetProvider,
  });
  result.current.showIntro();
  result.current.hideIntro();
});

test("TV ignores requests to show a global sheet", async () => {
  const { GlobalModalProvider, useGlobalModal } =
    require("./GlobalModalProvider") as typeof import("./GlobalModalProvider");
  const { result } = await renderHook(useGlobalModal, {
    wrapper: GlobalModalProvider,
  });
  await act(async () => result.current.showModal("content"));
  expect(result.current.isVisible).toBe(false);
  expect(result.current.modalState.content).toBeNull();
});

test("TV exposes empty downloads without registering native listeners", async () => {
  const { default: BackgroundDownloader } =
    require("@/modules/background-downloader") as typeof import("@/modules/background-downloader");
  const { DownloadProvider, useDownload } =
    require("./DownloadProvider") as typeof import("./DownloadProvider");
  const { result } = await renderHook(useDownload, {
    wrapper: DownloadProvider,
  });
  expect(result.current.downloadedItems).toEqual([]);
  expect(result.current.processes).toEqual([]);
  expect(BackgroundDownloader.addStartedListener).not.toHaveBeenCalled();
});
