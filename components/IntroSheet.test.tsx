import {
  fireEvent,
  isHiddenFromAccessibility,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { IntroSheet } from "./IntroSheet";

const mockUpdateSettings = jest.fn();
let mockLocked = false;
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: { sentryEnabled: true },
    updateSettings: mockUpdateSettings,
    pluginSettings: { sentryEnabled: { locked: mockLocked } },
  }),
}));
jest.mock("@gorhom/bottom-sheet", () =>
  jest.requireActual("@/test-utils/bottomSheetModule"),
);
jest.mock("@/components/common/BottomSheetModal", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: jest.fn() }),
}));

beforeEach(() => {
  mockUpdateSettings.mockClear();
  mockLocked = false;
});

const row = () =>
  screen.getByRole("switch", { name: "home.settings.plugins.crash_reports" });

// The row had no role: a screen reader read the switch apart from what it was for.
test("the crash report row is one switch, with its name and state", async () => {
  await render(<IntroSheet />);

  expect(row()).toBeChecked();
  const drawn = within(row()).getByTestId("crash-reports-switch", {
    includeHiddenElements: true,
  });
  expect(isHiddenFromAccessibility(drawn)).toBe(true);

  await fireEvent.press(row());
  expect(mockUpdateSettings).toHaveBeenCalledWith({ sentryEnabled: false });
});

test("a locked crash report row does nothing, and says so", async () => {
  mockLocked = true;
  await render(<IntroSheet />);

  await fireEvent.press(row());

  expect(mockUpdateSettings).not.toHaveBeenCalled();
  expect(row()).toBeDisabled();
});
