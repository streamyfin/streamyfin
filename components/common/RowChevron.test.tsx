import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { ListItem } from "@/components/list/ListItem";
import { RowChevron } from "./RowChevron";

jest.mock("@expo/vector-icons", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    Ionicons: ({ name, ...props }: { name: string }) => (
      <Text testID={`icon-${name}`} {...props} />
    ),
  };
});

// Jest draws no font. Measured in Ionicons.ttf: at 18 pt the glyph stops this
// far from the right side of its box, which put it that much further in than
// a switch or a value on the row above.
const BLANK_AT_18 = { "chevron-forward": 5.62, "chevron-expand-sharp": 3.62 };

const marginOf = (icon: string) =>
  StyleSheet.flatten(screen.getByTestId(`icon-${icon}`).props.style)
    ?.marginRight ?? 0;

describe("RowChevron", () => {
  it.each([
    ["forward", "chevron-forward"],
    ["expand", "chevron-expand-sharp"],
  ] as const)(
    "ends the %s chevron on the row's own margin",
    async (kind, icon) => {
      await render(<RowChevron kind={kind} />);

      expect(BLANK_AT_18[icon] + marginOf(icon)).toBeCloseTo(0, 1);
    },
  );

  it("is what a list row shows its arrow with", async () => {
    await render(<ListItem title='Sessions' showArrow />);

    expect(
      BLANK_AT_18["chevron-forward"] + marginOf("chevron-forward"),
    ).toBeCloseTo(0, 1);
  });
});
