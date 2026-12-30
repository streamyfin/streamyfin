import { showNativePlayer } from "./NativePlayerPresentation";

const mockModule: { showPlayer?: jest.Mock } = {};
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  get NativePlayerNativeModule() {
    return mockModule;
  },
}));

describe("showNativePlayer", () => {
  afterEach(() => {
    mockModule.showPlayer = undefined;
  });

  it("asks iOS for the player", async () => {
    mockModule.showPlayer = jest.fn(async () => undefined);

    await showNativePlayer();

    expect(mockModule.showPlayer).toHaveBeenCalledTimes(1);
  });

  // Its player is the whole activity: no screen of it ever closes for the
  // window, and its module has no such function.
  it("does nothing on Android", async () => {
    await expect(showNativePlayer()).resolves.toBeUndefined();
  });
});
