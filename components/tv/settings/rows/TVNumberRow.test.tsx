import { fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { stubReactNative } from "@/test-utils/reactNative";
import { androidKey, remote } from "@/test-utils/tvRemote";

jest.mock(
  "@/hooks/useTVEventHandler",
  () => jest.requireActual("@/test-utils/tvRemote").tvEventHandlerModule,
);
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

stubReactNative({ OS: "ios", isTV: true });
const { TVNumberRow } =
  require("./TVNumberRow") as typeof import("./TVNumberRow");

const CONTROL = { kind: "stepper", min: 0, max: 100, step: 5 } as const;
const onChange = jest.fn();
const onOpen = jest.fn();

const Row = ({ start = 50, locked = false }) => {
  const [value, setValue] = useState(start);
  return (
    <TVNumberRow
      look={{
        rowTestID: "setting-row-size",
        testID: "setting-size",
        title: "Size",
        notice: locked ? { text: "Disabled by admin", locked } : undefined,
        dimmed: locked,
        canOpen: !locked,
      }}
      control={CONTROL}
      value={value}
      valueLabel={`${value}%`}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
      onOpen={onOpen}
    />
  );
};

const row = () => screen.getByTestId("setting-size");
const focusRow = () => fireEvent(row(), "focus");

afterEach(() => stubReactNative({ OS: "ios", isTV: true }));

describe("a number under the focus", () => {
  it("goes up a step on right and down a step on left", async () => {
    await render(<Row />);
    await focusRow();

    await remote("right");
    expect(screen.getByText("55%")).toBeOnTheScreen();
    await remote("left");
    await remote("left");
    expect(screen.getByText("45%")).toBeOnTheScreen();
  });

  // S10: a vertical swipe on the Apple TV remote is never quite vertical.
  it("does not move on a swipe, whatever its direction", async () => {
    await render(<Row />);
    await focusRow();

    await remote("swipeLeft", "swipeRight", "swipeUp", "swipeDown", "pan");
    await remote("up", "down", "longLeft", "longRight");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("counts two presses that come before a render", async () => {
    await render(<Row />);
    await focusRow();

    await remote("right", "right");
    expect(onChange.mock.calls).toEqual([[55], [60]]);
  });

  it("stops at its bounds", async () => {
    await render(<Row start={95} />);
    await focusRow();

    await remote("right", "right");
    await remote("right");
    expect(onChange.mock.calls).toEqual([[100]]);
  });

  it("opens its list on a press, and changes nothing", async () => {
    await render(<Row />);
    await focusRow();

    await fireEvent.press(row());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is one focus stop", async () => {
    const { container } = await render(<Row />);

    expect(
      container.queryAll(
        (node) =>
          typeof node.type === "string" &&
          (node.props.focusable === true || node.props.accessible === true),
      ),
    ).toHaveLength(1);
  });

  it("does not move while another row has the focus", async () => {
    await render(<Row />);

    await remote("right");
    await focusRow();
    await fireEvent(row(), "blur");
    await remote("right");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("on Android TV", () => {
  it("moves once per key, and again while it is held", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await render(<Row />);
    await focusRow();

    await androidKey("right");
    expect(onChange.mock.calls).toEqual([[55]]);
    await androidKey("right", { downs: 3 });
    expect(onChange).toHaveBeenLastCalledWith(70);
  });
});

describe("a locked number", () => {
  it("takes the focus, and neither moves nor opens", async () => {
    await render(<Row locked />);
    expect(row().props.focusable).not.toBe(false);
    await focusRow();

    await remote("left", "right");
    await fireEvent.press(row());
    expect(onChange).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByText("50%")).toBeOnTheScreen();
  });
});
