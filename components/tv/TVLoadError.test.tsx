import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { TVLoadError } from "@/components/tv/TVLoadError";

// The real button reaches for the session and its native modules.
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: jest.requireActual("react-native").Pressable,
}));

// tvOS only moves the focus to what lies straight ahead: Retry's focus guide has
// to lie below every button of the bar above it, not only below the middle ones.
test("keeps Retry's focus guide as wide as the page", async () => {
  await render(<TVLoadError onRetry={jest.fn()} />);

  const error = StyleSheet.flatten(
    screen.getByText("common.something_went_wrong").parent?.props.style,
  );
  expect(error.alignItems).toBeUndefined();
  // The collection centers what it shows in place of its posters.
  expect(error.alignSelf).toBe("stretch");
});

// Another press during React Query's wait between two tries would skip it.
test("shows a spinner on Retry while it tries again, and ignores a press", async () => {
  const onRetry = jest.fn();
  const view = await render(<TVLoadError onRetry={onRetry} />);
  const retry = screen.getByText("home.retry");
  expect(retry).toHaveStyle({ opacity: 1 });

  await view.rerender(<TVLoadError onRetry={onRetry} retrying />);
  expect(screen.getByText("home.retry")).toBe(retry);
  expect(retry).toHaveStyle({ opacity: 0 });
  await fireEvent.press(retry);
  expect(onRetry).not.toHaveBeenCalled();

  await view.rerender(<TVLoadError onRetry={onRetry} />);
  await fireEvent.press(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
});
