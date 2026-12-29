import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { ItemContentTV } from "@/components/ItemContent.tv";
import type { Track } from "@/components/video-player/controls/types";
import { useItemQuery } from "@/hooks/useItemQuery";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";
import { store as appStore } from "@/utils/store";

let mockIsFocused = true;
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => mockIsFocused,
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
jest.mock("@/hooks/useTVThemeMusic", () => ({ useTVThemeMusic: () => {} }));
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({ platform: "ios", detail: "#765432" }),
}));
jest.mock("@/hooks/usePlayMedia", () => ({ usePlayMedia: () => jest.fn() }));
jest.mock("@/hooks/useVersionItem", () => ({
  useVersionItemState: (item: BaseItemDto) => ({
    versionItem: item,
    isPending: false,
  }),
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const movie = (subtitles: string[]): BaseItemDto => ({
  Id: "movie-1",
  Name: "The Movie",
  Type: "Movie",
  MediaSources: [
    {
      Id: "movie-1",
      MediaStreams: [
        { Type: "Video", Index: 0 },
        ...subtitles.map((DisplayTitle, at) => ({
          Type: "Subtitle" as const,
          Index: at + 1,
          DisplayTitle,
        })),
      ],
    },
  ],
});

/** The page's own wiring: one item query, hidden with its route. */
const Page = () => {
  const { data } = useItemQuery("movie-1", false, undefined, []);
  return <ItemContentTV item={data} itemWithSources={data} />;
};

// The subtitle modal is a route: the page under it has no focus until it
// closes. The new track's item arrived only then, and its new media sources
// put the page back on the default subtitle.
test("keeps a subtitle downloaded and picked in the modal once the modal closes", async () => {
  stubReactNative({ isTV: true });
  let answer = movie(["English"]);
  api.mock.onGet(/\/Items\?/).reply(() => [200, { Items: [answer] }]);
  api.mock.onGet(/\/Items\/movie-1/).reply(() => [200, answer]);
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const page = () => (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
  /** Until every answer has arrived and the page shows it. */
  const settle = async () => {
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const { rerender } = await render(page());
  await fireEvent.press(await screen.findByText("item_card.subtitles.label"));
  const modal = appStore.get(tvSubtitleModalAtom);
  mockIsFocused = false;
  await rerender(page());

  answer = movie(["English", "French"]);
  let tracks: Track[] | undefined;
  await act(async () => {
    tracks = await modal?.refreshSubtitleTracks?.();
    modal?.onServerSubtitleDownloaded?.();
  });
  // The user reads the new list before picking from it.
  await settle();
  await act(async () => {
    tracks?.find((track) => track.name.includes("French"))?.setTrack();
  });

  mockIsFocused = true;
  await rerender(page());
  await settle();
  expect(screen.getByText(/French/)).toBeTruthy();
});
