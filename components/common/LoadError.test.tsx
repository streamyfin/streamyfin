// The phone screens whose list has no other spec: what they show when the first
// page could not be loaded. The screens live under app/, or are only their list.
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import type { ReactElement, ReactNode } from "react";
import AlbumsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/albums";
import FavoritesSeeAllScreen from "@/app/(auth)/(tabs)/(more)/favorites/see-all";
import { StudioPage } from "@/components/studios/StudioPage";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
const mockSetOptions = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ type: "Movie" }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
  useFocusEffect: () => {},
}));
jest.mock("@shopify/flash-list", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    FlashList: ({
      data,
      ListEmptyComponent,
    }: {
      data: { Name: string }[];
      ListEmptyComponent?: ReactNode;
    }) =>
      data.length ? <Text>{data[0].Name}</Text> : (ListEmptyComponent ?? null),
  };
});
jest.mock("@/components/cards/useCardGrid", () => ({
  useCardGrid: ({ items }: { items: unknown[] }) => ({
    data: items,
    rowGap: 0,
    actionSheet: null,
  }),
}));
jest.mock("@/components/music/MusicLibraryContext", () => ({
  useMusicLibraryId: () => "library-1",
}));
jest.mock("@/components/music/MusicAlbumRowCard", () => ({
  MusicAlbumRowCard: () => null,
}));
jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  useAdjustedListBottomInset: () => 0,
}));

const SCREENS: [string, () => ReactElement, string][] = [
  ["studio", () => <StudioPage studioId='studio-1' />, "search.no_results"],
  ["favorites", () => <FavoritesSeeAllScreen />, "home.no_items"],
  ["albums", () => <AlbumsScreen />, "music.no_albums"],
];

const renderScreen = async (screenElement: ReactElement, failing: boolean) => {
  const api = makeApi();
  let down = failing;
  api.mock
    .onGet(/\/Items\/studio-1/)
    .reply(() => (down ? [500] : [200, { Name: "Ghibli" }]));
  api.mock
    .onGet(/\/Items\?/)
    .reply(() => (down ? [500] : [200, { Items: [], TotalRecordCount: 0 }]));
  const { Wrapper } = createPerfWrapper((store) => {
    store.set(apiAtom, api);
    store.set(userAtom, { Id: "viewer" });
  });
  await render(screenElement, { wrapper: Wrapper });
  return {
    recover: () => {
      down = false;
    },
  };
};

test.each(SCREENS)(
  "says the %s list could not be loaded, and Retry asks again",
  async (_, element, emptyText) => {
    const server = await renderScreen(element(), true);

    expect(await screen.findByText("common.something_went_wrong")).toBeTruthy();
    expect(screen.queryByText(emptyText)).toBeNull();

    server.recover();
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText(emptyText)).toBeTruthy();
    expect(screen.queryByText("common.something_went_wrong")).toBeNull();
  },
);

// The name is a request of its own, which fails along with the titles.
test("Retry brings the studio's name back too", async () => {
  const server = await renderScreen(<StudioPage studioId='studio-1' />, true);
  await screen.findByText("common.something_went_wrong");

  server.recover();
  await fireEvent.press(screen.getByText("home.retry"));

  await waitFor(() =>
    expect(mockSetOptions).toHaveBeenLastCalledWith({ title: "Ghibli" }),
  );
});
