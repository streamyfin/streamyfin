import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text } from "react-native";
import { registerCSS } from "@/test-utils/registerCSS";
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

  // They come as a style, which wins over the button's own classes.
  test("takes the classes of its caller", async () => {
    registerCSS(".mt-4 { margin-top: 16px; } .p-1 { padding: 4px; }");
    await render(
      <Button testID='button' className='mt-4 p-1'>
        Play
      </Button>,
    );

    expect(
      StyleSheet.flatten(screen.getByTestId("button").props.style),
    ).toMatchObject({ marginTop: 16, padding: 4 });
  });

  // The label held both colors, and which one showed was up to the order the
  // styling engine reads them in.
  test.each([
    ["on a dark fill", "purple", "text-white"],
    ["on white", "white", "text-black"],
  ] as const)("greys the label %s once disabled", async (_, color, enabled) => {
    const colorOf = (label: string) =>
      screen
        .getByText(label)
        .props.className.match(/text-(?:white|black|gray-\d+)/g);
    await render(
      <>
        <Button color={color}>Ready</Button>
        <Button color={color} disabled>
          Not yet
        </Button>
      </>,
    );

    expect(colorOf("Ready")).toEqual([enabled]);
    expect(colorOf("Not yet")).toEqual(["text-gray-300"]);
  });
});

describe("Button on TV", () => {
  const propsOf = (label: string) => screen.getByText(label).parent!.props;
  const boxOf = (label: string) => StyleSheet.flatten(propsOf(label).style);

  beforeEach(() => {
    registerCSS(`
      .bg-neutral-800 { background-color: #262626; }
      .border { border-width: 1px; }
      .border-neutral-700 { border-color: #404040; }
    `);
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // A caller's className comes as a style. The TV button never used it, so
  // Quick Connect and the custom headers button lost their outline.
  test("takes the look its caller gives it", async () => {
    await render(
      <Button className='bg-neutral-800 border border-neutral-700'>
        Quick Connect
      </Button>,
    );

    expect(boxOf("Quick Connect")).toMatchObject({
      backgroundColor: "#262626",
      borderWidth: 1,
      borderColor: "#404040",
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
      borderWidth: 1,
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
      expect(propsOf("Connect").className.split(/\s+/)).toEqual(
        expect.arrayContaining(["opacity-50", "border-white"]),
      );
    },
  );

  test("answers a press otherwise", async () => {
    const onPress = jest.fn();
    await render(<Button onPress={onPress}>Connect</Button>);

    await fireEvent.press(screen.getByText("Connect"));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(propsOf("Connect").className).not.toMatch(/opacity/);
  });
});
