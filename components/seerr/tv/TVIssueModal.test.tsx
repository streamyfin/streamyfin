// Spec for app/(auth)/tv-issue-modal.tsx. It lives here rather than next to
// the page because Expo Router turns every file under app/ into a route.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import {
  type TVIssueModalState,
  tvIssueModalAtom,
} from "@/utils/atoms/tvIssueModal";
import { IssueType } from "@/utils/seerr/types";
import { store } from "@/utils/store";

// react-test-renderer has no native view behind TVFocusGuideView.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});
stubReactNative({ OS: "android", isTV: true });

const SERVER = "https://seerr.example";
const mockSeerrApi = {
  axios: { defaults: { baseURL: SERVER } },
  submitIssue: jest.fn(),
};
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: mockSeerrApi }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useTVBackPress", () => ({ useTVBackPress: () => {} }));
jest.mock("expo-blur", () =>
  jest.requireActual("@/test-utils/stubModules").blurModule(),
);
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
jest.mock("@/utils/log", () => ({ writeErrorLog: jest.fn() }));
jest.mock("@/components/tv", () => {
  const { Pressable, Text } = jest.requireActual("react-native");
  return {
    TVButton: (props: object) => <Pressable role='button' {...props} />,
    TVOptionCard: (props: {
      label: string;
      selected: boolean;
      onPress: () => void;
    }) => (
      <Pressable
        role='button'
        aria-selected={props.selected}
        onPress={props.onPress}
      >
        <Text>{props.label}</Text>
      </Pressable>
    ),
  };
});
jest.mock("@/components/tv/settings/TVSettingsTextInput", () => ({
  TVSettingsTextInput: jest.requireActual("react-native").TextInput,
}));

const TVIssueModal = require("@/app/(auth)/tv-issue-modal").default;

const SERIES: NonNullable<TVIssueModalState> = {
  title: "South Park",
  mediaId: 55,
  seerrServerUrl: SERVER,
  seasons: [
    { seasonNumber: 1, episodeCount: 13 },
    { seasonNumber: 2, episodeCount: 18 },
  ],
};

const openSheet = async (state: NonNullable<TVIssueModalState>) => {
  store.set(tvIssueModalAtom, state);
  await render(
    <Provider store={store}>
      <TVIssueModal />
    </Provider>,
  );
};

const fillAndSubmit = async () => {
  await fireEvent.press(screen.getByText("Audio"));
  await fireEvent.changeText(
    screen.getByPlaceholderText("seerr.issue_details"),
    "No sound",
  );
  await fireEvent.press(screen.getByText("seerr.submit_button"));
  await act(async () => {});
};

beforeEach(() => {
  mockSeerrApi.axios.defaults.baseURL = SERVER;
  mockSeerrApi.submitIssue.mockReset().mockResolvedValue(undefined);
  jest.mocked(appRouter.back).mockClear();
});

describe("the TV's report sheet", () => {
  test("asks a film for no season, and closes once sent", async () => {
    await openSheet({ title: "Arrival", mediaId: 44, seerrServerUrl: SERVER });
    expect(screen.queryByText("seerr.affected_season")).toBeNull();

    await fillAndSubmit();

    expect(mockSeerrApi.submitIssue).toHaveBeenCalledWith(
      44,
      IssueType.AUDIO,
      "No sound",
      undefined,
      undefined,
    );
    expect(appRouter.back).toHaveBeenCalledTimes(1);
  });

  // The season went with the report without a word on screen.
  test("shows the season and episode it reports on, and sends them", async () => {
    await openSheet({ ...SERIES, seasonNumber: 2, episodeNumber: 3 });
    expect(screen.getByText("seerr.affected_season")).toBeTruthy();
    expect(screen.getByText("seerr.affected_episode")).toBeTruthy();

    await fillAndSubmit();

    expect(mockSeerrApi.submitIssue).toHaveBeenCalledWith(
      55,
      IssueType.AUDIO,
      "No sound",
      2,
      3,
    );
  });

  test("lets the report be widened to the whole series", async () => {
    await openSheet({ ...SERIES, seasonNumber: 2, episodeNumber: 3 });

    await fireEvent.press(screen.getByText("seerr.all_seasons"));
    expect(screen.queryByText("seerr.affected_episode")).toBeNull();
    await fillAndSubmit();

    expect(mockSeerrApi.submitIssue).toHaveBeenCalledWith(
      55,
      IssueType.AUDIO,
      "No sound",
      0,
      0,
    );
  });

  test("tells a special, which Seerr's form cannot name", async () => {
    await openSheet({ ...SERIES, seasonNumber: 0, episodeNumber: 5 });

    expect(screen.getByText("seerr.specials")).toBeTruthy();
    expect(screen.queryByText("seerr.all_seasons")).toBeNull();
  });

  // The media id only means something on the server that gave it.
  test("files nothing on another server than the title's", async () => {
    await openSheet(SERIES);
    mockSeerrApi.axios.defaults.baseURL = "https://other-seerr.example";

    await fillAndSubmit();

    expect(mockSeerrApi.submitIssue).not.toHaveBeenCalled();
    expect(screen.getByText("seerr.submit_error")).toBeTruthy();
    expect(appRouter.back).not.toHaveBeenCalled();
  });

  test("keeps the draft when Seerr refuses, and sends it again", async () => {
    mockSeerrApi.submitIssue.mockRejectedValueOnce(new Error("503"));
    await openSheet(SERIES);

    await fillAndSubmit();
    expect(screen.getByText("seerr.submit_error")).toBeTruthy();
    expect(screen.getByPlaceholderText("seerr.issue_details").props.value).toBe(
      "No sound",
    );

    await fireEvent.press(screen.getByText("seerr.submit_button"));
    await act(async () => {});
    expect(mockSeerrApi.submitIssue).toHaveBeenCalledTimes(2);
    expect(appRouter.back).toHaveBeenCalledTimes(1);
  });
});
