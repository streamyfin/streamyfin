import { render, screen } from "@testing-library/react-native";
import { Platform, Text as RNText, StyleSheet } from "react-native";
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

  // It comes back through itself behind the engine, so a className the engine
  // left on it would never end.
  it.each([
    ["undefined", undefined, undefined, "white"],
    ["empty", "", undefined, "white"],
    ["unknown to the sheet", "no-such-class", undefined, "white"],
    ["important", "text-important", undefined, "#c81e1e"],
    [
      "under an inline style",
      "text-neutral-500",
      { color: "#00ff00" },
      "#00ff00",
    ],
    [
      "important over an inline style",
      "text-important",
      { color: "#00ff00" },
      "#c81e1e",
    ],
  ])(
    "shows its text with a className that is %s",
    async (_, className, style, color) => {
      registerCSS(
        ".text-neutral-500 { color: #737373; } .text-important { color: #c81e1e !important; }",
      );
      await render(
        <Text className={className} style={style}>
          Shown
        </Text>,
      );

      expect(colorOf("Shown")).toBe(color);
      expect(screen.getByText("Shown").props).not.toHaveProperty("className");
    },
  );
});

// Our Text is on every screen, hundreds of times in a grid, nearly always
// without a class: each layer around it is paid that many times.
describe("the layers of Text", () => {
  it("is React Native's Text, with nothing between, without a className", () => {
    expect(Text({ children: "Title" }).type).toBe(RNText);
  });

  // By the prop, not its value: a class that comes and goes would mount it again.
  it("goes through the engine as soon as it has the prop", () => {
    const withClass = Text({ className: "text-neutral-500" }).type;

    expect(withClass).not.toBe(RNText);
    expect(Text({ className: undefined }).type).toBe(withClass);
  });
});
