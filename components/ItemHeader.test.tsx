import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { TITLE_BLOCK_HEIGHT } from "@/constants/TintedPage";
import { ItemHeader } from "./ItemHeader";

const mockPush = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
let mockReadable: boolean | undefined = true;
jest.mock("@/hooks/useLogoReadable", () => ({
  useLogoReadable: () => mockReadable,
}));
jest.mock("@/components/AwardsBadge", () => {
  const { View } = jest.requireActual("react-native");
  return {
    AwardsBadge: (props: object) => <View testID='awards' {...props} />,
  };
});
jest.mock("@/components/common/ServerImage", () => {
  const { View } = jest.requireActual("react-native");
  return { Image: (props: object) => <View testID='logo' {...props} /> };
});

const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Name: "A Movie",
  Type: "Movie",
  ProductionYear: 2024,
  OfficialRating: "PG-13",
  CommunityRating: 7.25,
};
const EPISODE: BaseItemDto = {
  Id: "episode-1",
  Name: "Chapter 6",
  Type: "Episode",
  SeriesId: "series-1",
  SeriesName: "A Show",
  ParentIndexNumber: 1,
  IndexNumber: 6,
};
const LOGO = "https://server/logo.png";

beforeEach(() => {
  jest.clearAllMocks();
  mockReadable = true;
});

describe("ItemHeader", () => {
  test("says the facts it has on one line", async () => {
    await render(<ItemHeader item={MOVIE} />);
    expect(screen.getByText(/2024 · PG-13 · .*7\.[23]/)).toBeTruthy();
  });

  // The badge may shrink, and under a high logo went to nothing.
  test("the awards are a line of their own, not a badge", async () => {
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    expect(screen.getByTestId("awards").props.plain).toBe(true);
  });

  test("names a series by its years", async () => {
    await render(
      <ItemHeader item={{ ...MOVIE, Type: "Series" }} years='2021–2026' />,
    );
    expect(screen.getByText(/^2021–2026 · /)).toBeTruthy();
  });

  test("an episode leads to its series, on its season", async () => {
    await render(<ItemHeader item={EPISODE} />);
    expect(screen.getByText("S1 E6")).toBeTruthy();
    await fireEvent.press(screen.getByText("A Show"));
    expect(mockPush).toHaveBeenCalledWith(
      "/(auth)/series/series-1?seasonIndex=1",
    );
  });

  test("a logo stands for the name, and still says it", async () => {
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    expect(screen.queryByText("A Movie")).toBeNull();
    expect(screen.getByLabelText("A Movie")).toBeTruthy();
  });

  test("a logo that does not load leaves the name", async () => {
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    await fireEvent(screen.getByTestId("logo"), "error");
    expect(screen.getByText("A Movie")).toBeTruthy();
  });

  // Play is the next thing under it, and stays where it is from page to page.
  test.each([
    ["a movie's name", MOVIE, null],
    ["an episode and its series", EPISODE, null],
    ["a logo", MOVIE, LOGO],
  ])("takes the same room for %s", async (_what, item, logoUrl) => {
    await render(<ItemHeader item={item} logoUrl={logoUrl} />);
    expect(
      StyleSheet.flatten(screen.getByTestId("item-header").props.style),
    ).toMatchObject({ height: TITLE_BLOCK_HEIGHT });
  });

  test("a low, wide logo leaves no gap under it", async () => {
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    await fireEvent(screen.getByTestId("logo"), "load", {
      source: { width: 540, height: 100 },
    });
    expect(screen.getByTestId("logo").props.style.height).toBe(50);
  });

  test("a logo too close to the page's color gives way to the name", async () => {
    mockReadable = false;
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    expect(screen.queryByTestId("logo")).toBeNull();
    expect(screen.getByText("A Movie")).toBeTruthy();
  });

  test("until that is known, neither shows", async () => {
    mockReadable = undefined;
    await render(<ItemHeader item={MOVIE} logoUrl={LOGO} />);
    const logo = screen.getByTestId("logo", { includeHiddenElements: true });
    expect(StyleSheet.flatten(logo.props.style).opacity).toBe(0);
    expect(screen.queryByText("A Movie")).toBeNull();
  });
});
