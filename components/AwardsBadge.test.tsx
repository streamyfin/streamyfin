import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import type { WikidataAwards } from "@/hooks/useWikidataAwards";
import { AwardsBadge } from "./AwardsBadge";

let mockAwards: WikidataAwards | null = null;
jest.mock("@/hooks/useWikidataAwards", () => ({
  useWikidataAwards: () => mockAwards,
}));
jest.mock("./Badge", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    Badge: ({ text }: { text: string }) => <Text testID='badge'>{text}</Text>,
  };
});

const MOVIE: BaseItemDto = { Id: "movie-1", Type: "Movie" };
const NOMINATED: WikidataAwards = {
  wins: 0,
  nominations: 7,
  oscarWins: 0,
  oscarNominations: 7,
};

describe("AwardsBadge", () => {
  test("is a badge, or a plain line that says the same", async () => {
    mockAwards = NOMINATED;
    await render(<AwardsBadge item={MOVIE} />);
    expect(screen.getByTestId("badge")).toBeTruthy();
    await screen.unmount();

    await render(<AwardsBadge item={MOVIE} plain />);
    expect(screen.queryByTestId("badge")).toBeNull();
    expect(screen.getByText("awards.nominated_for_oscars")).toBeTruthy();
  });

  test("a title without awards has neither", async () => {
    mockAwards = null;
    await render(<AwardsBadge item={MOVIE} plain />);
    expect(screen.toJSON()).toBeNull();
  });
});
