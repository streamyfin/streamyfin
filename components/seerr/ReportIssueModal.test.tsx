import type { BottomSheetModalMethods } from "@gorhom/bottom-sheet/lib/typescript/types";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type React from "react";
import { createRef } from "react";
import ReportIssueModal from "@/components/seerr/ReportIssueModal";
import { stubReactNative } from "@/test-utils/reactNative";
import { IssueType } from "@/utils/seerr/types";

// Captures the sheet lifecycle callbacks the real @gorhom/bottom-sheet drives,
// so a spec can simulate an open/close/reopen cycle on the mounted component
// the way SeriesActions.tsx does (the sheet stays mounted between opens).
let mockOnChange: ((index: number) => void) | undefined;
let mockOnDismiss: (() => void) | undefined;
/** What the form last gave the sheet, and the list its fields scroll in. */
let mockSheetProps: { accessible?: boolean } = {};
let mockScrollProps: { keyboardShouldPersistTaps?: unknown } = {};
const mockClose = jest.fn();
jest.mock("@gorhom/bottom-sheet", () => {
  const React = jest.requireActual("react");
  const { ScrollView, View } = jest.requireActual("react-native");
  return {
    BottomSheetModal: React.forwardRef(
      (
        props: {
          children: React.ReactNode;
          accessible?: boolean;
          onChange: (index: number) => void;
          onDismiss: () => void;
        },
        ref: React.Ref<unknown>,
      ) => {
        mockSheetProps = props;
        mockOnChange = props.onChange;
        mockOnDismiss = props.onDismiss;
        React.useImperativeHandle(ref, () => ({
          close: () => {
            mockClose();
            mockOnDismiss?.();
          },
        }));
        return props.children;
      },
    ),
    BottomSheetBackdrop: () => null,
    BottomSheetTextInput: jest.requireActual("react-native").TextInput,
    BottomSheetView: View,
    BottomSheetScrollView: (props: object) => {
      mockScrollProps = props;
      return <ScrollView {...props} />;
    },
  };
});

/** The options each dropdown of the form was last given, by its title. */
const mockDropdowns: Record<string, { onPress: () => void }[]> = {};
/** What screen readers call each dropdown, and what it is set to. */
const mockDropdownNames: Record<string, string | undefined> = {};
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: (props: {
    title: string;
    trigger: React.ReactNode;
    groups: { options: { onPress: () => void }[] }[];
    accessibilityLabel?: string;
    accessibilityValue?: string;
  }) => {
    if (props.accessibilityLabel) {
      mockDropdownNames[props.accessibilityLabel] = props.accessibilityValue;
    }
    mockDropdowns[props.title] = props.groups[0].options;
    return props.trigger;
  },
}));

const mockSubmitIssue = jest.fn();
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: { submitIssue: mockSubmitIssue } }),
}));

const draft = () =>
  screen.getByPlaceholderText("seerr.issue_details").props.defaultValue;

const openSheet = () => act(() => mockOnChange?.(0));

beforeEach(() => {
  mockOnChange = undefined;
  mockOnDismiss = undefined;
  mockSubmitIssue.mockReset();
  mockClose.mockClear();
});

const fillAndSubmit = async (message = "It won't play past 10 minutes") => {
  await fireEvent.press(screen.getByText("Video"));
  await fireEvent.changeText(
    screen.getByPlaceholderText("seerr.issue_details"),
    message,
  );
  await fireEvent.press(screen.getByText("seerr.submit_button"));
};

describe("ReportIssueModal", () => {
  test("shows a retryable error and keeps the draft when submission fails", async () => {
    let rejectSubmit: (error: Error) => void = () => {};
    mockSubmitIssue.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectSubmit = reject;
      }),
    );
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );
    await openSheet();

    await fillAndSubmit("It won't play past 10 minutes");
    await act(async () => {
      rejectSubmit(new Error("network down"));
    });

    expect(screen.getByText("seerr.submit_error")).toBeTruthy();
    expect(draft()).toBe("It won't play past 10 minutes");

    // Editing the message clears the stale error instead of leaving it shown
    // next to a draft the user has already changed.
    await fireEvent.changeText(
      screen.getByPlaceholderText("seerr.issue_details"),
      "It won't play past 10 minutes, updated",
    );
    expect(screen.queryByText("seerr.submit_error")).toBeNull();
  });

  test("retries after a failure without the earlier error reappearing", async () => {
    mockSubmitIssue.mockRejectedValueOnce(new Error("network down"));
    mockSubmitIssue.mockResolvedValueOnce(undefined);
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );
    await openSheet();

    await fillAndSubmit();
    await act(async () => {});
    expect(screen.getByText("seerr.submit_error")).toBeTruthy();

    await fireEvent.press(screen.getByText("seerr.submit_button"));
    await act(async () => {});

    expect(mockSubmitIssue).toHaveBeenCalledTimes(2);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  test("does not let a submission from before a dismiss clear a reopened draft", async () => {
    let resolveSubmit: (() => void) | undefined;
    mockSubmitIssue.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );
    await openSheet();
    await fillAndSubmit("first draft, still in flight");

    // The user dismisses the sheet while that request is still pending, then
    // reopens it and starts a second, unrelated draft.
    await act(() => mockOnDismiss?.());
    await openSheet();
    await fireEvent.changeText(
      screen.getByPlaceholderText("seerr.issue_details"),
      "second draft, typed after reopening",
    );

    // Only now does the first (dismissed) request settle.
    await act(async () => resolveSubmit?.());

    expect(mockClose).not.toHaveBeenCalled();
    expect(draft()).toBe("second draft, typed after reopening");
  });

  test("sends the fixed season and episode context in the submitted payload", async () => {
    mockSubmitIssue.mockResolvedValue(undefined);
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={55}
        mediaType='tv'
        title='South Park'
        seasonNumber={2}
        episodeNumber={5}
      />,
    );
    await openSheet();

    await fireEvent.changeText(
      screen.getByPlaceholderText("seerr.issue_details"),
      "Episode 5 has no subtitles",
    );
    await fireEvent.press(screen.getByText("Video"));
    await fireEvent.press(screen.getByText("seerr.submit_button"));
    await act(async () => {});

    expect(mockSubmitIssue).toHaveBeenCalledWith(
      55,
      IssueType.VIDEO,
      "Episode 5 has no subtitles",
      2,
      5,
    );
  });

  // A tap on Submit with the keyboard up only closed the keyboard.
  test("takes a tap while the keyboard is up", async () => {
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );

    expect(mockScrollProps.keyboardShouldPersistTaps).toBe("handled");
  });

  // The sheet's portal renders the field one pass late: a controlled one
  // writes the text from before each key back, and the cursor jumps.
  test("does not control the message field", async () => {
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );

    expect(
      screen.getByPlaceholderText("seerr.issue_details").props.value,
    ).toBeUndefined();
  });

  test("leaves its fields to VoiceOver on an iPhone", async () => {
    stubReactNative({ OS: "ios", isTV: false });
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );

    expect(mockSheetProps.accessible).toBe(false);
  });

  // Seerr keeps the message as text without a limit, and asks for a detailed
  // explanation.
  test("takes a message of any length", async () => {
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={44}
        mediaType='movie'
        title='Arrival'
      />,
    );

    expect(
      screen.getByPlaceholderText("seerr.issue_details").props.maxLength,
    ).toBeUndefined();
  });

  test("lets the page's episode be widened to its whole season", async () => {
    mockSubmitIssue.mockResolvedValue(undefined);
    await render(
      <ReportIssueModal
        ref={createRef<BottomSheetModalMethods>()}
        mediaId={55}
        mediaType='tv'
        title='South Park'
        seasons={[
          { seasonNumber: 1, episodeCount: 13 },
          { seasonNumber: 2, episodeCount: 18 },
        ]}
        seasonNumber={2}
        episodeNumber={5}
      />,
    );
    await openSheet();
    // An iPhone's menu says neither by itself.
    expect(mockDropdownNames).toEqual({
      "seerr.affected_season": "seerr.season_number",
      "seerr.affected_episode": "item_card.episode_number",
    });

    await act(() => mockDropdowns["seerr.affected_episode"][0].onPress());
    await fillAndSubmit("No subtitles in the whole season");
    await act(async () => {});

    expect(mockSubmitIssue).toHaveBeenCalledWith(
      55,
      IssueType.VIDEO,
      "No subtitles in the whole season",
      2,
      0,
    );
  });
});
