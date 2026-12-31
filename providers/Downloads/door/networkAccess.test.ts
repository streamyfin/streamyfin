import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";

type NetworkAccessModule = typeof import("./networkAccess");

const wifi = {
  type: "wifi",
  isConnected: true,
  details: { isConnectionExpensive: false },
} as NetInfoState;
const mobileData = {
  type: "cellular",
  isConnected: true,
  details: { isConnectionExpensive: true },
} as NetInfoState;
const offline = {
  type: "none",
  isConnected: false,
  details: null,
} as NetInfoState;
const unknown = {
  type: "unknown",
  isConnected: null,
  details: null,
} as NetInfoState;

/** A new process: nothing has been said about the network yet. */
function launch(): NetworkAccessModule {
  let loaded: NetworkAccessModule | undefined;
  jest.isolateModules(() => {
    // The same double as the one above, for the copy to be driven from here.
    jest.doMock("@react-native-community/netinfo", () => NetInfo);
    loaded = require("./networkAccess");
  });
  return loaded!;
}
const say = (state: NetInfoState) =>
  jest.mocked(NetInfo.addEventListener).mock.calls[0]?.[0](state);

describe("the network downloads go by", () => {
  test.each([
    ["a Wi-Fi", wifi, "unmetered"],
    ["mobile data", mobileData, "metered"],
    ["no network", offline, "none"],
    // Native has the last word: a title it can start must not be shown as waiting.
    ["one the system does not know yet", unknown, "unmetered"],
  ] as const)("is told for %s", async (_label, state, access) => {
    const { networkAccess, refreshNetworkAccess } = launch();
    jest.mocked(NetInfo.refresh).mockResolvedValueOnce(state);
    await refreshNetworkAccess();
    expect(networkAccess()).toBe(access);
  });

  // The library answers `fetch` with the last state it heard, not with the one there is now.
  test("is asked of the system, not read from what was last heard", async () => {
    const { networkAccess, refreshNetworkAccess } = launch();
    jest.mocked(NetInfo.fetch).mockResolvedValueOnce(wifi);
    jest.mocked(NetInfo.refresh).mockResolvedValueOnce(offline);
    await refreshNetworkAccess();
    expect(networkAccess()).toBe("none");
  });

  test("follows the changes, with one listener", () => {
    const { networkAccess } = launch();
    expect(networkAccess()).toBe("unmetered");
    say(offline);
    expect(networkAccess()).toBe("none");
    say(mobileData);
    expect(networkAccess()).toBe("metered");
    expect(NetInfo.addEventListener).toHaveBeenCalledTimes(1);
  });

  test("stays what it was when the system does not answer", async () => {
    const { networkAccess, refreshNetworkAccess } = launch();
    networkAccess();
    say(mobileData);
    jest.mocked(NetInfo.refresh).mockRejectedValueOnce(new Error("no answer"));
    await refreshNetworkAccess();
    expect(networkAccess()).toBe("metered");
  });
});
