import { act, render } from "@testing-library/react-native";
import { Provider } from "jotai";
import TVOverviewModal from "@/app/(auth)/tv-overview-modal";
import { TVSheetTiming } from "@/constants/TVSheet";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { store } from "@/utils/store";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => true,
}));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ title: 24, body: 18, callout: 16 }),
}));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));

const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

afterEach(() => {
  jest.useRealTimers();
  store.set(tvOverviewModalAtom, null);
});

test("the dialog takes the focus, or its text cannot scroll on Android TV", async () => {
  jest.useFakeTimers();
  store.set(tvOverviewModalAtom, "A long overview.");
  await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );
  await act(async () => {
    jest.advanceTimersByTime(
      TVSheetTiming.contentDelayMs + TVSheetTiming.focusDelayMs,
    );
  });

  expect(requestTVFocus).toHaveBeenCalledTimes(1);
  expect(jest.mocked(requestTVFocus).mock.calls[0][0]).toBeTruthy();
});
