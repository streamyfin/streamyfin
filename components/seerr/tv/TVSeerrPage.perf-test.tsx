import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { TVSeerrPage } from "@/components/seerr/tv/TVSeerrPage";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  makeSeerrApi,
  makeUseSeerr,
  type SeerrReply,
} from "@/test-utils/seerr";
import { tvRequestModalAtom } from "@/utils/atoms/tvRequestModal";
import { MediaStatus, MediaType } from "@/utils/seerr/types";
import { store } from "@/utils/store";

// The Seerr client is the real `SeerrApi` on an adapter that answers from
// `reply` below; the hook that hands it out is the only thing replaced.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// A title page without a navigator still gets its route params.
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({
    id: 1399,
    mediaType: "tv",
    mediaTitle: "The Show",
    releaseYear: 2022,
    posterSrc: "",
  }),
}));
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);

const seasons = [1, 2, 3].map((seasonNumber) => ({
  id: 100 + seasonNumber,
  seasonNumber,
  name: `Season ${seasonNumber}`,
  overview: `Season ${seasonNumber} of the show.`,
  episodeCount: 8,
  airDate: `20${21 + seasonNumber}-03-01`,
  posterPath: `/season-${seasonNumber}.jpg`,
}));

const details = {
  id: 1399,
  mediaType: MediaType.TV,
  name: "The Show",
  originalName: "The Show",
  overview: "A show to request.",
  posterPath: "/show.jpg",
  backdropPath: "/show-backdrop.jpg",
  firstAirDate: "2022-03-01",
  voteAverage: 8.1,
  voteCount: 1200,
  genres: [
    { id: 18, name: "Drama" },
    { id: 80, name: "Crime" },
  ],
  seasons,
  numberOfSeasons: 3,
  credits: {
    cast: Array.from({ length: 10 }, (_, index) => ({
      id: 600 + index,
      creditId: `credit-${index}`,
      name: `Cast ${index}`,
      character: `Character ${index}`,
      gender: 1,
      order: index,
      profilePath: `/cast-${index}.jpg`,
    })),
    crew: [
      { id: 700, creditId: "crew-1", name: "The Creator", job: "Created by" },
    ],
  },
  externalIds: { tvdbId: 80121 },
  mediaInfo: {
    id: 41,
    tmdbId: 1399,
    mediaType: MediaType.TV,
    status: MediaStatus.PENDING,
    status4k: MediaStatus.UNKNOWN,
    requests: [],
    issues: [],
    seasons: seasons.map((season) => ({
      id: season.id,
      seasonNumber: season.seasonNumber,
      status: MediaStatus.PENDING,
    })),
    downloadStatus: [],
    downloadStatus4k: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  },
};

const reply: SeerrReply = ({ url }) => {
  if (url === "/api/v1/tv/1399") {
    return { data: details };
  }
  if (url === "/api/v1/settings/public") {
    return {
      data: {
        enableSpecialEpisodes: true,
        partialRequestsEnabled: true,
        cacheImages: false,
      },
    };
  }
  if (url?.startsWith("/api/v1/tv/1399/season/")) {
    const seasonNumber = Number(url.split("/").pop());
    return {
      data: {
        episodes: Array.from({ length: 8 }, (_, index) => ({
          id: 9000 + seasonNumber * 100 + index,
          name: `S${seasonNumber} Episode ${index + 1}`,
          episodeNumber: index + 1,
          seasonNumber,
          stillPath: `/still-${seasonNumber}-${index}.jpg`,
          airDate: "2022-03-01",
          overview: "",
        })),
      },
    };
  }
  return { data: {}, status: 200 };
};

const seerrApi = makeSeerrApi(reply);
const mockUseSeerr = makeUseSeerr(seerrApi);

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

const focusables = () =>
  screen.container.queryAll((node) => typeof node.props.onFocus === "function");

// The request button's label ("Request") is also the row Seerr's request
// status uses; only the copy inside a pressable takes the event, and only
// that press lands the modal state.
const openRequestModal = () => {
  for (const label of screen.getAllByText("Request")) {
    try {
      fireEvent.press(label);
    } catch {
      continue;
    }
    if (store.get(tvRequestModalAtom)) return;
  }
  throw new Error('"Request" did not open the request modal');
};

describe("TVSeerrPage Performance", () => {
  test("mounts a multi-season show with cast and moves focus across its actions and rows", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<TVSeerrPage />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("The Show");
        await flushQueries();
        await screen.findByText("Cast 0");

        // Walk the action row, the cast cards and the season cards as the
        // remote would.
        const nodes = focusables();
        for (let index = 0; index < Math.min(nodes.length, 14); index++) {
          if (index > 0) await fireEvent(nodes[index - 1], "blur");
          await fireEvent(nodes[index], "focus");
          await act(async () => {
            jest.advanceTimersByTime(50);
          });
        }

        // Requesting lands the modal state on the store, as the modal route
        // would draw it.
        await act(async () => {
          openRequestModal();
        });
        const modal = store.get(tvRequestModalAtom);
        if (!modal) throw new Error("request modal did not open");
        await act(async () => {
          modal.onRequested();
        });
        await flushQueries();
      },
    });
  });
});
