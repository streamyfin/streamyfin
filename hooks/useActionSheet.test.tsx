import { render, renderHook } from "@testing-library/react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Colors } from "@/constants/Colors";
import { ActionSheetInsets, useActionSheet } from "./useActionSheet";

type Insets = { top: number; right: number; bottom: number; left: number };

const mockShowActionSheet = jest.fn();
let mockInsets: Insets = { top: 0, right: 0, bottom: 48, left: 0 };

jest.mock("@expo/react-native-action-sheet", () => ({
  useActionSheet: () => ({ showActionSheetWithOptions: mockShowActionSheet }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: jest.fn(() => mockInsets),
}));

/** Has the root layout's keeper hold these insets. */
const keepInsets = async (insets: Insets) => {
  mockInsets = insets;
  await render(<ActionSheetInsets />);
};

const openedOptions = () => mockShowActionSheet.mock.calls[0][0];
const openedStyle = () => openedOptions().containerStyle;

describe("useActionSheet", () => {
  beforeEach(() => mockShowActionSheet.mockClear());

  test("keeps the sheet above the navigation bar", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());
    const callback = () => {};

    result.current.showActionSheetWithOptions(
      { options: ["Cancel"] },
      callback,
    );

    expect(mockShowActionSheet).toHaveBeenCalledWith(
      {
        options: ["Cancel"],
        containerStyle: {
          backgroundColor: "#171717",
          paddingBottom: 48,
          paddingLeft: 0,
          paddingRight: 0,
        },
        textStyle: { color: Colors.foreground },
        titleTextStyle: { color: Colors.foregroundMuted },
        messageTextStyle: { color: Colors.foregroundMuted },
        destructiveColor: Colors.danger,
      },
      callback,
    );
  });

  // Landscape with three-button navigation puts the bar on a side, with no
  // bottom inset: the rows ran under it and taps there went to the bar.
  test("keeps the rows clear of a bar on the side", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 0, left: 48 });
    const { result } = await renderHook(() => useActionSheet());

    result.current.showActionSheetWithOptions(
      { options: ["Cancel"] },
      () => {},
    );

    expect(openedStyle()).toEqual({
      backgroundColor: "#171717",
      paddingBottom: 0,
      paddingLeft: 48,
      paddingRight: 0,
    });
  });

  test("keeps the caller's container style", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());

    result.current.showActionSheetWithOptions(
      {
        options: ["Cancel"],
        containerStyle: { backgroundColor: "black", paddingBottom: 60 },
      },
      () => {},
    );

    expect(openedStyle()).toEqual({
      paddingBottom: 60,
      paddingLeft: 0,
      paddingRight: 0,
      backgroundColor: "black",
    });
  });

  test("lets the caller override the palette", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());

    result.current.showActionSheetWithOptions(
      {
        options: ["Cancel"],
        containerStyle: { backgroundColor: "#111111" },
        textStyle: { color: "#222222" },
        titleTextStyle: { color: "#333333" },
        messageTextStyle: { color: "#444444" },
        destructiveColor: "#555555",
      },
      () => {},
    );

    expect(openedStyle()).toEqual({
      backgroundColor: "#111111",
      paddingBottom: 48,
      paddingLeft: 0,
      paddingRight: 0,
    });
    expect(openedOptions().textStyle).toEqual({ color: "#222222" });
    expect(openedOptions().titleTextStyle).toEqual({ color: "#333333" });
    expect(openedOptions().messageTextStyle).toEqual({ color: "#444444" });
    expect(openedOptions().destructiveColor).toBe("#555555");
  });

  test("merges part of the caller's text style with the dark text color", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());

    result.current.showActionSheetWithOptions(
      {
        options: ["Cancel"],
        textStyle: { fontWeight: "600" },
      },
      () => {},
    );

    expect(openedOptions().textStyle).toEqual({
      color: Colors.foreground,
      fontWeight: "600",
    });
  });

  test("does not add tint colors for the caller", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());

    result.current.showActionSheetWithOptions(
      { options: ["Cancel"] },
      () => {},
    );

    expect(openedOptions()).not.toHaveProperty("tintColor");
    expect(openedOptions()).not.toHaveProperty("cancelButtonTintColor");
  });

  test("opens with the insets of the moment it opens", async () => {
    await keepInsets({ top: 0, right: 0, bottom: 48, left: 0 });
    const { result } = await renderHook(() => useActionSheet());
    // The phone turns to landscape while the screen stays mounted.
    await keepInsets({ top: 0, right: 48, bottom: 0, left: 0 });

    result.current.showActionSheetWithOptions(
      { options: ["Cancel"] },
      () => {},
    );

    expect(openedStyle()).toEqual({
      backgroundColor: "#171717",
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 48,
    });
  });

  // Every poster with an item menu calls this hook. Subscribed to the insets,
  // they all rendered again each time the player hid or showed the system
  // bars.
  test("does not subscribe to the insets", async () => {
    jest.mocked(useSafeAreaInsets).mockClear();

    await renderHook(() => useActionSheet());

    expect(useSafeAreaInsets).not.toHaveBeenCalled();
  });
});
