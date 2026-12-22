import {
  type MiniPlayerPlacement,
  miniPlayerPlacement,
} from "./miniPlayerPlacement";

type Input = Parameters<typeof miniPlayerPlacement>[0];

const phone = (width: number, bottomInset: number): Input => ({
  isPad: false,
  width,
  bottomInset,
});
const pad = (width: number): Input => ({ isPad: true, width, bottomInset: 20 });

test.each<[string, Input, MiniPlayerPlacement]>([
  [
    "an iPhone goes on behind the floating tabs",
    phone(402, 83),
    {
      kind: "docked",
      width: 402,
      bottom: 0,
      height: 150,
      radius: 0,
      reserved: 150,
    },
  ],
  [
    "a small iPhone does too",
    phone(390, 83),
    {
      kind: "docked",
      width: 390,
      bottom: 0,
      height: 150,
      radius: 0,
      reserved: 150,
    },
  ],
  [
    "a tab never opened counts the home indicator only",
    phone(402, 34),
    {
      kind: "docked",
      width: 402,
      bottom: 0,
      height: 101,
      radius: 0,
      reserved: 101,
    },
  ],
  [
    "solid tabs leave the bar its own height",
    phone(360, 0),
    {
      kind: "docked",
      width: 360,
      bottom: 0,
      height: 67,
      radius: 0,
      reserved: 67,
    },
  ],
  [
    "an Android tablet is docked like a phone",
    phone(800, 0),
    {
      kind: "docked",
      width: 800,
      bottom: 0,
      height: 67,
      radius: 0,
      reserved: 67,
    },
  ],
  [
    "an iPad floats it at the center",
    pad(834),
    {
      kind: "centered",
      width: 560,
      bottom: 28,
      height: 67,
      radius: 16,
      reserved: 95,
    },
  ],
  [
    "a narrow iPad window keeps its side margins",
    pad(400),
    {
      kind: "centered",
      width: 368,
      bottom: 28,
      height: 67,
      radius: 16,
      reserved: 95,
    },
  ],
])("%s", (_label, input, placement) => {
  expect(miniPlayerPlacement(input)).toEqual(placement);
});
