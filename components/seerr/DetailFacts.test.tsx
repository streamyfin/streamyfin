import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import DetailFacts from "@/components/seerr/DetailFacts";
import { formatSeerrDate, seerrLocaleTag } from "@/utils/seerr/dates";
import type { MovieDetails } from "@/utils/seerr/types";

// The region comes from the Seerr user and settings, which can land after the
// details do.
let mockRegion: string | undefined;
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrRegion: mockRegion, seerrLocale: "en" }),
}));

const US_RELEASE = "2024-03-01T12:00:00.000Z";
const FR_RELEASE = "2024-06-15T12:00:00.000Z";

const release = (iso_3166_1: string, release_date: string) => ({
  iso_3166_1,
  release_dates: [{ certification: "", release_date, type: 3 }],
});

// One object for every render: only the region moves.
const details = {
  keywords: [],
  spokenLanguages: [],
  releases: { results: [release("US", US_RELEASE), release("FR", FR_RELEASE)] },
  watchProviders: [
    { iso_3166_1: "US", flatrate: [{ name: "US Stream" }] },
    { iso_3166_1: "FR", flatrate: [{ name: "FR Stream" }] },
  ],
} as unknown as MovieDetails;

const shownDate = (date: string, region: string) =>
  formatSeerrDate(date, seerrLocaleTag("en", region))!;

test.each([
  ["arrives", undefined],
  ["changes", "US"],
])(
  "shows the releases and providers of a region that %s while the page is open",
  async (_name, before) => {
    mockRegion = before;
    const { rerender } = await render(<DetailFacts details={details} />);
    expect(screen.queryByText("FR Stream")).toBeNull();

    mockRegion = "FR";
    await rerender(<DetailFacts details={details} />);

    expect(screen.getByText("FR Stream")).toBeOnTheScreen();
    expect(screen.queryByText("US Stream")).toBeNull();
    expect(screen.getByText(shownDate(FR_RELEASE, "FR"))).toBeOnTheScreen();
    expect(screen.queryByText(shownDate(US_RELEASE, "FR"))).toBeNull();
  },
);

describe("the lines between the rows", () => {
  const border = (label: string) => {
    const { className, style } = screen.getByText(label).parent!.props;
    return {
      drawn: className.split(" ").includes("border-t-2"),
      ...StyleSheet.flatten(style),
    };
  };

  test("start under the first row", async () => {
    mockRegion = "FR";
    await render(<DetailFacts details={{ ...details, status: "Released" }} />);

    expect(border("seerr.status")).toEqual({ drawn: true, borderTopWidth: 0 });
    expect(border("seerr.release_dates")).toEqual({ drawn: true });
    expect(border("seerr.currently_streaming_on")).toEqual({ drawn: true });
  });
});
