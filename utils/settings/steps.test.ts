import { stepFrom, stepValues } from "./steps";

const SIZE = { kind: "stepper", min: 0.1, max: 3, step: 0.1 } as const;
const FINE = { kind: "stepper", min: 0.24, max: 2.75, step: 0.5 } as const;
const MARGIN = { kind: "stepper", min: -100, max: 100, step: 5 } as const;

describe("stepFrom", () => {
  it.each([
    [SIZE, 1, 1, 1.1],
    // 1.1 + 0.1 is 1.2000000000000002.
    [SIZE, 1.1, 1, 1.2],
    [SIZE, 0.3, -1, 0.2],
    [MARGIN, 25, -1, 20],
    [MARGIN, 0, -1, -5],
    // Off the grid, a step keeps its distance.
    [MARGIN, 23, 1, 28],
    [MARGIN, 98, 1, 100],
    // Stored outside today's bounds: the step toward them brings it back.
    [SIZE, 5, -1, 3],
    [SIZE, undefined, 1, 0.2],
    // A bound finer than the step is reached as it is, not rounded past.
    [FINE, 2.7, 1, 2.75],
    [FINE, 0.3, -1, 0.24],
  ])("%j from %p by %p gives %p", (control, value, direction, next) => {
    expect(stepFrom(control, value, direction as 1 | -1)).toBe(next);
  });

  it.each([
    [SIZE, 3, 1],
    [SIZE, 0.1, -1],
    [SIZE, 5, 1],
  ])("%j has no step from %p by %p", (control, value, direction) => {
    expect(stepFrom(control, value, direction as 1 | -1)).toBeNull();
  });
});

describe("stepValues", () => {
  it("lists every step between the bounds", () => {
    const sizes = stepValues(SIZE, 1);
    expect(sizes).toHaveLength(30);
    expect(sizes.slice(0, 3)).toEqual([0.1, 0.2, 0.3]);
    expect(sizes.at(-1)).toBe(3);
    expect(stepValues(MARGIN, 0)).toHaveLength(41);
  });

  it("ends on the maximum when the steps miss it", () => {
    expect(
      stepValues({ kind: "stepper", min: 0, max: 10, step: 4 }, 0),
    ).toEqual([0, 4, 8, 10]);
  });

  it("places a value off the steps, or outside the bounds, in order", () => {
    expect(stepValues(MARGIN, 23).slice(24, 27)).toEqual([20, 23, 25]);
    expect(stepValues(SIZE, 5).at(-1)).toBe(5);
    // An administrator can send 124 %: 1.2 stays on offer beside it.
    expect(stepValues(SIZE, 1.24).slice(10, 14)).toEqual([1.1, 1.2, 1.24, 1.3]);
  });

  it("keeps the stored value itself where it stands for a step", () => {
    const stored = 1.1 + 0.1;
    expect(stepValues(SIZE, stored)).toHaveLength(30);
    expect(stepValues(SIZE, stored)[11]).toBe(stored);
  });
});
