import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type React from "react";
import { MediaType, type MovieDetails } from "@/utils/seerr/types";
import { ItemActions } from "./SeriesActions";

const mockPresent = jest.fn();
jest.mock("@/components/seerr/ReportIssueModal", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: React.forwardRef((_props: unknown, ref: React.Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({ present: mockPresent }));
      return <View testID='report-modal' />;
    }),
  };
});

const mockTarget = {
  mediaType: MediaType.MOVIE,
  tmdbId: 329865,
  title: "Arrival",
  mediaId: 44,
  seasons: [],
};
jest.mock("@/hooks/useSeerrIssueTarget", () => ({
  useSeerrIssueTarget: (item: BaseItemDto | undefined) => ({
    target: item ? mockTarget : undefined,
    isFetching: false,
  }),
}));

describe("ItemActions reporting", () => {
  test("opens the report sheet from a Jellyfin media page", async () => {
    await render(
      <ItemActions
        item={{
          Type: "Movie",
          Name: "Arrival",
          ProviderIds: { Tmdb: "329865" },
        }}
      />,
    );

    await fireEvent.press(
      screen.getByRole("button", { name: "seerr.report_issue_button" }),
    );
    expect(mockPresent).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("report-modal")).toBeTruthy();
  });

  test("does not duplicate the report button on Seerr's own page", async () => {
    await render(
      <ItemActions
        item={
          {
            id: 329865,
            title: "Arrival",
            mediaInfo: { id: 44 },
          } as unknown as MovieDetails
        }
      />,
    );

    expect(
      screen.queryByRole("button", { name: "seerr.report_issue_button" }),
    ).toBeNull();
  });
});
