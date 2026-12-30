import { act, render } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import {
  type PluginLockableSettings,
  pluginSettingsAtom,
  type Settings,
  settingsAtom,
} from "@/utils/atoms/settings";
import { syncReceiverChannel } from "@/utils/cast/receiverChannel";
import { CastReceiverChannelSync } from "./CastReceiverChannelSync";

jest.mock("@/utils/cast/receiverChannel", () => ({
  syncReceiverChannel: jest.fn(async () => null),
}));
const sync = syncReceiverChannel as jest.Mock;

let store: ReturnType<typeof createStore>;
const mount = () =>
  render(
    <Provider store={store}>
      <CastReceiverChannelSync />
    </Provider>,
  );
const stored = (settings: Partial<Settings> | null) =>
  act(async () => store.set(settingsAtom, settings));
// The admin's channel, the only setting the plugin sends here.
const adminChannel = (locked: boolean) =>
  ({
    castReceiverChannel: { locked, value: "stable" },
  }) as unknown as PluginLockableSettings;

beforeEach(() => {
  store = createStore();
  // The atom starts from what an earlier test run left in storage: no admin settings here.
  store.set(pluginSettingsAtom, undefined);
  sync.mockClear();
});

test("does not write before the settings are loaded", async () => {
  await mount();
  expect(sync).not.toHaveBeenCalled();
});

test.each([
  ["a choice", { castReceiverChannel: "beta" } as const, "beta"],
  ["no choice", {}, null],
])(
  "hands the stored choice over once the settings are loaded: %s",
  async (_name, settings, expected) => {
    await mount();
    await stored(settings);
    expect(sync.mock.calls).toEqual([[expected]]);
  },
);

test("hands every change over", async () => {
  await stored({ castReceiverChannel: "beta" });
  await mount();
  await stored({ castReceiverChannel: "stable" });
  expect(sync.mock.calls).toEqual([["beta"], ["stable"]]);
});

// The admin's lock wins over the stored choice, and the stored choice is back once it is lifted.
test("hands the admin's locked channel over", async () => {
  await stored({ castReceiverChannel: "beta" });
  store.set(pluginSettingsAtom, adminChannel(true));
  await mount();
  await act(async () => store.set(pluginSettingsAtom, adminChannel(false)));
  expect(sync.mock.calls).toEqual([["stable"], ["beta"]]);
});
