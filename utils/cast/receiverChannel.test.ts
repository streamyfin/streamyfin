import type { ReceiverChannelState } from "@/modules/mpv-player/src/cast/Cast.types";
import {
  effectiveReceiverChannel,
  syncReceiverChannel,
} from "./receiverChannel";

type NativeDouble = {
  isAvailable: () => boolean;
  setReceiverChannel: jest.Mock;
} | null;

// Read through a getter: a test swaps the module, or takes it away, after the import.
let mockNative: NativeDouble = null;
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  get CastNative() {
    return mockNative;
  },
}));
const mockCastNative = (module: NativeDouble) => {
  mockNative = module;
};

const beta = { channel: "beta", defaultChannel: "beta" } as const;
let native: { isAvailable: jest.Mock; setReceiverChannel: jest.Mock };

beforeEach(() => {
  native = {
    isAvailable: jest.fn(() => true),
    setReceiverChannel: jest.fn(
      async (channel: string | null): Promise<ReceiverChannelState> => ({
        channel: (channel ?? "beta") as ReceiverChannelState["channel"],
        defaultChannel: "beta",
      }),
    ),
  };
  mockCastNative(native);
});

test("follows the build's default while nothing is chosen", () => {
  expect(effectiveReceiverChannel(null, beta)).toBe("beta");
  expect(
    effectiveReceiverChannel(undefined, {
      channel: "stable",
      defaultChannel: "stable",
    }),
  ).toBe("stable");
});

test("keeps a choice whatever the build's default", () => {
  expect(effectiveReceiverChannel("stable", beta)).toBe("stable");
});

test("has no channel where Cast does not exist", () => {
  expect(effectiveReceiverChannel("beta", null)).toBeNull();
});

test("hands the choice to the native side, null for none", async () => {
  await syncReceiverChannel("stable");
  await syncReceiverChannel(undefined);
  expect(native.setReceiverChannel.mock.calls).toEqual([["stable"], [null]]);
});

test.each([
  ["the module is absent", null],
  [
    "Cast is unavailable",
    { isAvailable: () => false, setReceiverChannel: jest.fn() },
  ],
])("does nothing when %s", async (_name, module) => {
  mockCastNative(module);
  await expect(syncReceiverChannel("beta")).resolves.toBeNull();
  expect(module?.setReceiverChannel ?? jest.fn()).not.toHaveBeenCalled();
});
