import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import i18next from "i18next";
import type { ComponentProps } from "react";
import { initReactI18next } from "react-i18next";
import { StyleSheet } from "react-native";
import type {
  DownloadDecisions,
  ItemDecision,
} from "@/hooks/useDownloadDecisions";
import { registerCSS } from "@/test-utils/registerCSS";
import en from "@/translations/en.json";
import { DownloadDecisionSummary as Summary } from "./DownloadDecisionSummary";

// The list scrolls through gesture handler's ScrollView, which the sheet's own
// pan defers to; here a plain one stands in for it.
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
  ScrollView: jest.requireActual("react-native").ScrollView,
}));

// The shared `t` drops its options; the real one puts the counts and the reasons
// in the sentence the user reads.
jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);

beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

/** At Max, which most of this is about. */
const DownloadDecisionSummary = (
  props: Omit<ComponentProps<typeof Summary>, "isCapped">,
) => <Summary isCapped={false} {...props} />;

const episode = (season: number, number: number): BaseItemDto => ({
  Id: `s${season}e${number}`,
  Type: "Episode",
  Name: `Episode ${number}`,
  ParentIndexNumber: season,
  IndexNumber: number,
});

/** The counts the hook would report for these items. */
const decisionsOf = (items: ItemDecision[]): DownloadDecisions => ({
  items,
  total: items.length,
  checked: items.filter((i) => i.status !== "checking").length,
  direct: items.filter((i) => i.decision?.kind === "direct").length,
  transcode: items.filter((i) => i.decision?.kind === "transcode").length,
  failed: items.filter((i) => i.status === "failed").length,
});

const direct = (item: BaseItemDto): ItemDecision => ({
  item,
  status: "done",
  decision: { kind: "direct" },
});

const transcode = (item: BaseItemDto, reasons: string[]): ItemDecision => ({
  item,
  status: "done",
  decision: { kind: "transcode", reasons },
});

describe("DownloadDecisionSummary", () => {
  it("renders nothing when there is nothing to download", async () => {
    await render(<DownloadDecisionSummary decisions={decisionsOf([])} />);

    expect(screen.toJSON()).toBeNull();
  });

  it("has nothing to say of files that come down as they are", async () => {
    for (const items of [
      [direct(episode(1, 1))],
      [direct(episode(1, 1)), direct(episode(1, 2))],
    ]) {
      await render(<DownloadDecisionSummary decisions={decisionsOf(items)} />);
      expect(screen.toJSON()).toBeNull();
    }
  });

  // A lower quality is a transcode: saying so tells nothing.
  it("leaves out a transcode that the quality picked explains", async () => {
    const forQuality = transcode(episode(1, 1), [
      "ContainerBitrateExceedsLimit",
    ]);
    const { rerender } = await render(
      <Summary isCapped decisions={decisionsOf([forQuality])} />,
    );
    expect(screen.toJSON()).toBeNull();

    await rerender(
      <Summary
        isCapped
        decisions={decisionsOf([
          forQuality,
          transcode(episode(1, 2), [
            "ContainerBitrateExceedsLimit",
            "SubtitleCodecNotSupported",
          ]),
        ])}
      />,
    );
    await fireEvent.press(screen.getByText("0 direct · 2 transcoded"));
    expect(screen.queryByText(/S01E01/)).toBeNull();
    expect(screen.getByText(/^S01E02 .*Subtitles burned in$/)).toBeTruthy();
  });

  it("does not take a transcode without a reason for the quality's", async () => {
    await render(
      <Summary
        isCapped
        decisions={decisionsOf([transcode(episode(1, 1), [])])}
      />,
    );
    expect(screen.getByText("Will be transcoded")).toBeTruthy();
  });

  it("gives a single transcode's reasons", async () => {
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([
          transcode(episode(1, 1), ["AudioCodecNotSupported"]),
        ])}
      />,
    );

    expect(
      screen.getByText("Will be transcoded: Audio codec not supported"),
    ).toBeTruthy();
  });

  // The server gives none for a remote stream or a DVD folder: the sentence
  // stopped at its colon.
  it("says a single item is transcoded when the server gives no reason", async () => {
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([transcode(episode(1, 1), [])])}
      />,
    );

    expect(screen.getByText("Will be transcoded")).toBeTruthy();
  });

  it("waits until every episode is checked", async () => {
    const items: ItemDecision[] = Array.from({ length: 22 }, (_, index) =>
      index < 14
        ? transcode(episode(1, index + 1), [])
        : { item: episode(1, index + 1), status: "checking" },
    );

    await render(<DownloadDecisionSummary decisions={decisionsOf(items)} />);

    expect(screen.toJSON()).toBeNull();
  });

  it("lists the episodes that transcode on press", async () => {
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([
          transcode(episode(1, 3), ["AudioCodecNotSupported"]),
          direct(episode(1, 4)),
          direct(episode(1, 5)),
        ])}
      />,
    );
    expect(screen.queryByText(/S01E03/)).toBeNull();

    await fireEvent.press(screen.getByText("2 direct · 1 transcoded"));

    expect(screen.getByText("S01E03 Audio codec not supported")).toBeTruthy();
    expect(screen.queryByText(/S01E04/)).toBeNull();
  });

  it("says a listed episode is transcoded when the server gives no reason", async () => {
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([
          transcode(episode(1, 3), []),
          direct(episode(1, 4)),
        ])}
      />,
    );

    await fireEvent.press(screen.getByText("1 direct · 1 transcoded"));

    expect(screen.getByText("S01E03 Will be transcoded")).toBeTruthy();
  });

  it("is announced as a button that says whether the list is open", async () => {
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([
          transcode(episode(1, 3), []),
          direct(episode(1, 4)),
        ])}
      />,
    );
    expect(screen.getByRole("button", { expanded: false })).toBeTruthy();

    await fireEvent.press(screen.getByRole("button"));

    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  });

  // Green reads as "all original files", which nothing here has shown.
  it("does not colour the count green when no check answered", async () => {
    registerCSS(".text-green-400, .text-success-light { color: #4ade80; }");
    const failed = (item: BaseItemDto): ItemDecision => ({
      item,
      status: "failed",
    });
    await render(
      <DownloadDecisionSummary
        decisions={decisionsOf([failed(episode(1, 1)), failed(episode(1, 2))])}
      />,
    );

    const count = screen.getByText("0 direct · 0 transcoded");
    expect(StyleSheet.flatten(count.props.style).color).not.toBe("#4ade80");
  });

  // A series lists every transcoded episode; on the phone 19 rows already
  // pushed the sheet to the top, and more would push Download off screen.
  it("scrolls a long list instead of growing the sheet", async () => {
    const items = Array.from({ length: 40 }, (_, index) =>
      transcode(episode(1, index + 1), ["SubtitleCodecNotSupported"]),
    );
    await render(<DownloadDecisionSummary decisions={decisionsOf(items)} />);

    await fireEvent.press(screen.getByText("0 direct · 40 transcoded"));

    // Under the height of those 19 rows, each a 16 point line and its 4 margin.
    const list = screen.getByTestId("download-decisions-list");
    expect(StyleSheet.flatten(list.props.style).maxHeight).toBeLessThan(
      19 * 20,
    );
  });
});
