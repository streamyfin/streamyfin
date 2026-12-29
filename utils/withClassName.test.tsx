import { render, screen } from "@testing-library/react-native";
import type { ComponentProps } from "react";
import { StyleSheet, View } from "react-native";
import SeerrStatusIcon from "@/components/seerr/SeerrStatusIcon";
import { registerCSS } from "@/test-utils/registerCSS";
import { MediaStatus } from "@/utils/seerr/types";
import { withClassName } from "@/utils/withClassName";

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

  it("lets the caller's inline style win over its classes", async () => {
    await render(<Witness className='p-4' style={{ padding: 2 }} />);

    expect(StyleSheet.flatten(received.style)).toEqual({ padding: 2 });
  });

  it("passes a ref on", async () => {
    const ref = jest.fn();
    await render(<Witness ref={ref} />);

    expect(ref).toHaveBeenCalledTimes(1);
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
