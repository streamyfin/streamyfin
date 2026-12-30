import path from "node:path";
import { act, renderHook } from "@testing-library/react-native";
import { Dimensions, Keyboard } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";

// Pins the @gorhom/bottom-sheet patch, for sheets with a BottomSheetTextInput.
//
// The library adds what is under the keyboard (Android's navigation bar) to the
// keyboard's height, and worked it out from the screen's height as it was when
// the sheet mounted. After a rotation the difference between the two heights
// went into it: on an iPhone SE turned to landscape the keyboard came out taller
// than the screen, and a filter list was left with no room at all.
//
// The patch reads the height each time the keyboard shows. Drop it once a release
// does the same: https://github.com/gorhom/react-native-bottom-sheet/pull/2802
// is open for it. It is keyed to one version and silently stops applying to any
// other, so after a bump the version spec fails first.

jest.mock("react-native-reanimated", () => {
  const { reanimatedModule } = jest.requireActual("@/test-utils/reanimated");
  const { useRef } = jest.requireActual<typeof import("react")>("react");
  return {
    ...reanimatedModule,
    __esModule: true,
    runOnUI: (worklet: unknown) => worklet,
    // The library writes with an updater, which the shared double stores as is.
    useSharedValue: (initial: unknown) => {
      const value = reanimatedModule.useSharedValue(initial);
      return useRef({
        get: value.get,
        set: (next: unknown) =>
          value.set(typeof next === "function" ? next(value.get()) : next),
        get value() {
          return value.get();
        },
      }).current;
    },
  };
});

// Metro bundles the sources (the package's "react-native" entry), Node resolves
// lib: the patch covers every build, and so does this spec.
const root = path.dirname(require.resolve("@gorhom/bottom-sheet/package.json"));
const builds = ["src", "lib/module", "lib/commonjs"];

const size = (width: number, height: number) => ({
  width,
  height,
  scale: 2,
  fontScale: 1,
});
const PORTRAIT = size(375, 667);
const LANDSCAPE = size(667, 375);

const turnTo = (screen: typeof PORTRAIT, window = screen) =>
  Dimensions.set({ window, screen });

let showKeyboard: (event: object) => void;

const keyboardUp = (height: number, screenY: number) =>
  act(async () =>
    showKeyboard({
      duration: 250,
      easing: "keyboard",
      endCoordinates: { height, screenY },
    }),
  );

const mountSheet = async (build: string) => {
  const { useAnimatedKeyboard } = require(
    path.join(root, build, "hooks/useAnimatedKeyboard"),
  );
  const { result } = await renderHook(() => useAnimatedKeyboard());
  const { state } = result.current;
  return {
    focus: () =>
      act(async () =>
        state.set((current: object) => ({ ...current, target: 1 })),
      ),
    height: () => state.get().height,
  };
};

beforeEach(() => {
  jest.spyOn(Keyboard, "addListener").mockImplementation(((
    name: string,
    listener: (event: object) => void,
  ) => {
    if (name.endsWith("Show")) showKeyboard = listener;
    return { remove: () => {} };
  }) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  turnTo(PORTRAIT);
});

it("keys the patch to the installed @gorhom/bottom-sheet", () => {
  const { version } = require("@gorhom/bottom-sheet/package.json");
  expect(Object.keys(require("@/package.json").patchedDependencies)).toContain(
    `@gorhom/bottom-sheet@${version}`,
  );
});

describe.each(builds)("@gorhom/bottom-sheet %s", (build) => {
  test.each([
    ["portrait to landscape", PORTRAIT, LANDSCAPE, 200],
    ["landscape to portrait", LANDSCAPE, PORTRAIT, 260],
  ])(
    "takes the keyboard at its height after a turn from %s",
    async (_, from, to, height) => {
      turnTo(from);
      const sheet = await mountSheet(build);
      turnTo(to);
      await sheet.focus();
      await keyboardUp(height, to.height - height);
      expect(sheet.height()).toBe(height);
    },
  );

  test("counts Android's navigation bar under the keyboard", async () => {
    stubReactNative({ OS: "android" });
    turnTo(size(360, 780), size(360, 732));
    const sheet = await mountSheet(build);
    await sheet.focus();
    await keyboardUp(260, 780 - 48 - 260);
    expect(sheet.height()).toBe(308);
  });
});
