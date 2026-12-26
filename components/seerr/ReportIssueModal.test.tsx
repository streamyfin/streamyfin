import type { BottomSheetModalMethods } from "@gorhom/bottom-sheet/lib/typescript/types";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type React from "react";
import { createRef } from "react";
import ReportIssueModal from "@/components/seerr/ReportIssueModal";
import { IssueType } from "@/utils/seerr/types";

// Captures the sheet lifecycle callbacks the real @gorhom/bottom-sheet drives,
// so a spec can simulate an open/close/reopen cycle on the mounted component
// the way SeriesActions.tsx does (the sheet stays mounted between opens).
let mockOnChange: ((index: number) => void) | undefined;
let mockOnDismiss: (() => void) | undefined;
const mockClose = jest.fn();
jest.mock("@gorhom/bottom-sheet", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    BottomSheetModal: React.forwardRef(
      (
        props: {
          children: React.ReactNode;
          onChange: (index: number) => void;
          onDismiss: () => void;
        },
        ref: React.Ref<unknown>,
      ) => {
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
    BottomSheetScrollView: jest.requireActual("react-native").ScrollView,
  };
});

/** The options each dropdown of the form was last given, by its title. */
const mockDropdowns: Record<string, { onPress: () => void }[]> = {};
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: (props: {
    title: string;
    trigger: React.ReactNode;
    groups: { options: { onPress: () => void }[] }[];
  }) => {
    mockDropdowns[props.title] = props.groups[0].options;
    return props.trigger;
  },
}));

const mockSubmitIssue = jest.fn();
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: { submitIssue: mockSubmitIssue } }),
}));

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
    expect(screen.getByPlaceholderText("seerr.issue_details").props.value).toBe(
      "It won't play past 10 minutes",
    );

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
    expect(screen.getByPlaceholderText("seerr.issue_details").props.value).toBe(
      "second draft, typed after reopening",
    );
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
