import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { chooseAction } from "@/test-utils/actionSheet";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { PlaylistOptionsSheet } from "./PlaylistOptionsSheet";

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ back: jest.fn() }),
}));
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});

const mockToggleFavorite = jest.fn();
jest.mock("@/hooks/useFavorite", () => ({
  useFavorite: () => ({
    isFavorite: false,
    toggleFavorite: mockToggleFavorite,
  }),
}));

const DELETE = 0;
const CANCEL = 1;

/** Opens the sheet; the server answers what the playlist itself allows. */
const show = async (
  canDelete?: boolean,
  props: Partial<React.ComponentProps<typeof PlaylistOptionsSheet>> = {},
) => {
  const api = makeApi();
  const answer = { status: canDelete === undefined ? 503 : 200, canDelete };
  api.mock
    .onGet()
    .reply(() => [
      answer.status,
      { Id: "playlist-1", CanDelete: answer.canDelete },
    ]);
  api.mock.onDelete().reply(204);
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const onDeleted = jest.fn();
  await render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <PlaylistOptionsSheet
          open
          setOpen={() => {}}
          // What a list of playlists says of another user's, too.
          playlist={{ Id: "playlist-1", Name: "Gym", CanDelete: true }}
          onDeleted={onDeleted}
          {...props}
        />
      </QueryClientProvider>
    </Provider>,
  );
  return {
    answer,
    onDeleted,
    deletes: () => api.mock.history.delete.map(({ url }) => url),
  };
};
const deleteButton = () =>
  screen.getByRole("button", { name: /delete_playlist/ });
const allowed = () => waitFor(() => expect(deleteButton()).toBeEnabled());

// Jellyfin answers that with a 401, and a 401 signs the user out.
test("does not offer to delete another user's playlist", async () => {
  await show(false);
  await screen.findByText("music.playlists.cannot_delete");
  expect(deleteButton()).toBeDisabled();
});

test("deletes the user's own once that is confirmed", async () => {
  const { deletes, onDeleted } = await show(true);
  await allowed();

  await fireEvent.press(deleteButton());
  await act(async () => chooseAction(CANCEL));
  expect(deletes()).toEqual([]);

  await fireEvent.press(deleteButton());
  await act(async () => chooseAction(DELETE));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  expect(deletes()).toEqual([expect.stringContaining("/Items/playlist-1")]);
});

test("says when it could not check, and checks again", async () => {
  const { answer } = await show();
  await screen.findByText("music.playlists.delete_not_checked");
  expect(deleteButton()).toBeDisabled();

  Object.assign(answer, { status: 200, canDelete: true });
  await fireEvent.press(screen.getByRole("button", { name: "home.retry" }));
  await allowed();
  expect(screen.queryByText("music.playlists.delete_not_checked")).toBeNull();
});

// Android's header keeps two buttons: these stand beside the menu on iOS.
test("holds what the header has no room for, and closes on it", async () => {
  const setOpen = jest.fn();
  const onShuffle = jest.fn();
  await show(true, { setOpen, onShuffle, hasFavorite: true });

  await fireEvent.press(screen.getByText("player.shuffle"));
  expect(onShuffle).toHaveBeenCalledTimes(1);
  await fireEvent.press(
    screen.getByText("music.track_options.add_to_favorites"),
  );
  expect(mockToggleFavorite).toHaveBeenCalledTimes(1);
  expect(setOpen.mock.calls).toEqual([[false], [false]]);
});

test("has only the playlist's own options where they have buttons", async () => {
  await show(true);
  expect(screen.queryByText("player.shuffle")).toBeNull();
  expect(screen.queryByText("music.track_options.add_to_favorites")).toBeNull();
});
