import { render, screen } from "@testing-library/react-native";
import { MusicPlayAllHeader } from "./MusicPlayAllHeader";

// Seen on a 360 dp phone in Italian, German, Hungarian, Greek and Russian: the
// two labels are wider than the screen together, and Shuffle was cut off.
test("moves Shuffle to a second line when both buttons do not fit", async () => {
  await render(
    <MusicPlayAllHeader
      onPlayAll={() => {}}
      onShuffle={() => {}}
      isStarting={false}
    />,
  );

  const row = screen.getByRole("button", { name: "music.shuffle" }).parent;
  expect(row?.props.className.split(" ")).toEqual(
    expect.arrayContaining(["flex-row", "flex-wrap"]),
  );
});

// Half a line gap higher than its own box, as the page was drawn before
// NativeWind 5, whose `gap-*` moves nothing.
test("keeps the buttons where they were above the list", async () => {
  await render(
    <MusicPlayAllHeader
      onPlayAll={() => {}}
      onShuffle={() => {}}
      isStarting={false}
    />,
  );

  const row = screen.getByRole("button", { name: "music.shuffle" }).parent;
  expect(row?.props.className.split(" ")).toEqual(
    expect.arrayContaining(["gap-y-3", "-mt-1.5", "pb-1.5"]),
  );
});
