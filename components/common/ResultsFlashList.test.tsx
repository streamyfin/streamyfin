import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import {
  flashListOffset,
  flashListTopRow,
  scrollFlashList,
} from "@/test-utils/flashList";
import { stubReactNative } from "@/test-utils/reactNative";
import { ResultsFlashList } from "./ResultsFlashList";

jest.mock(
  "@shopify/flash-list",
  () => jest.requireActual("@/test-utils/flashList").flashListModule,
);
const HEADER_HEIGHT = 90;
jest.mock("expo-router/react-navigation", () => ({
  useHeaderHeight: () => 90,
}));

afterEach(() => jest.restoreAllMocks());

const list = (
  resultKey: string | null,
  titles: string[],
  opensFurtherDown = false,
) => (
  <ResultsFlashList
    resultKey={resultKey}
    opensFurtherDown={opensFurtherDown}
    data={titles}
    keyExtractor={(title) => title}
    renderItem={({ item }) => <Text>{item}</Text>}
    ListHeaderComponent={<Text>header</Text>}
  />
);

const A_TO_E = ["A", "B", "C", "D", "E"];

describe.each([
  ["ios", -HEADER_HEIGHT],
  ["android", 0],
] as const)("on %s", (OS, topOffset) => {
  beforeEach(() => stubReactNative({ OS, isTV: false }));

  // A list that has just mounted has no inset yet to aim at.
  test("leaves a list that has just mounted where it is", async () => {
    await render(list("first", A_TO_E));

    expect(flashListOffset()).toBe(0);
  });

  // Sent to its top before it has the inset, it would get the inset on top.
  test("leaves a list that mounted before its first results where it is", async () => {
    await render(list(null, []));
    await screen.rerender(list("first", A_TO_E));

    expect(flashListOffset()).toBe(0);
  });

  test("shows other results from their top, under the header", async () => {
    await render(list("first", A_TO_E));
    await scrollFlashList(300);
    await screen.rerender(list("second", ["X", "Y", "Z"]));

    expect(flashListOffset()).toBe(topOffset);
    expect(flashListTopRow()).toHaveTextContent("X");
  });

  // The list holds the title at its top in place when the data changes.
  test("shows them from their top though they hold the title on screen", async () => {
    await render(list("first", A_TO_E));
    await scrollFlashList(100);
    await screen.rerender(list("second", [...A_TO_E].reverse()));

    expect(flashListOffset()).toBe(topOffset);
    expect(flashListTopRow()).toHaveTextContent("E");
  });

  test("stays at the top when they land after the list was emptied", async () => {
    await render(list("first", A_TO_E));
    await screen.rerender(list("second", []));
    expect(flashListOffset()).toBe(topOffset);
    await screen.rerender(list("second", [...A_TO_E].reverse()));

    expect(flashListOffset()).toBe(topOffset);
  });

  test("waits for the results that replace the ones still shown", async () => {
    await render(list("first", A_TO_E));
    await scrollFlashList(300);
    await screen.rerender(list(null, A_TO_E));
    expect(flashListOffset()).toBe(300);
    await screen.rerender(list("second", ["X", "Y", "Z"]));

    expect(flashListOffset()).toBe(topOffset);
  });

  test("leaves results that open further down to who sends the list there", async () => {
    await render(list("first", A_TO_E, true));
    await scrollFlashList(300);
    await screen.rerender(list("second", A_TO_E, true));
    expect(flashListOffset()).toBe(300);

    await screen.rerender(list("third", A_TO_E));
    expect(flashListOffset()).toBe(topOffset);
  });

  test("keeps its place when more of the same results load", async () => {
    await render(list("first", A_TO_E));
    await scrollFlashList(300);
    await screen.rerender(list("first", [...A_TO_E, "F", "G"]));

    expect(flashListOffset()).toBe(300);
  });

  test("keeps its header mounted through all of it", async () => {
    await render(list("first", A_TO_E));
    const header = screen.getByText("header");
    await screen.rerender(list("second", []));
    await screen.rerender(list("second", ["X"]));

    expect(screen.getByText("header")).toBe(header);
  });
});
