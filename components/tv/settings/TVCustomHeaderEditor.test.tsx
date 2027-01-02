import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { isValidElement, type ReactNode, useState } from "react";
import { Platform } from "react-native";
import type { CustomHeader } from "@/utils/customHeaders";
import { TVCustomHeaderEditor } from "./TVCustomHeaderEditor";

const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
jest.mock(
  "react-i18next",
  () => jest.requireActual("@/test-utils/i18next").translationWithValuesModule,
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ body: 20, callout: 18 }),
}));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/hooks/useTVOptionModal", () => ({
  useTVOptionModal: () => ({ showOptions: jest.fn() }),
}));
jest.mock("expo-router", () => ({ useFocusEffect: () => {} }));

const HEADERS = ["X-One", "X-Two", "X-Three"].map((key) => ({
  key,
  value: "1",
  enabled: true,
}));

const Form = () => {
  const [headers, setHeaders] = useState<CustomHeader[]>(HEADERS);
  return (
    <TVCustomHeaderEditor
      serviceLabel='Jellyfin'
      headers={headers}
      onHeadersChange={setHeaders}
    />
  );
};

/** The first text inside a view: the label of the row it draws. */
const labelOf = (node: ReactNode): string | undefined => {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    for (const each of node) {
      const label = labelOf(each);
      if (label) return label;
    }
    return undefined;
  }
  return isValidElement<{ children?: ReactNode }>(node)
    ? labelOf(node.props.children)
    : undefined;
};
const focusedBy = async (label: string, index = 0) => {
  mockRequestTVFocus.mockClear();
  await fireEvent.press(screen.getAllByText(label)[index]);
  await waitFor(() => expect(mockRequestTVFocus).toHaveBeenCalledTimes(1));
  return labelOf(mockRequestTVFocus.mock.calls[0][0].props.children);
};

// The row that had the focus goes. Left alone, the focus landed above the
// editor, on the button that folds it or on the server's address.
it("keeps the focus in the editor when a header goes", async () => {
  await render(<Form />);
  expect(await focusedBy("common.remove", 1)).toBe("X-Three");
  expect(await focusedBy("common.remove", 1)).toBe("X-One");
  expect(await focusedBy("common.remove")).toBe("custom_headers.add_preset");
  expect(screen.getByText("custom_headers.no_headers")).toBeOnTheScreen();
});

it("gives the focus to Add preset when every header is cleared", async () => {
  await render(<Form />);
  expect(await focusedBy("custom_headers.clear_headers")).toBe(
    "custom_headers.add_preset",
  );
});

// tvOS scrolls to a row as it gets the focus. Asked for before the headers
// went, Add preset then moved up with it, under the tab bar.
it.each([
  ["ios", true],
  ["android", false],
] as const)(
  "on %s, asks for Add preset once the headers are gone: %s",
  async (os, gone) => {
    const platform = jest.replaceProperty(Platform, "OS", os);
    await render(<Form />);
    let empty: boolean | undefined;
    mockRequestTVFocus.mockImplementation(() => {
      empty = screen.queryByText("custom_headers.no_headers") !== null;
    });
    await focusedBy("custom_headers.clear_headers");
    expect(empty).toBe(gone);
    mockRequestTVFocus.mockReset();
    platform.restore();
  },
);

// The first server is added here, before any settings page can be reached.
it("says under the field which character cannot be sent, and moves no focus", async () => {
  await render(<Form />);
  mockRequestTVFocus.mockClear();
  const value = screen.getAllByPlaceholderText(
    "custom_headers.header_value_placeholder",
  )[0];

  await fireEvent.changeText(value, "clé");
  expect(
    screen.getByText("custom_headers.refused_character: é"),
  ).toBeOnTheScreen();
  // The same field: one mounted again would close the keyboard.
  expect(
    screen.getAllByPlaceholderText(
      "custom_headers.header_value_placeholder",
    )[0],
  ).toBe(value);
  expect(mockRequestTVFocus).not.toHaveBeenCalled();

  await fireEvent.changeText(value, "cle");
  expect(screen.queryByText(/refused_character/)).toBeNull();
});
