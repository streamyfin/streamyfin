import {
  focusManager,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";
import {
  appStateRemovalCount,
  emitAppState,
  stubReactNative,
} from "@/test-utils/reactNative";
import { useNativeQueryFocus } from "./useNativeQueryFocus";

let client: QueryClient;
const unsubscribe: (() => void)[] = [];

beforeEach(() => {
  stubReactNative();
  AppState.currentState = "active";
  focusManager.setFocused(undefined);
  client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Infinity,
        retry: false,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
      },
    },
  });
  client.mount();
});

afterEach(() => {
  for (const stop of unsubscribe.splice(0)) stop();
  client.unmount();
  client.clear();
  focusManager.setFocused(undefined);
});

function observe(
  key: string,
  options: {
    refetchOnWindowFocus?: boolean;
    staleTime?: number;
    enabled?: boolean;
  } = {},
) {
  const request = jest.fn().mockResolvedValue("updated");
  const observer = new QueryObserver(client, {
    queryKey: [key],
    queryFn: request,
    initialData: "cached",
    ...options,
  });
  unsubscribe.push(observer.subscribe(() => {}));
  return request;
}

it.each([
  { OS: "ios" as const, isTV: false },
  { OS: "android" as const, isTV: false },
  { OS: "ios" as const, isTV: true },
  { OS: "android" as const, isTV: true },
])(
  "refreshes only stale opted-in queries on return on $OS (TV: $isTV)",
  async (platform) => {
    stubReactNative(platform);
    await renderHook(useNativeQueryFocus);
    const stale = observe("item", { refetchOnWindowFocus: true });
    const fresh = observe("fresh", {
      refetchOnWindowFocus: true,
      staleTime: Infinity,
    });
    const optedOut = observe("list");
    const disabled = observe("disabled", {
      refetchOnWindowFocus: true,
      enabled: false,
    });

    emitAppState("inactive");
    emitAppState("background");
    expect(stale).not.toHaveBeenCalled();
    emitAppState("active");
    await waitFor(() => expect(stale).toHaveBeenCalledTimes(1));
    expect(fresh).not.toHaveBeenCalled();
    expect(optedOut).not.toHaveBeenCalled();
    expect(disabled).not.toHaveBeenCalled();
  },
);

it("retries a failed query while the app is in the background", async () => {
  await renderHook(useNativeQueryFocus);
  emitAppState("background");
  const request = jest
    .fn()
    .mockRejectedValueOnce(new Error("network blip"))
    .mockResolvedValue("next episode");
  const observer = new QueryObserver(client, {
    queryKey: ["adjacentItems"],
    queryFn: request,
    retry: 1,
    retryDelay: 1,
  });
  unsubscribe.push(observer.subscribe(() => {}));

  await waitFor(() =>
    expect(observer.getCurrentResult().data).toBe("next episode"),
  );
  expect(request).toHaveBeenCalledTimes(2);
});

it("stops listening once unmounted", async () => {
  const { unmount } = await renderHook(useNativeQueryFocus);
  const request = observe("item", { refetchOnWindowFocus: true });
  await unmount();
  expect(appStateRemovalCount()).toBe(1);
  emitAppState("active");
  expect(request).not.toHaveBeenCalled();
});

it("leaves browser focus management alone", async () => {
  Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
  focusManager.setFocused(false);
  const { unmount } = await renderHook(useNativeQueryFocus);
  emitAppState("active");
  expect(focusManager.isFocused()).toBe(false);
  await unmount();
  expect(appStateRemovalCount()).toBe(0);
  expect(focusManager.isFocused()).toBe(false);
});
