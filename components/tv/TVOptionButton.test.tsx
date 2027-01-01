import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { TVOptionButton } from "./TVOptionButton";

let mockTextGrowth = 1;
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20 }),
  useTVTextGrowth: () => mockTextGrowth,
}));
// The hook only drives the focus scale; its import drags in the provider graph.
jest.mock("./hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: true,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));
jest.mock("@/hooks/useTVModalOpener", () => ({
  useTVModalOpener: ({ onPress }: { onPress: () => void }) => ({ onPress }),
}));

const maxWidth = () =>
  StyleSheet.flatten(screen.getByText("Audio").parent?.props.style).maxWidth;

// With a fixed limit, larger text left room for a dozen letters of the track.
test("the width limit grows with the text", async () => {
  const button = (
    <TVOptionButton
      label='Audio'
      value='English'
      maxWidth={280}
      onPress={() => {}}
    />
  );
  const { rerender } = await render(button);
  expect(maxWidth()).toBe(280);

  mockTextGrowth = 1.4;
  await rerender(
    <TVOptionButton
      label='Audio'
      value='French'
      maxWidth={280}
      onPress={() => {}}
    />,
  );
  expect(maxWidth()).toBeCloseTo(392);
});

test("a button without a limit keeps none", async () => {
  await render(<TVOptionButton label='Audio' value='x' onPress={() => {}} />);
  expect(maxWidth()).toBeUndefined();
});
