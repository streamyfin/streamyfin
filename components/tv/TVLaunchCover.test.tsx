import { act, render, screen } from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { TVLaunchCover } from "@/components/tv/TVLaunchCover";
import {
  TV_LAUNCH_BACKGROUND_COLOR,
  TV_LAUNCH_LOGO_SIZE_DP,
} from "@/constants/TVLaunch";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvLaunchReadyAtom } from "@/utils/atoms/launch";
import { store } from "@/utils/store";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

const Wrapper = ({ children }: { children: ReactNode }) => (
  <JotaiProvider store={store}>{children}</JotaiProvider>
);
const hidden = { includeHiddenElements: true };

beforeEach(() => {
  store.set(tvLaunchReadyAtom, false);
});

afterEach(() => {
  store.set(tvLaunchReadyAtom, false);
});

test("covers Android TV with the matching launch logo until startup settles", async () => {
  stubReactNative({ OS: "android", isTV: true });

  await render(<TVLaunchCover />, { wrapper: Wrapper });

  const cover = screen.getByTestId("tv-launch-cover", hidden);
  expect(cover.props.pointerEvents).toBe("none");
  expect(cover.props.style).toEqual(
    expect.objectContaining({
      backgroundColor: TV_LAUNCH_BACKGROUND_COLOR,
    }),
  );

  const logo = screen.getByTestId("tv-launch-logo", hidden);
  expect(logo.props.defaultSource).toEqual(logo.props.source);
  expect(logo.props.style).toEqual(
    expect.objectContaining({
      width: TV_LAUNCH_LOGO_SIZE_DP,
      height: TV_LAUNCH_LOGO_SIZE_DP,
    }),
  );

  await act(() => {
    store.set(tvLaunchReadyAtom, true);
  });

  expect(screen.queryByTestId("tv-launch-cover", hidden)).toBeNull();
});

test.each([
  ["Apple TV", { OS: "ios" as const, isTV: true }],
  ["Android phone", { OS: "android" as const, isTV: false }],
  ["iPhone", { OS: "ios" as const, isTV: false }],
])("renders nothing on %s", async (_label, platform) => {
  stubReactNative(platform);

  await render(<TVLaunchCover />, { wrapper: Wrapper });

  expect(screen.queryByTestId("tv-launch-cover", hidden)).toBeNull();
});
