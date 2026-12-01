import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import RequestModal from "@/components/seerr/RequestModal";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  makeSeerrApi,
  makeUseSeerr,
  type SeerrReply,
} from "@/test-utils/seerr";
import { MediaStatus, MediaType } from "@/utils/seerr/types";

// The Seerr client is the real `SeerrApi` on an adapter that answers from
// `reply` below; the hook that hands it out is the only thing replaced.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// The dropdown is SwiftUI on iOS and a sheet on Android: the double keeps the
// real option building in the modal and lays the rows out inline, so a
// scenario can press them as a user would.
jest.mock("@/components/PlatformDropdown", () => {
  const React = jest.requireActual("react");
  const { Text, TouchableOpacity, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      groups,
      trigger,
    }: {
      groups: {
        title?: string;
        options: { label: string; onPress?: () => void; disabled?: boolean }[];
      }[];
      trigger: React.ReactNode;
    }) =>
      React.createElement(
        View,
        null,
        trigger,
        ...groups.flatMap((group, groupIndex) =>
          group.options.map((option, optionIndex) =>
            React.createElement(
              TouchableOpacity,
              {
                key: `${groupIndex}-${optionIndex}`,
                testID: `dropdown-option-${option.label}`,
                onPress: option.onPress,
                disabled: option.disabled,
              },
              React.createElement(Text, null, option.label),
            ),
          ),
        ),
      ),
  };
});

const seasons = [1, 2, 3, 4].map((seasonNumber) => ({
  id: 100 + seasonNumber,
  seasonNumber,
  name: `Season ${seasonNumber}`,
  overview: "",
  episodeCount: 8,
  airDate: "2022-03-01",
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
  seasons,
  externalIds: { tvdbId: 80121 },
  mediaInfo: {
    id: 41,
    tmdbId: 1399,
    mediaType: MediaType.TV,
    status: MediaStatus.PENDING,
    requests: [],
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
} as never;

const sonarr = {
  id: 1,
  name: "Sonarr",
  isDefault: true,
  is4k: false,
};

const reply: SeerrReply = ({ url }) => {
  if (url === "/api/v1/service/sonarr") {
    return { data: [sonarr] };
  }
  if (url === "/api/v1/service/sonarr/1") {
    return {
      data: {
        server: {
          ...sonarr,
          activeProfileId: 2,
          activeDirectory: "/tv/hd",
          activeTags: [10],
        },
        profiles: [
          { id: 1, name: "SD" },
          { id: 2, name: "HD - 1080p" },
          { id: 3, name: "Ultra-HD" },
        ],
        rootFolders: [
          { id: 1, path: "/tv/hd" },
          { id: 2, path: "/tv/archive" },
        ],
        tags: [
          { id: 10, label: "Requested" },
          { id: 11, label: "Archive" },
        ],
      },
    };
  }
  if (url === "/api/v1/user") {
    return {
      data: {
        pageInfo: { page: 1 },
        results: [
          { id: 1, displayName: "Requester" },
          { id: 2, displayName: "Another User" },
        ],
      },
    };
  }
  if (url === "/api/v1/user/1/quota") {
    return {
      data: {
        movie: { limit: 0, remaining: 0, days: 0 },
        tv: { limit: 20, remaining: 20, days: 0 },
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

// A dropdown's option text can also be its closed trigger's; the option
// carries the double's testID.
const pressOption = (label: string) => {
  fireEvent.press(screen.getByTestId(`dropdown-option-${label}`));
};

const seasonRow = (name: string) =>
  screen.getByLabelText(new RegExp(`^${name},`));

describe("RequestModal Performance", () => {
  test("mounts a multi-season series and toggles seasons, server, profile, folder, and user", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <RequestModal
        id={1399}
        title='The Show'
        type={MediaType.TV}
        details={details}
        advanced
        requestBody={{
          mediaId: 1399,
          mediaType: MediaType.TV,
          seasons: [1],
        }}
      />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          // The active profile shows once as the closed trigger's value and
          // again in the option list.
          await screen.findAllByText("HD - 1080p");
          await flushQueries();

          // Seasons on and off, one and all at once.
          await act(async () => {
            fireEvent.press(seasonRow("Season 2"));
          });
          await act(async () => {
            fireEvent.press(screen.getByText("Select all"));
          });
          await act(async () => {
            fireEvent.press(screen.getByText("Clear"));
          });

          // Profile, folder and user through the real option builders.
          await act(async () => {
            pressOption("SD");
          });
          await act(async () => {
            pressOption("/tv/archive");
          });
          await act(async () => {
            pressOption("Another User");
          });
          await flushQueries();
        },
      },
    );
  });
});
