import { act, renderHook } from "@testing-library/react-native";
import { Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import { apiAtom } from "@/utils/atoms/api";
import { storage } from "@/utils/mmkv";
import { updateServerCustomHeaders } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import { useServerUnreachableMessage } from "./useServerUnreachableMessage";

const wrapper = ({ children }: PropsWithChildren) => (
  <Provider store={store}>{children}</Provider>
);
const SERVER = "https://jellyfin.example.com";
const savedWith = (value: string) =>
  storage.set(
    "previousServers",
    JSON.stringify([
      {
        address: SERVER,
        name: "Home",
        accounts: [],
        customHeaders: [{ key: "X-Gateway", value, enabled: true }],
      },
    ]),
  );

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
  store.set(apiAtom, { basePath: SERVER } as never);
});
afterAll(() => store.set(apiAtom, null));

test("blames the network when every header was sent", async () => {
  savedWith("abc");
  const { result } = await renderHook(() => useServerUnreachableMessage(), {
    wrapper,
  });
  expect(result.current).toBe("home.server_unreachable_message");
});

// Saved by a build that took any character. The gateway refuses the app
// without it, and the network is not to blame.
test("names the header that was not sent, until it is corrected", async () => {
  savedWith("clé");
  const { result } = await renderHook(() => useServerUnreachableMessage(), {
    wrapper,
  });
  expect(result.current).toBe("custom_headers.not_sent");

  await act(async () =>
    updateServerCustomHeaders(SERVER, [
      { key: "X-Gateway", value: "cle", enabled: true },
    ]),
  );
  expect(result.current).toBe("home.server_unreachable_message");
});
