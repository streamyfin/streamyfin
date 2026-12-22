import { fireEvent, waitFor } from "@testing-library/react-native";
import { Stack } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useSetAtom } from "jotai";
import { type ReactNode, useEffect } from "react";
import CollectionsPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/collections/[collectionId]";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  filterOwnerAtom,
  genreFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { store } from "@/utils/store";

// Real routes: whether the page is focused again as the sheet closes is up to
// the navigators.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/components/common/ItemActionSheetHost", () => ({
  ItemActionSheetHost: () => null,
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock("@/components/tv", () =>
  jest.requireActual("@/components/tv/TVFilterButton"),
);
jest.mock("@/components/tv/TVPosterCard", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({ item }: { item: { Name: string } }) => (
      <Text>{item.Name}</Text>
    ),
  };
});
jest.mock("@/constants/TVPosterSizes", () => ({
  useScaledTVPosterSizes: () => ({ poster: 200 }),
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: () => ({ showItemActions: () => {} }),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));

let mockRouter: ReturnType<typeof useRouter>;
const RootLayout = () => {
  mockRouter = useRouter();
  return <Stack />;
};

/** A library, as far as the filters go: it makes them its own. */
const Library = () => {
  const setOwner = useSetAtom(filterOwnerAtom);
  const setGenres = useSetAtom(genreFilterAtom);
  useEffect(() => {
    setOwner("library-1");
    setGenres(["Theirs"]);
  }, [setOwner, setGenres]);
  return null;
};

const renderCollection = async () => {
  stubReactNative({ OS: "android", isTV: true });
  const api = makeApi();
  api.mock.onGet(/\/Items\/collection-1/).reply(200, {
    Id: "collection-1",
    Name: "The Collection",
    Type: "BoxSet",
  });
  api.mock.onGet(/\/Items\/Filters/).reply(200, {
    Genres: ["Drama"],
    Years: [2021],
    Tags: ["Family"],
  });
  api.mock.onGet(/\/Items\?/).reply(200, {
    Items: [{ Id: "item-1", Name: "Movie 1", Type: "Movie" }],
    TotalRecordCount: 1,
  });
  const { Wrapper, getStore } = createPerfWrapper((created) => {
    created.set(apiAtom, api);
    created.set(userAtom, { Id: "viewer" });
  });

  await renderRouter(
    {
      _layout: RootLayout,
      "(auth)/(tabs)/_layout": () => <Stack />,
      "(auth)/(tabs)/collections/[collectionId]": CollectionsPage,
      "(auth)/(tabs)/library": Library,
      // The sheet is a route. What it draws is of no matter here.
      "(auth)/tv-option-modal": () => null,
    },
    {
      initialUrl: "/collections/collection-1",
      wrapper: ({ children }: { children: ReactNode }) => (
        <Wrapper>
          <UnderNativeTabs>{children}</UnderNativeTabs>
        </Wrapper>
      ),
    },
  );
  await screen.findByText("Movie 1");
  return getStore();
};

/** Picks in a sheet, which applies the pick while it is up and then goes back. */
const pick = async (filter: string, value: string) => {
  await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
  await waitFor(() => expect(store.get(tvOptionModalAtom)).not.toBeNull());
  await act(async () => store.get(tvOptionModalAtom)?.onSelect(value));
  await act(async () => mockRouter.back());
};

test.each([
  ["genres", genreFilterAtom, "Drama"],
  ["years", yearFilterAtom, "2021"],
  ["tags", tagsFilterAtom, "Family"],
  ["sort_by", sortByAtom, SortByOption.DateCreated],
  ["sort_order", sortOrderAtom, SortOrderOption.Descending],
] as const)(
  "keeps the %s picked for a TV collection once the sheet has closed",
  async (filter, filterAtom, value) => {
    const filters = await renderCollection();

    await pick(filter, value);

    expect(filters.get(filterAtom)).toEqual([value]);
  },
);

test("starts clean again after a library was opened on top", async () => {
  const filters = await renderCollection();
  await pick("genres", "Drama");
  await pick("sort_order", SortOrderOption.Descending);

  await act(async () => mockRouter.push("/library"));
  expect(filters.get(genreFilterAtom)).toEqual(["Theirs"]);
  await act(async () => mockRouter.back());

  expect(filters.get(genreFilterAtom)).toEqual([]);
  expect(filters.get(sortOrderAtom)).toEqual([SortOrderOption.Ascending]);
  expect(filters.get(filterOwnerAtom)).toBe("collection-1");
});

test("starts clean when the collection is opened again", async () => {
  const filters = await renderCollection();
  await pick("genres", "Drama");

  await act(async () => mockRouter.replace("/library"));
  // Left without another screen having taken the filters over.
  await act(async () => filters.set(filterOwnerAtom, "collection-1"));
  await act(async () => mockRouter.replace("/collections/collection-1"));

  await waitFor(() => expect(filters.get(genreFilterAtom)).toEqual([]));
});
