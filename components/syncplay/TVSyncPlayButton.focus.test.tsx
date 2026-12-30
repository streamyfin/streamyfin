import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVSyncPlayButton } from "./TVSyncPlayButton";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
let mockScreenFocus: (() => void) | undefined;
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void) => {
    mockScreenFocus = callback;
  },
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: jest.fn() }),
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: jest.fn() }),
}));
jest.mock("@/components/syncplay/SyncPlayPanel", () => ({
  SyncPlayPanel: () => null,
}));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ group: null, available: true }),
}));

afterEach(() => jest.useRealTimers());

test("takes the focus back once the SyncPlay sheet has closed on Android TV", async () => {
  stubReactNative({ OS: "android", isTV: true });
  jest.useFakeTimers();
  await render(<TVSyncPlayButton items={[]} />);
  const button = screen.getByRole("button");
  expect(button.props.hasTVPreferredFocus).toBe(false);

  await fireEvent.press(button);
  await act(async () => {
    mockScreenFocus?.();
    jest.runAllTimers();
  });

  expect(screen.getByRole("button").props.hasTVPreferredFocus).toBe(true);
});
