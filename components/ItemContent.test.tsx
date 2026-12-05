import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { render, screen } from "@testing-library/react-native";
import type React from "react";
import { ItemContent } from "./ItemContent";

const mockSetOptions = jest.fn();

// The header is the subject: every child of the page is a stub, the header's
// actions name themselves.
jest.mock("expo-router", () => ({
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("@/components/series/SeriesActions", () => {
  const { Text } = jest.requireActual("react-native");
  return { ItemActions: () => <Text>item-actions</Text> };
});
jest.mock("@/components/DownloadItem", () => {
  const { Text } = jest.requireActual("react-native");
  return { DownloadSingleItem: () => <Text>download</Text> };
});
jest.mock("@/components/common/HeaderButton", () => ({
  HeaderButtonGroup: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("@/components/common/ItemImage", () => ({ ItemImage: () => null }));
jest.mock("@/components/common/ServerImage", () => ({ Image: () => null }));
jest.mock("@/components/ItemCollections", () => ({
  ItemCollections: () => null,
}));
jest.mock("@/components/item/ItemCredits", () => ({ ItemCredits: () => null }));
jest.mock("@/components/item/ItemPeopleSections", () => ({
  ItemPeopleSections: () => null,
}));
jest.mock("@/components/MediaSourceButton", () => ({
  MediaSourceButton: () => null,
}));
jest.mock("@/components/OverviewText", () => ({ OverviewText: () => null }));
jest.mock("@/components/ParallaxPage", () => ({
  ParallaxScrollView: () => null,
}));
jest.mock("@/components/PlayButton", () => ({ PlayButton: () => null }));
jest.mock("@/components/PlayedStatus", () => ({ PlayedStatus: () => null }));
jest.mock("@/components/SimilarItems", () => ({ SimilarItems: () => null }));
jest.mock("@/components/series/CurrentSeries", () => ({
  CurrentSeries: () => null,
}));
jest.mock("@/components/series/SeasonEpisodesCarousel", () => ({
  SeasonEpisodesCarousel: () => null,
}));
jest.mock("@/components/syncplay/SyncPlayButton", () => ({
  SyncPlayButton: () => null,
}));
jest.mock("@/components/syncplay/SyncPlayQueueButton", () => ({
  SyncPlayQueueButton: () => null,
}));
jest.mock("./AddToFavorites", () => ({ AddToFavorites: () => null }));
jest.mock("./AddToWatchlist", () => ({ AddToWatchlist: () => null }));
jest.mock("./ItemHeader", () => ({ ItemHeader: () => null }));
jest.mock("./ItemTechnicalDetails", () => ({
  ItemTechnicalDetails: () => null,
}));
jest.mock("./PlayInRemoteSession", () => ({
  PlayInRemoteSessionButton: () => null,
}));
jest.mock("@/hooks/useDefaultPlaySettings", () => ({
  __esModule: true,
  default: () => ({}),
}));
jest.mock("@/hooks/useImageColorsReturn", () => ({
  useImageColorsReturn: () => ({ primary: "#fff", text: "#000" }),
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ orientation: 1 }),
}));
jest.mock("@/hooks/useVersionItem", () => ({
  useVersionItemState: () => ({ versionItem: undefined, isPending: false }),
}));
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItemById: () => undefined }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => false,
}));
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: {} }),
}));
jest.mock("@/utils/jellyfin/image/getItemImageUrl", () => ({
  getItemImageUrl: () => undefined,
}));

const movie: BaseItemDto = { Id: "movie-1", Name: "Movie", Type: "Movie" };

/** Draws the header the page last handed the navigator. */
const renderHeader = async () => {
  const { headerRight } = mockSetOptions.mock.calls.at(-1)[0];
  await render(headerRight());
};

beforeEach(() => {
  mockSetOptions.mockClear();
});

// The media-source query is slower and can fail on its own: a remote trailer
// and the other whole-item actions need only the item.
test("shows the item's actions before its media sources arrive", async () => {
  await render(<ItemContent item={movie} itemWithSources={undefined} />);
  await renderHeader();

  expect(screen.getByText("item-actions")).toBeTruthy();
  expect(screen.queryByText("download")).toBeNull();
});

test("adds the download once the media sources are in", async () => {
  await render(<ItemContent item={movie} itemWithSources={movie} />);
  await renderHeader();

  expect(screen.getByText("item-actions")).toBeTruthy();
  expect(screen.getByText("download")).toBeTruthy();
});
