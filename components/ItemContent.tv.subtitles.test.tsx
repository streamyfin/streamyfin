import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { ItemContentTV } from "@/components/ItemContent.tv";
import type { Track } from "@/components/video-player/controls/types";
import { useItemQuery } from "@/hooks/useItemQuery";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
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

// The page's item comes back with the new subtitle, so with other media
// sources: the page took its defaults again, over what the user had picked.
describe("what was picked by hand, once a downloaded subtitle is on the page", () => {
  /** Two versions, each with the subtitles given. */
  const twoVersions = (subtitles: string[]): BaseItemDto => ({
    ...movie([]),
    MediaSources: ["movie-1", "second-cut"].map((Id, version) => ({
      Id,
      Name: Id,
      DefaultAudioStreamIndex: 1,
      MediaStreams: [
        { Type: "Video", Index: 0, DisplayTitle: `Picture ${version + 1}` },
        { Type: "Audio", Index: 1, Language: "eng", DisplayTitle: "Audio EN" },
        { Type: "Audio", Index: 2, Language: "ger", DisplayTitle: "Audio DE" },
        ...subtitles.map((DisplayTitle, at) => ({
          Type: "Subtitle" as const,
          Index: at + 3,
          Language: DisplayTitle.slice(0, 3).toLowerCase(),
          DisplayTitle,
        })),
      ],
    })),
  });
  let answer: BaseItemDto;
  let client: QueryClient;
  const settle = async () => {
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const openPage = async () => {
    stubReactNative({ isTV: true });
    answer = twoVersions(["English"]);
    api.mock.onGet(/\/Items\?/).reply(() => [200, { Items: [answer] }]);
    api.mock.onGet(/\/Items\/movie-1/).reply(() => [200, answer]);
    client = new QueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    });
    await render(
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>,
    );
    await settle();
  };
  /** The value a button of the page shows, by the label over it. */
  const value = (label: string) =>
    within(screen.getByText(label).parent!)
      .getAllByText(/.+/)
      .map((text) => text.props.children);
  const pick = async (button: string, label: string) => {
    await fireEvent.press(screen.getByText(button));
    const sheet = appStore.get(tvOptionModalAtom);
    await act(async () => {
      sheet?.onSelect(
        sheet.options.find((option) => option.label === label)?.value,
      );
    });
  };
  const download = async () => {
    answer = twoVersions(["English", "French"]);
    await act(async () => {
      appStore.get(tvSubtitleModalAtom)?.onServerSubtitleDownloaded?.();
    });
    await settle();
  };

  test("keeps the audio track", async () => {
    await openPage();
    await pick("item_card.audio", "Audio DE");
    await fireEvent.press(screen.getByText("item_card.subtitles.label"));
    await download();
    expect(value("item_card.audio")).toContain("Audio DE");
  });

  test("keeps the version", async () => {
    await openPage();
    await pick("item_card.video", "Picture 2");
    await fireEvent.press(screen.getByText("item_card.subtitles.label"));
    await download();
    expect(value("item_card.video")).toContain("Picture 2");
  });

  test("keeps the new subtitle, picked before the page had it", async () => {
    await openPage();
    await fireEvent.press(screen.getByText("item_card.subtitles.label"));
    answer = twoVersions(["English", "French"]);
    await act(async () => {
      const tracks = await appStore
        .get(tvSubtitleModalAtom)
        ?.refreshSubtitleTracks?.();
      tracks?.find((track) => track.name.includes("French"))?.setTrack();
    });
    await download();
    expect(value("item_card.subtitles.label")).toContain("French");
  });
});
