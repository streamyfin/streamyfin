import { act, render, screen } from "@testing-library/react-native";
import type { TestInstance } from "test-renderer";
import { TVOptionSelector } from "./TVOptionSelector";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
  useTVTextGrowth: () => 1,
}));
// The hook only drives the focus scale; its import drags in the provider graph.
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));

// The sheet hides its cards and Cancel behind the 100 ms isReady gate it
// opened with; only the preferred focus may wait for that timer.
const preferredFocusOf = (node: TestInstance | null) => {
  let current = node;
  while (current && !("hasTVPreferredFocus" in current.props)) {
    current = current.parent;
  }
  return current?.props.hasTVPreferredFocus;
};

const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

const options = [
  { label: "English", value: "eng", selected: true },
  { label: "French", value: "fre", selected: false },
];

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["performance"] });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("renders its options and Cancel before the focus timer fires", async () => {
  await render(
    <TVOptionSelector
      visible
      title='Audio'
      options={options}
      onSelect={() => {}}
      onClose={() => {}}
    />,
  );

  expect(screen.getByText("English")).toBeTruthy();
  expect(screen.getByText("French")).toBeTruthy();
  expect(screen.getByText("Cancel")).toBeTruthy();
  expect(preferredFocusOf(screen.getByText("English"))).toBe(false);

  await advance(100);

  expect(preferredFocusOf(screen.getByText("English"))).toBe(true);
  expect(preferredFocusOf(screen.getByText("French"))).toBe(false);
});
