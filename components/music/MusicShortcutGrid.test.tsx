import { fireEvent, render, screen } from "@testing-library/react-native";
import type { MusicShortcut } from "@/utils/music/startShortcuts";
import { MusicShortcutGrid } from "./MusicShortcutGrid";

const mockPush = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null) };
});
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaFrameContext: jest.requireActual("react").createContext(null),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => null,
}));

const shortcut = (kind: MusicShortcut["kind"], id: string): MusicShortcut => ({
  kind,
  id,
  name: id,
  item: { Id: id },
});

test.each([
  ["playlist", "/music/playlist/[playlistId]", { playlistId: "it" }],
  ["album", "/music/album/[albumId]", { albumId: "it" }],
] as const)("a shortcut to a %s opens it", async (kind, pathname, params) => {
  await render(<MusicShortcutGrid shortcuts={[shortcut(kind, "it")]} />);
  await fireEvent.press(screen.getByRole("button", { name: "it" }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname, params });
});
