import { render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { registerCSS } from "@/test-utils/registerCSS";
import { Badge } from "./Badge";

describe("Badge on Android", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    ["purple", Colors.white],
    ["gray", Colors.foreground],
  ] as const)("the text of a %s badge", async (variant, expected) => {
    await render(<Badge text='4K' variant={variant} />);
    expect(StyleSheet.flatten(screen.getByText("4K").props.style).color).toBe(
      expected,
    );
  });
});

// The iOS badge is glass for both variants: neither has the purple fill that
// asks for pure white.
describe("Badge on iOS", () => {
  test.each(["purple", "gray"] as const)(
    "the text of a %s badge",
    async (variant) => {
      const foreground = Colors.foreground.toLowerCase();
      registerCSS(`.text-foreground { color: ${foreground}; }`);
      await render(<Badge text='4K' variant={variant} />);
      expect(StyleSheet.flatten(screen.getByText("4K").props.style).color).toBe(
        foreground,
      );
    },
  );
});
