import { scrollAboveKeyboard } from "./scrollAboveKeyboard";

const at = (y: number, height: number) => ({ x: 0, y, width: 300, height });
// Read on a 360 dp phone: the message under the field, half behind the keyboard.
const page = {
  scroll: at(101, 679),
  content: at(101, 1400),
  offset: 0,
  keyboardTop: 481,
  gap: 12,
};

test("scrolls what the keyboard covers above it", () => {
  expect(scrollAboveKeyboard({ ...page, view: at(474, 32) })).toBe(37);
});

test("counts what is already scrolled", () => {
  expect(
    scrollAboveKeyboard({
      ...page,
      content: at(-99, 1400),
      offset: 200,
      view: at(474, 32),
    }),
  ).toBe(237);
});

test("leaves the page where it is when the view is in sight", () => {
  expect(scrollAboveKeyboard({ ...page, view: at(400, 32) })).toBeNull();
});

test("trusts the scroll events over frames measured before the last drag", () => {
  // Drawn at 300, in sight, but still measured 260 lower.
  expect(
    scrollAboveKeyboard({ ...page, offset: 260, view: at(560, 32) }),
  ).toBeNull();
});

test("does not follow a keyboard that leaves no room, as during a swap", () => {
  expect(
    scrollAboveKeyboard({ ...page, keyboardTop: 45, view: at(300, 32) }),
  ).toBeNull();
});
