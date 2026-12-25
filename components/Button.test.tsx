import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text } from "react-native";
import { Colors } from "@/constants/Colors";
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
});

// NativeWind hands a caller's className over as a style. The TV button never
// used it, so Quick Connect and the custom headers button lost their outline.
describe("Button on TV", () => {
  const boxOf = (label: string) =>
    StyleSheet.flatten(screen.getByText(label).parent!.props.style);

  beforeEach(() => {
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("takes the look its caller gives it", async () => {
    await render(
      <Button className='bg-surface-raised border border-outline'>
        Quick Connect
      </Button>,
    );

    expect(boxOf("Quick Connect")).toMatchObject({
      backgroundColor: Colors.surfaceRaised,
      borderTopWidth: 1,
      borderTopColor: Colors.outline,
    });
  });

  test("shows the focus in the outline its caller gives it", async () => {
    await render(
      <Button className='bg-surface-raised border border-outline'>
        Quick Connect
      </Button>,
    );

    await fireEvent(screen.getByText("Quick Connect"), "focus");

    expect(boxOf("Quick Connect")).toMatchObject({
      borderTopWidth: 1,
      borderTopColor: Colors.white,
      borderBottomColor: Colors.white,
    });
  });
});
