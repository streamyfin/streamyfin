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
test.each([
  ["narrow", {}, HEADER_FILL.width],
  ["leading", { leading: true }, HEADER_FILL.leadingWidth],
])("gives a %s Android button its touch target", (_, kind, width) => {
  onPlatform("android");
  const { left, right, top, bottom } = slop(kind);
  expect(left + width + right).toBe(HEADER_TOUCH_TARGET);
  expect(top + HEADER_FILL.height + bottom).toBe(HEADER_TOUCH_TARGET);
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
