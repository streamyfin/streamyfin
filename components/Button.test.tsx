import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text } from "react-native";
import { Button } from "./Button";

// The row a button lays its icon and label out in: the label's parent.
const rowOf = (label: string) => screen.getByText(label).parent!;

// A button's icon and label sit in the middle of it together: a placeholder
// on the side without an icon, narrower than the icon, left Request more 20
// pixels from its left edge and 61 from its right on Android.
describe("Button", () => {
  test("centers an icon and its label as one block", async () => {
    await render(
      <Button iconLeft={<Text testID='icon'>i</Text>}>Request more</Button>,
    );
    const row = rowOf("Request more");
    expect(row.props.style).toMatchObject({ justifyContent: "center" });
    // The icon and the label, nothing weighing on one side.
    expect(row.children).toHaveLength(2);
  });

  test("keeps a label clear of both edges when spread out", async () => {
    await render(<Button justify='between'>Settings</Button>);
    const row = rowOf("Settings");
    expect(row.props.style).toMatchObject({
      justifyContent: "space-between",
    });
    expect(row.children).toHaveLength(3);
  });

  // The label held both colors, and which one showed was up to the order the
  // styling engine reads them in.
  test.each([
    ["on a dark fill", "purple", "#fff"],
    ["on white", "white", "#000"],
  ] as const)("greys the label %s once disabled", async (_, color, enabled) => {
    const colorOf = (label: string) =>
      StyleSheet.flatten(screen.getByText(label).props.style).color;
    await render(
      <>
        <Button color={color}>Ready</Button>
        <Button color={color} disabled>
          Not yet
        </Button>
      </>,
    );

    expect(colorOf("Ready")).toBe(enabled);
    expect(colorOf("Not yet")).toBe("#d1d5db");
  });
});

describe("Button on TV", () => {
  const boxOf = (label: string) =>
    StyleSheet.flatten(screen.getByText(label).parent!.props.style);

  beforeEach(() => {
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // NativeWind hands a caller's className over as a style. The TV button never
  // used it, so Quick Connect and the custom headers button lost their outline.
  test("takes the look its caller gives it", async () => {
    await render(
      <Button className='bg-neutral-800 border border-neutral-700'>
        Quick Connect
      </Button>,
    );

    expect(boxOf("Quick Connect")).toMatchObject({
      backgroundColor: "#262626",
      borderTopWidth: 1,
      borderTopColor: "#404040",
    });
  });

  test("shows the focus in the outline its caller gives it", async () => {
    await render(
      <Button className='bg-neutral-800 border border-neutral-700'>
        Quick Connect
      </Button>,
    );

    await fireEvent(screen.getByText("Quick Connect"), "focus");

    expect(boxOf("Quick Connect")).toMatchObject({
      borderTopWidth: 1,
      borderTopColor: "#FFFFFF",
      borderBottomColor: "#FFFFFF",
    });
  });

  // Focusable all the same: disabling a TV button drops the focus on it.
  test.each([
    ["disabled", { disabled: true }],
    ["loading", { loading: true }],
  ])(
    "dims and ignores a press while %s, but keeps the focus",
    async (_, state) => {
      const onPress = jest.fn();
      await render(
        <Button onPress={onPress} {...state}>
          Connect
        </Button>,
      );
      const label = screen.getByText("Connect");

      await fireEvent(label, "focus");
      await fireEvent.press(label);

      expect(onPress).not.toHaveBeenCalled();
      expect(boxOf("Connect")).toMatchObject({
        opacity: 0.5,
        borderTopColor: expect.stringMatching(/^#(fff){1,2}$/i),
      });
    },
  );

  test("answers a press otherwise", async () => {
    const onPress = jest.fn();
    await render(<Button onPress={onPress}>Connect</Button>);

    await fireEvent.press(screen.getByText("Connect"));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(boxOf("Connect").opacity).toBeUndefined();
  });
});
