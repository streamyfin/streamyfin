import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { AddToFavorites } from "./AddToFavorites";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/jellyfinProvider").makeJellyfinAtomsModule(),
);

// The heart is all there is to see: a screen reader has only what it is told.
test("says what a press does, and whether the item is a favorite", async () => {
  getDefaultStore().set(apiAtom, makeApi({ IsFavorite: true }));
  getDefaultStore().set(userAtom, { Id: "user-1" });
  await render(
    <AddToFavorites
      item={{ Id: "album-1", UserData: { Key: "", IsFavorite: false } }}
    />,
    { wrapper: QueryWrapper },
  );
  expect(
    screen.getByRole("button", {
      name: "music.track_options.add_to_favorites",
      selected: false,
    }),
  ).toBeTruthy();

  await act(async () => fireEvent.press(screen.getByRole("button")));

  expect(
    screen.getByRole("button", {
      name: "music.track_options.remove_from_favorites",
      selected: true,
    }),
  ).toBeTruthy();
});
