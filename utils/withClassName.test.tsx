import { render, screen } from "@testing-library/react-native";
import { type ComponentProps, useState } from "react";
import { StyleSheet, View } from "react-native";
import SeerrStatusIcon from "@/components/seerr/SeerrStatusIcon";
import { registerCSS } from "@/test-utils/registerCSS";
import { MediaStatus } from "@/utils/seerr/types";
import { withClassName } from "@/utils/withClassName";

const mockEngineRead = jest.fn();
jest.mock("nativewind", () => {
  const real = jest.requireActual("nativewind");
  return {
    ...real,
    styled: (...args: unknown[]) => {
      const Styled = real.styled(...args);
      return (props: object) => {
        mockEngineRead();
        return Styled(props);
      };
    },
  };
});

describe("withClassName", () => {
  let received: ComponentProps<typeof View>;
  const Witness = withClassName((props: ComponentProps<typeof View>) => {
    received = props;
    return <View {...props} />;
  });

  beforeEach(() => {
    registerCSS(
      ".p-4 { padding: 16px; } .text-red { color: red; } .text-blue { color: blue; }",
    );
  });

  it("hands the caller's classes over as a style", async () => {
    await render(<Witness className='p-4' />);

    expect(StyleSheet.flatten(received.style)).toEqual({ padding: 16 });
  });

  // Most of our components spread their props after a className of their own: one
  // left in there, even undefined, would replace theirs.
  it.each(["p-4", undefined])(
    "keeps className %s out of the props",
    async (className) => {
      await render(<Witness className={className} testID='kept' />);

      expect(received).not.toHaveProperty("className");
      expect(received.testID).toBe("kept");
    },
  );

  // #2253: NativeWind 2 kept such a class empty for the whole session.
  it("applies a class that was shown before its rule came", async () => {
    await render(<Witness className='aspect-[10/15]' />);
    expect(StyleSheet.flatten(received.style)?.aspectRatio).toBeUndefined();

    registerCSS(".aspect-\\[10\\/15\\] { aspect-ratio: 10/15; }");
    await render(<Witness className='aspect-[10/15]' />);
    expect(StyleSheet.flatten(received.style)?.aspectRatio).toBe("10/15");
  });

  it("lets the caller's inline style win over its classes", async () => {
    await render(<Witness className='p-4' style={{ padding: 2 }} />);

    expect(StyleSheet.flatten(received.style)).toEqual({ padding: 2 });
  });

  it("passes a ref on", async () => {
    const ref = jest.fn();
    await render(<Witness ref={ref} />);

    expect(ref).toHaveBeenCalledTimes(1);
  });

  // Our Text is on every TV screen, nearly always without a class.
  it("keeps the engine for the elements that have a className", async () => {
    const { rerender } = await render(<Witness testID='plain' />);
    expect(received.testID).toBe("plain");
    expect(mockEngineRead).not.toHaveBeenCalled();

    await rerender(<Witness className='p-4' />);
    expect(mockEngineRead).toHaveBeenCalledTimes(1);
  });

  it("keeps the state of an element whose class comes and goes", async () => {
    let mounts = 0;
    const Counted = withClassName((props: ComponentProps<typeof View>) => {
      useState(() => {
        mounts += 1;
      });
      return <View {...props} />;
    });
    const { rerender } = await render(<Counted className={undefined} />);
    await rerender(<Counted className='p-4' />);
    await rerender(<Counted className={undefined} />);

    expect(mounts).toBe(1);
  });
});

// It writes its own className, then spreads its props after it.
describe("a component that spreads its props after its own className", () => {
  const badge = async (className: string | undefined) => {
    registerCSS(".bg-gray-700\\/40 { background-color: #37415166; }");
    await render(
      <SeerrStatusIcon
        testID='badge'
        mediaStatus={MediaStatus.AVAILABLE}
        showRequestIcon={false}
        className={className}
      />,
    );
    return screen.getByTestId("badge").props;
  };

  it.each([undefined, "bg-gray-700/40"])(
    "keeps its fill, size and rounding with className %s",
    async (className) => {
      expect((await badge(className)).className.split(/\s+/)).toEqual(
        expect.arrayContaining(["bg-purple-600", "rounded-full", "h-6", "w-6"]),
      );
    },
  );

  it("takes only the background its caller gives", async () => {
    expect(StyleSheet.flatten((await badge("bg-gray-700/40")).style)).toEqual({
      backgroundColor: "#37415166",
    });
  });
});
