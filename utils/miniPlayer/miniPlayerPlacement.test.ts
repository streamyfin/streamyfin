import {
  type MiniPlayerPlacement,
  miniPlayerPlacement,
} from "./miniPlayerPlacement";

type Input = Parameters<typeof miniPlayerPlacement>[0];

const phone = (width: number, bottomInset: number): Input => ({
  isPad: false,
  width,
  bottomInset,
  windowBottomInset: 34,
});
const pad = (
  width: number,
  bottomInset = 20,
  windowBottomInset = 20,
): Input => ({ isPad: true, width, bottomInset, windowBottomInset });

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
      covered: 0,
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
      covered: 0,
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
      covered: 0,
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
      covered: 0,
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
      covered: 0,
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
      reserved: 0,
      covered: 95,
    },
  ],
  [
    "an iPad window with its tabs at the bottom docks it to them",
    pad(375, 62, 0),
    {
      kind: "docked",
      width: 375,
      bottom: 0,
      height: 129,
      radius: 0,
      reserved: 129,
      covered: 0,
    },
  ],
  [
    // The window and the tab are measured one after the other.
    "a home indicator read late is no tab bar",
    pad(695, 20, 10),
    {
      kind: "centered",
      width: 560,
      bottom: 28,
      height: 67,
      radius: 16,
      reserved: 0,
      covered: 95,
    },
  ],
  [
    "a 400 wide iPad window with its tabs on top keeps the side margins",
    pad(400),
    {
      kind: "centered",
      width: 368,
      bottom: 28,
      height: 67,
      radius: 16,
      reserved: 0,
      covered: 95,
    },
  ],
])("%s", (_label, input, placement) => {
  expect(miniPlayerPlacement(input)).toEqual(placement);
});
