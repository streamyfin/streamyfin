import { Ionicons } from "@expo/vector-icons";
import { render, screen } from "@testing-library/react-native";
import { TVOptionCard } from "./TVOptionCard";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20 }),
  useTVTextGrowth: () => 1,
}));
// The hook only drives the focus scale; its import drags in the provider graph.
jest.mock("./hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: jest.fn(() => null) }));

beforeEach(() => jest.mocked(Ionicons).mockClear());

test.each([
  ["marks the pick", true, undefined, 1],
  ["leaves the others unmarked", false, undefined, 0],
  ["gives a small card's label all its room", true, false, 0],
])("%s", async (_name, selected, showCheckmark, marks) => {
  await render(
    <TVOptionCard
      label='M'
      selected={selected}
      showCheckmark={showCheckmark}
      onPress={() => {}}
    />,
  );

  expect(screen.getByText("M")).toBeOnTheScreen();
  expect(Ionicons).toHaveBeenCalledTimes(marks);
});
