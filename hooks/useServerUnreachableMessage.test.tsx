import { act, renderHook } from "@testing-library/react-native";
import { AxiosError, type AxiosResponse } from "axios";
import * as SecureStore from "expo-secure-store";
import { Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import { apiAtom } from "@/utils/atoms/api";
import { storage } from "@/utils/mmkv";
import { updateServerCustomHeaders } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import {
  useRequestFailedMessage,
  useServerUnreachableMessage,
} from "./useServerUnreachableMessage";

jest.mock(
  "react-i18next",
  () => jest.requireActual("@/test-utils/i18next").translationWithValuesModule,
);

const wrapper = ({ children }: PropsWithChildren) => (
  <Provider store={store}>{children}</Provider>
);
const SERVER = "https://jellyfin.example.com";
const NOT_SENT = "custom_headers.not_sent: X-Gateway";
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
  expect(result.current).toBe(NOT_SENT);

  await act(async () =>
    updateServerCustomHeaders(SERVER, [
      { key: "X-Gateway", value: "cle", enabled: true },
    ]),
  );
  expect(result.current).toBe("home.server_unreachable_message");
});

// Home renders often, connected or not, and each Keychain read blocks it.
test("reads the saved headers again only when they or the server change", async () => {
  updateServerCustomHeaders(SERVER, [
    { key: "X-Gateway", value: "abc", enabled: true },
  ]);
  const { rerender } = await renderHook(() => useServerUnreachableMessage(), {
    wrapper,
  });
  const reads = jest.spyOn(SecureStore, "getItem");

  await rerender({});
  await rerender({});
  expect(reads).not.toHaveBeenCalled();

  await act(async () =>
    updateServerCustomHeaders(SERVER, [
      { key: "X-Other", value: "abc", enabled: true },
    ]),
  );
  expect(reads).toHaveBeenCalled();

  reads.mockRestore();
});

// A gateway can let the connection test through and refuse the rest.
describe("when the server answers and a request fails", () => {
  const answered = (status: number) =>
    new AxiosError("refused", undefined, undefined, undefined, {
      status,
    } as AxiosResponse);
  const GENERIC = "companion_login.error_generic";

  test.each([
    ["clé", 401, NOT_SENT],
    ["clé", 403, NOT_SENT],
    ["clé", 500, GENERIC],
    ["abc", 401, GENERIC],
  ])("with the value %j and a %i: %s", async (value, status, says) => {
    savedWith(value);
    const { result } = await renderHook(
      () => useRequestFailedMessage(answered(status)),
      { wrapper },
    );
    expect(result.current).toBe(says);
  });

  // The query forgets its error while it asks again, with the TV's page still up.
  test("keeps what it said while the request is sent again", async () => {
    savedWith("clé");
    const { result, rerender } = await renderHook(
      ({ error }: { error: unknown }) => useRequestFailedMessage(error),
      { wrapper, initialProps: { error: answered(401) as unknown } },
    );
    await rerender({ error: null });
    expect(result.current).toBe(NOT_SENT);
    await rerender({ error: answered(500) });
    expect(result.current).toBe(GENERIC);
  });
});
