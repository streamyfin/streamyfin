import { fireEvent, render, screen } from "@testing-library/react-native";
import { useSeerr } from "@/hooks/useSeerr";
import { MediaType, type MovieResult } from "@/utils/seerr/types";
import { TVSeerrPosterCard } from "./TVSeerrPosterCard";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: jest.fn(() => {
    const { titleOf, yearOf } = jest.requireActual("@/utils/seerr/media");
    return { getTitle: titleOf, getYear: yearOf };
  }),
}));

test("shows the title and year and opens the original item without creating a Seerr client", async () => {
  const item: MovieResult = {
    id: 438631,
    mediaType: MediaType.MOVIE,
    title: "Dune",
    releaseDate: "2021-09-15",
  };
  const onPress = jest.fn();
  await render(
    <TVSeerrPosterCard item={item} permissions={0} onPress={onPress} />,
  );

  expect(useSeerr).not.toHaveBeenCalled();
  expect(screen.getByText("Dune")).toBeTruthy();
  expect(screen.getByText("2021")).toBeTruthy();
  expect(screen.queryByTestId(/^image /)).toBeNull();
  const poster = screen.container.queryAll((node) => node.props.focusable);
  await fireEvent.press(poster[0]);
  expect(onPress.mock.calls[0][0]).toBe(item);
});
