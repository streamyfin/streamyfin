import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { PlaylistOptionsSheet } from "./PlaylistOptionsSheet";

const mockConfirm = jest.fn();
jest.mock("@/hooks/useConfirmDelete", () => ({
  useConfirmDelete: () => mockConfirm,
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ back: jest.fn() }),
}));
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});

const show = async (CanDelete: boolean) => {
  const store = createStore();
  store.set(apiAtom, makeApi({ Id: "playlist-1", CanDelete }));
  store.set(userAtom, { Id: "user-1" });
  await render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <PlaylistOptionsSheet
          open
          setOpen={() => {}}
          // What a list of playlists says of another user's, too.
          playlist={{ Id: "playlist-1", Name: "Gym", CanDelete: true }}
        />
      </QueryClientProvider>
    </Provider>,
  );
};
const deleteButton = () =>
  screen.getByRole("button", { name: /delete_playlist/ });

beforeEach(() => mockConfirm.mockClear());

// Jellyfin answers that with a 401, and a 401 signs the user out.
test("does not offer to delete another user's playlist", async () => {
  await show(false);
  await screen.findByText("music.playlists.cannot_delete");
  expect(deleteButton()).toBeDisabled();
  await fireEvent.press(deleteButton());
  expect(mockConfirm).not.toHaveBeenCalled();
});

test("asks before it deletes the user's own", async () => {
  await show(true);
  await screen.findByRole("button", {
    name: /delete_playlist/,
    disabled: false,
  });
  await fireEvent.press(deleteButton());
  expect(mockConfirm).toHaveBeenCalledTimes(1);
});
