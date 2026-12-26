import { act, render, screen } from "@testing-library/react-native";
import { TimeDisplay } from "@/components/video-player/controls/TimeDisplay";
import { TVTimeDisplay } from "@/components/video-player/controls/TVTimeDisplay";
import { shared } from "@/test-utils/reanimated";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("react-i18next", () => ({
  ...jest.requireActual("react-i18next"),
  useTranslation: () => ({
    t: (key: string, options?: { time: string }) => `${key} ${options?.time}`,
  }),
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 0, 1, 20, 0, 0));
});

afterEach(() => {
  jest.useRealTimers();
});

const wait = (minutes: number) =>
  act(() => {
    jest.advanceTimersByTime(minutes * 60_000);
  });

// Paused, the position stops ticking while the clock does not, so the end of
// the film moves later with every minute the bar stays on screen.
test("moves the end time on while playback is paused", async () => {
  await render(
    <TimeDisplay currentTime={0} remainingTime={90 * 60_000} enabled />,
  );
  expect(screen.getByText("player.ends_at 21:30")).toBeOnTheScreen();

  await wait(20);

  expect(screen.getByText("player.ends_at 21:50")).toBeOnTheScreen();
});

test("moves the end time on while playback is paused on TV", async () => {
  await render(
    <TVTimeDisplay
      progress={shared(0)}
      max={shared(90 * 60_000)}
      isSeeking={shared(false)}
      enabled
      isLiveTV={false}
    />,
  );
  const before = screen.getByText(/player\.ends_at/).props.children;

  await wait(20);

  expect(screen.getByText(/player\.ends_at/).props.children).not.toBe(before);
});

test("shows a dash while the duration is unknown", async () => {
  await render(
    <TimeDisplay
      currentTime={0}
      remainingTime={Number.POSITIVE_INFINITY}
      enabled
    />,
  );

  expect(screen.getByText("player.ends_at —")).toBeOnTheScreen();
});

test("runs no clock while the row is hidden", async () => {
  const interval = jest.spyOn(globalThis, "setInterval");

  await render(
    <TimeDisplay currentTime={0} remainingTime={60_000} enabled={false} />,
  );

  expect(interval).not.toHaveBeenCalled();
  interval.mockRestore();
});
