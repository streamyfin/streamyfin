import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVSearchField } from "./TVSearchField";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ body: 20 }),
}));
jest.mock("@/constants/TVSizes", () => ({
  useScaledTVSizes: () => ({ padding: { horizontal: 60 } }),
}));
jest.mock("@/modules/tv-search", () => ({ TvSearchView: () => null }));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);

beforeEach(() => stubReactNative({ OS: "android", isTV: true }));

// Android TV keeps the focus on the field once Back closes the keyboard, and
// nothing on the screen said so.
it("shows a white border while it has the focus", async () => {
  await render(<TVSearchField placeholder='Search' onChangeText={() => {}} />);
  const field = screen.getByTestId("tv-search-field");
  const border = () => {
    const style = StyleSheet.flatten(field.props.style);
    return [style.borderWidth, style.borderColor];
  };

  expect(border()).toEqual([2, "transparent"]);
  await fireEvent(field, "focus");
  expect(border()).toEqual([2, "#FFFFFF"]);
  await fireEvent(field, "blur");
  expect(border()).toEqual([2, "transparent"]);
});
