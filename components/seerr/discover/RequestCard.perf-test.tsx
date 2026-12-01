import { RequestCard } from "@/components/seerr/discover/RequestCard";
import { TVRequestCard } from "@/components/seerr/tv/TVRequestCard";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { measureParentRerenders } from "@/test-utils/rerender";
import {
  makeSeerrApi,
  makeUseSeerr,
  SEERR_USER,
  type SeerrReply,
} from "@/test-utils/seerr";
import type { MediaRequest } from "@/utils/seerr/types";
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from "@/utils/seerr/types";

// The cards look the request's title up again; the client is the real
// `SeerrApi` on an adapter that answers those lookups.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
// The season pills' pan needs a native root; the double's gesture never fires.
jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);

const request: MediaRequest = {
  id: 501,
  type: MediaType.TV,
  status: MediaRequestStatus.PENDING,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  is4k: false,
  seasons: [1, 2].map((seasonNumber) => ({
    id: seasonNumber,
    seasonNumber,
    status: MediaRequestStatus.PENDING,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  })),
  media: {
    id: 901,
    tmdbId: 31_001,
    mediaType: MediaType.TV,
    status: MediaStatus.PENDING,
    status4k: MediaStatus.UNKNOWN,
    downloadStatus: [],
    downloadStatus4k: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  },
  requestedBy: SEERR_USER,
} as unknown as MediaRequest;

const reply: SeerrReply = ({ url }) => {
  if (url === "/api/v1/tv/31001") {
    return {
      data: {
        id: 31_001,
        mediaType: MediaType.TV,
        name: "The Requested Show",
        originalName: "The Requested Show",
        overview: "A requested show.",
        posterPath: "/requested.jpg",
        backdropPath: "/requested-backdrop.jpg",
        firstAirDate: "2022-04-01",
        seasons: [
          { id: 1, seasonNumber: 1, episodeCount: 8 },
          { id: 2, seasonNumber: 2, episodeCount: 8 },
        ],
      },
    };
  }
  return { data: {}, status: 200 };
};

const seerrApi = makeSeerrApi(reply);
const mockUseSeerr = makeUseSeerr(seerrApi);

describe("Seerr request cards", () => {
  test("a RequestCard re-renders when its parent updates", async () => {
    const { Wrapper } = createPerfWrapper();
    await measureParentRerenders(() => <RequestCard request={request} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
    });
  });

  test("a TVRequestCard re-renders when its parent updates", async () => {
    const { Wrapper } = createPerfWrapper();
    await measureParentRerenders(() => <TVRequestCard request={request} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
    });
  });
});
