import { renderHook, waitFor } from "@testing-library/react-native";
import { createStore } from "jotai";
import { useControllableSessions } from "@/hooks/useSessions";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const api = createStore().get(apiAtom) as unknown as ReturnType<typeof makeApi>;

/** `userAtom` of the double is a plain user with no policy: not an administrator. */
const renderSessions = async (body: unknown) => {
  api.mock.reset();
  api.mock.onGet(/\/Sessions/).reply(200, body);
  const { Wrapper } = createPerfWrapper();
  const rendered = await renderHook(() => useControllableSessions(), {
    wrapper: Wrapper,
  });
  await waitFor(() => expect(rendered.result.current.isLoading).toBe(false));
  return rendered;
};

test("asks for what the signed in user can control, however long it has been idle", async () => {
  const { unmount } = await renderSessions([]);
  const url = new URL(api.mock.history.get[0].url ?? "");
  expect(url.searchParams.get("controllableByUserId")).toBe("user-1");
  expect(url.searchParams.has("activeWithinSeconds")).toBe(false);
  await unmount();
});

test("lists a user's sessions without this device", async () => {
  const { result, unmount } = await renderSessions([
    { Id: "here", DeviceId: "device-1" },
    { Id: "tv", DeviceId: "device-2" },
  ]);
  expect(result.current.sessions?.map((session) => session.Id)).toEqual(["tv"]);
  await unmount();
});

// The server answers with the last active one first, which changes while the list is open.
test("lists the devices by name, whichever was active last", async () => {
  const { result, unmount } = await renderSessions([
    { Id: "tv", DeviceId: "device-2", DeviceName: "Living room" },
    { Id: "tablet", DeviceId: "device-3", DeviceName: "bedroom" },
  ]);
  expect(result.current.sessions?.map((session) => session.Id)).toEqual([
    "tablet",
    "tv",
  ]);
  await unmount();
});

const browser = (id: string) => ({
  Id: id,
  DeviceId: id,
  DeviceName: "Firefox",
});

test.each([
  ["a", "b"],
  ["b", "a"],
])(
  "keeps two devices of one name in one order (server answers %s, %s)",
  async (first, second) => {
    const { result, unmount } = await renderSessions([
      browser(first),
      browser(second),
    ]);
    expect(result.current.sessions?.map((session) => session.Id)).toEqual([
      "a",
      "b",
    ]);
    await unmount();
  },
);

test("is empty when the answer is not a list", async () => {
  const { result, unmount } = await renderSessions("<html>Bad gateway</html>");
  expect(result.current.sessions).toEqual([]);
  await unmount();
});
