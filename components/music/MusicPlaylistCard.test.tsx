import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { MusicPlaylistCard } from "./MusicPlaylistCard";

const mockPush = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/providers/AudioStorage", () => ({ getLocalPath: () => null }));
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => null,
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
    i18n: { language: "en" },
  }),
}));

const playlist = {
  Id: "playlist-1",
  Name: "Night Drive",
  ChildCount: 26,
  UserData: {
    Key: "playlist-1",
    ItemId: "playlist-1",
    LastPlayedDate: new Date().toISOString(),
  },
};
const onOptionsPress = jest.fn();

const show = (props: Partial<Parameters<typeof MusicPlaylistCard>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MusicPlaylistCard
        playlist={playlist}
        onOptionsPress={onOptionsPress}
        {...props}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  mockPush.mockClear();
  onOptionsPress.mockClear();
});

describe("MusicPlaylistCard", () => {
  test("says how many songs, and when it was last played", async () => {
    await show();
    expect(
      screen.getByText("music.song_count:26 · upcoming.today"),
    ).toBeOnTheScreen();
  });

  test("says only how many songs when it was never played", async () => {
    await show({ playlist: { ...playlist, UserData: undefined } });
    expect(screen.getByText("music.song_count:26")).toBeOnTheScreen();
  });

  test("the dots open the options and not the playlist", async () => {
    await show();
    await fireEvent.press(
      screen.getByRole("button", { name: "music.playlists.playlist_options" }),
    );
    expect(onOptionsPress).toHaveBeenCalledWith(playlist);
    expect(mockPush).not.toHaveBeenCalled();
  });

  test("a cover has no dots, and opens the options when held", async () => {
    await show({ width: 170 });
    expect(
      screen.queryByRole("button", {
        name: "music.playlists.playlist_options",
      }),
    ).toBeNull();

    await fireEvent(screen.getByText("Night Drive"), "longPress");
    expect(onOptionsPress).toHaveBeenCalledWith(playlist);
  });
});
