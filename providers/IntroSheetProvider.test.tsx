import { renderHook } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";

const mockSheet = { present: jest.fn(), dismiss: jest.fn() };
jest.mock("@/components/IntroSheet", () => ({
  IntroSheet: ({ ref }: { ref: React.Ref<typeof mockSheet> }) => {
    require("react").useImperativeHandle(ref, () => mockSheet);
    return null;
  },
}));

test("on mobile the intro actions present and dismiss the mounted sheet", async () => {
  stubReactNative({ isTV: false });
  const { IntroSheetProvider, useIntroSheet } =
    require("./IntroSheetProvider") as typeof import("./IntroSheetProvider");
  const { result } = await renderHook(useIntroSheet, {
    wrapper: IntroSheetProvider,
  });
  result.current.showIntro();
  expect(mockSheet.present).toHaveBeenCalledTimes(1);
  result.current.hideIntro();
  expect(mockSheet.dismiss).toHaveBeenCalledTimes(1);
});
