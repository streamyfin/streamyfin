import { armPressedOpener, pressAsOpener } from "./tvModalOpener";

test("arms the control whose press pushes a modal", () => {
  const arm = jest.fn();

  pressAsOpener(arm, () => armPressedOpener());

  expect(arm).toHaveBeenCalledTimes(1);
});

test("a press that pushes no modal never arms its control", () => {
  const arm = jest.fn();

  pressAsOpener(arm, () => {});

  expect(arm).not.toHaveBeenCalled();
});

test("a modal pushed after the press has ended arms nothing", () => {
  const arm = jest.fn();
  pressAsOpener(arm, () => {});

  armPressedOpener();

  expect(arm).not.toHaveBeenCalled();
});

test("the slot is restored when onPress throws", () => {
  const arm = jest.fn();

  expect(() =>
    pressAsOpener(arm, () => {
      throw new Error("press failed");
    }),
  ).toThrow("press failed");
  armPressedOpener();

  expect(arm).not.toHaveBeenCalled();
});

test("a nested press arms only the innermost control", () => {
  const outer = jest.fn();
  const inner = jest.fn();

  pressAsOpener(outer, () => pressAsOpener(inner, () => armPressedOpener()));

  expect(inner).toHaveBeenCalledTimes(1);
  expect(outer).not.toHaveBeenCalled();
});
