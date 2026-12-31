import { settledWithin } from "./settledWithin";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const LIMIT_MS = 1000;

test.each<[string, () => Promise<unknown>]>([
  ["succeeds", async () => "done"],
  ["fails", () => Promise.reject(new Error("refused"))],
])(
  "resolves as soon as the work %s, and leaves no timer",
  async (_how, work) => {
    await expect(settledWithin(work(), LIMIT_MS)).resolves.toBeUndefined();

    expect(jest.getTimerCount()).toBe(0);
  },
);

test("resolves at the limit when the work never settles", async () => {
  let isOver = false;
  void settledWithin(new Promise(() => {}), LIMIT_MS).then(() => {
    isOver = true;
  });

  await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
  expect(isOver).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  expect(isOver).toBe(true);
});
