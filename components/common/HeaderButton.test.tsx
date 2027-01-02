import { Platform } from "react-native";
import { HEADER_FILL, HEADER_TOUCH_TARGET } from "@/constants/Header";
import { headerFill, headerPress } from "./HeaderButton";

const onPlatform = (os: typeof Platform.OS, isTV = false) => {
  jest.replaceProperty(Platform, "OS", os);
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(isTV);
};

/** How far a press reaches past the fill. */
const slop = (kind?: Parameters<typeof headerPress>[0]) => {
  const press = headerPress(kind);
  if (!press) throw new Error("The header has no fills here");
  return press.hitSlop as Record<"left" | "right" | "top" | "bottom", number>;
};

afterEach(() => jest.restoreAllMocks());

// Material's least touch target. The fills are smaller, the slop makes it up.
test("gives an Android button its touch target", () => {
  onPlatform("android");
  const { left, right, top, bottom } = slop();
  expect(left + HEADER_FILL.size + right).toBe(HEADER_TOUCH_TARGET);
  expect(top + HEADER_FILL.size + bottom).toBe(HEADER_TOUCH_TARGET);
});

test.each([
  ["first", { leading: true }],
  ["last", {}],
])("draws the header's %s button as a full circle", (_, kind) => {
  onPlatform("android");
  expect(headerFill(kind)).toMatchObject({
    height: HEADER_FILL.size,
    minWidth: HEADER_FILL.size,
    borderRadius: HEADER_FILL.size / 2,
  });
});

// The downloads page shows "..." there until it knows their size.
test("gives a button with a short word its touch target", () => {
  onPlatform("android");
  const { left, right } = slop({ text: true });
  const width = Number(headerFill({ text: true })?.minWidth);
  expect(left + width + right).toBeGreaterThanOrEqual(HEADER_TOUCH_TARGET);
});

// Two that overlap would leave the press to whichever was drawn last.
test("ends a button's touch target where the next one's starts", () => {
  onPlatform("android");
  const { left, right } = slop();
  expect(right + left).toBeLessThanOrEqual(HEADER_FILL.gap);
});

test("ripples on an Android phone only", () => {
  onPlatform("android");
  expect(headerPress()?.android_ripple).toBeDefined();
  onPlatform("android", true);
  expect(headerPress()).toBeUndefined();
  onPlatform("ios");
  expect(headerPress()).toBeUndefined();
});
