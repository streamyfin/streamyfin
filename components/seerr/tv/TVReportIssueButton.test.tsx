import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { tvIssueModalAtom } from "@/utils/atoms/tvIssueModal";
import { store } from "@/utils/store";
import { TVReportIssueButton } from "./TVReportIssueButton";

let mockScreenFocus: (() => undefined | (() => void)) | undefined;
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: () => undefined | (() => void)) => {
    mockScreenFocus = callback;
  },
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({
    seerrApi: { axios: { defaults: { baseURL: "https://seerr.example" } } },
  }),
}));
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
/** Whether the button last asked for the focus. */
let mockAsksFocus: boolean | undefined;
jest.mock("@/components/tv", () => ({
  TVButton: (props: { hasTVPreferredFocus?: boolean }) => {
    mockAsksFocus = props.hasTVPreferredFocus;
    const { Pressable } = jest.requireActual("react-native");
    return <Pressable {...props} />;
  },
}));

const REPORT = { title: "South Park", mediaId: 55, seasonNumber: 2 };

beforeEach(() => {
  jest.useFakeTimers();
  stubReactNative({ OS: "android", isTV: true });
});
afterEach(() => jest.useRealTimers());

// Android TV leaves nothing focused when a modal route closes: the remote then
// drives nothing until the page is left.
test("opens the sheet, and takes the focus back once it closes", async () => {
  await render(<TVReportIssueButton report={REPORT} />);
  expect(mockAsksFocus).toBe(false);

  await fireEvent.press(screen.getByText("seerr.report_issue_button"));
  expect(store.get(tvIssueModalAtom)).toMatchObject(REPORT);
  expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-issue-modal");

  await act(async () => {
    mockScreenFocus?.();
    jest.runAllTimers();
  });
  expect(mockAsksFocus).toBe(true);
});
