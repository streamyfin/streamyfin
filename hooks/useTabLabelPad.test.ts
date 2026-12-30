import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { Dimensions, Platform } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { tabLabelsCutWidthsAtom } from "@/utils/atoms/tabBar";
import { useTabLabelPad } from "./useTabLabelPad";

/** iPadOS 27 and later, as playerPanel.test.ts holds. */
let mockCapsule = true;
jest.mock("@/utils/player/playerPanel", () =>
  // Not a getter beside a spread: Babel would read it once, on load.
  Object.defineProperty(
    { ...jest.requireActual("@/utils/player/playerPanel") },
    "tabsAreCapsule",
    { get: () => mockCapsule },
  ),
);

const LABELS = ["Accueil", "Bibliothèque", "More"];
const NBSP = "\u00a0";

const onDevice = (
  isPad: boolean,
  width: number,
  height: number,
  OS: "ios" | "android" = "ios",
) => {
  stubReactNative({ OS });
  Object.defineProperty(Platform, "isPad", {
    value: isPad,
    configurable: true,
  });
  const size = { width, height, scale: 2, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
};

let store = createStore();
const home = async () => {
  const { result } = await renderHook(() => useTabLabelPad(LABELS), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(Provider, { store }, children),
  });
  return () => result.current("Accueil");
};

beforeEach(() => {
  mockCapsule = true;
  store = createStore();
});
afterEach(() => onDevice(false, 402, 874));

test("a couched iPad widens the label to its room", async () => {
  onDevice(true, 1210, 834);
  const label = await home();
  expect(label()).toBe(`\u200e${NBSP.repeat(23)}Accueil${NBSP.repeat(23)}`);
});

test("turned upright, the label is itself again", async () => {
  onDevice(true, 1210, 834);
  const label = await home();
  await act(async () => onDevice(true, 834, 1210));
  expect(label()).toBe("Accueil");
});

test("a label cut at a width stays short there, and only there", async () => {
  onDevice(true, 1130, 834);
  const label = await home();
  await act(async () => store.set(tabLabelsCutWidthsAtom, [1130]));
  expect(label()).toBe("Accueil");

  await act(async () => onDevice(true, 1210, 834));
  expect(label()).toContain(NBSP);
  await act(async () => onDevice(true, 1130, 834));
  expect(label()).toBe("Accueil");
});

test("before iPadOS 27 the label keeps its own width", async () => {
  mockCapsule = false;
  onDevice(true, 1210, 834);
  expect((await home())()).toBe("Accueil");
});

test.each([
  ["a couched iPhone", 874, 402, "ios"],
  ["a couched Android tablet", 1280, 800, "android"],
] as const)("%s keeps its labels", async (_label, width, height, OS) => {
  onDevice(false, width, height, OS);
  expect((await home())()).toBe("Accueil");
});
