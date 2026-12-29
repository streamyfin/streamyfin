// The season list of the player's episodes on an Android phone, in the app's
// one sheet: only gorhom's sheet is stood in for.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { GlobalModal } from "@/components/GlobalModal";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import { sheetGone } from "@/test-utils/reportingSheet";
import { EpisodeList } from "./EpisodeList";

const mockEpisode = (season: number): BaseItemDto => ({
  Id: `episode-${season}`,
  Type: "Episode",
  SeriesId: "series-1",
  SeasonId: `season-${season}`,
  ParentId: `season-${season}`,
  ParentIndexNumber: season,
  SeasonName: `Season ${season}`,
});

jest.mock(
  "@gorhom/bottom-sheet",
  () => jest.requireActual("@/test-utils/reportingSheet").reportingSheetModule,
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItems: () => [
      { item: mockEpisode(1) },
      { item: mockEpisode(2) },
    ],
  }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://server", accessToken: "token" }),
    userAtom: atom({ Id: "user" }),
  };
});
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => true,
}));
jest.mock("@/hooks/useControlsSafeAreaInsets", () => ({
  useControlsSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock("@/components/cards/CardRow", () => ({ CardRow: () => null }));

let leavePlayer: () => void;

const App = () => {
  const [inPlayer, setInPlayer] = useState(true);
  leavePlayer = () => setInPlayer(false);
  return (
    <GlobalModalProvider>
      {inPlayer && (
        <EpisodeList
          item={mockEpisode(1)}
          close={() => {}}
          goToItem={() => {}}
        />
      )}
      <GlobalModal />
    </GlobalModalProvider>
  );
};

// As the playback options: it stayed over the page a link had opened, with the
// seasons of a show that no longer played.
test("the season list goes with the player", async () => {
  stubReactNative({ OS: "android", isTV: false });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  await render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  await fireEvent.press(await screen.findByText("Season 1"));
  expect(screen.getByText("Season 2")).toBeTruthy();

  await act(async () => leavePlayer());
  await sheetGone();

  expect(screen.queryByText("Season 2")).toBeNull();
});
