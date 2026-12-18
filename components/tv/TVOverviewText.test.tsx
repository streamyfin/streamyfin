import { fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import TVOverviewModal from "@/app/(auth)/tv-overview-modal";
import { OverviewText } from "@/components/OverviewText";
import { appRouter } from "@/test-utils/stubModules";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { store } from "@/utils/store";
import { TVOverviewText } from "./TVOverviewText";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => true,
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ title: 24, body: 18, callout: 16 }),
}));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({ focused: false }),
}));

// The renderer has no native View to receive the focus guide commands.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const overview = "An overview with a beginning, a middle, and an ending.";

afterEach(() => {
  store.set(tvOverviewModalAtom, null);
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test("phone overviews still expand inline", async () => {
  await render(<OverviewText text={overview} characterLimit={11} />);

  await fireEvent.press(screen.getByText("item_card.show_more"));

  expect(screen.getByText(overview)).toBeOnTheScreen();
  expect(appRouter.push).not.toHaveBeenCalled();
});

test("TV opens the full overview only when its preview is truncated", async () => {
  const preview = await render(<TVOverviewText text={overview} />);
  const measurement = screen
    .getAllByText(overview, { includeHiddenElements: true })
    .find(({ props }) => props.onTextLayout)!;

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 4 }, () => ({})) },
  });
  expect(screen.queryByRole("button")).toBeNull();

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 5 }, () => ({})) },
  });
  await fireEvent.press(
    screen.getByRole("button", { name: /item_card.show_more/ }),
  );

  expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-overview-modal");
  await preview.unmount();

  const dialog = await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );
  expect(screen.getByText(overview).props.numberOfLines).toBeUndefined();

  // Back closes the dialog: it has no Close button.
  expect(screen.queryByRole("button", { name: "common.close" })).toBeNull();
  await dialog.unmount();
  expect(store.get(tvOverviewModalAtom)).toBeNull();
});

test("the dialog's text scrolls in a focusable TV scroll view", async () => {
  store.set(tvOverviewModalAtom, overview);

  await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );

  const [scroller] = screen.root!.queryAll(
    (node) => node.props.isTVSelectable === true,
  );
  expect(scroller).toBeDefined();
  expect(screen.getByText(overview)).toBeOnTheScreen();
});

test("the truncated description stays focusable so a focus restore is never dropped", async () => {
  await render(<TVOverviewText text={overview} />);
  const measurement = screen
    .getAllByText(overview, { includeHiddenElements: true })
    .find(({ props }) => props.onTextLayout)!;

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 5 }, () => ({})) },
  });

  const opener = screen.getByRole("button", { name: /item_card.show_more/ });
  expect(opener.props.focusable).toBe(true);
  expect(opener.props.disabled).toBeFalsy();
});
