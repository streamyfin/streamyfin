import { audioSessionRouted } from "./gate";

const VARIABLE = "EXPO_PUBLIC_AUDIO_SESSION";

describe("the audio session gate", () => {
  const previousDev = __DEV__;
  const previousValue = process.env[VARIABLE];

  const withBuild = (dev: boolean, value: string | undefined) => {
    (globalThis as { __DEV__: boolean }).__DEV__ = dev;
    if (value === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = value;
  };

  afterEach(() => {
    (globalThis as { __DEV__: boolean }).__DEV__ = previousDev;
    if (previousValue === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = previousValue;
  });

  it("is closed in a release bundle without the variable", () => {
    withBuild(false, undefined);
    expect(audioSessionRouted()).toBe(false);
  });

  it("opens with EXPO_PUBLIC_AUDIO_SESSION=1", () => {
    withBuild(false, "1");
    expect(audioSessionRouted()).toBe(true);
  });

  it("is open in a development build", () => {
    withBuild(true, undefined);
    expect(audioSessionRouted()).toBe(true);
  });

  // Until the TV output lands (task 15) the session does not cast: a
  // development build that has to cast music closes the gate.
  it("a development build closes it with EXPO_PUBLIC_AUDIO_SESSION=0", () => {
    withBuild(true, "0");
    expect(audioSessionRouted()).toBe(false);
  });
});
