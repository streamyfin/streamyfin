import { render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { registerCSS } from "@/test-utils/registerCSS";
import { Text } from "./Text";

describe.each([
  ["a phone", false],
  ["a TV", true],
])("Text on %s", (_, isTV) => {
  const colorOf = (label: string) =>
    StyleSheet.flatten(screen.getByText(label).props.style).color;

  beforeEach(() => {
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(isTV);
    registerCSS(".text-neutral-500 { color: #737373; }");
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("is white by default", async () => {
    await render(<Text>Title</Text>);

    expect(colorOf("Title")).toBe("white");
  });

  // The white is an inline style, which wins over a class on the same element.
  it("takes the color of its caller's class", async () => {
    await render(<Text className='text-neutral-500'>Subtitle</Text>);

    expect(colorOf("Subtitle")).toBe("#737373");
  });
});
