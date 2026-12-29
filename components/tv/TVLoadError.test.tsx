import { render, screen } from "@testing-library/react-native";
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
