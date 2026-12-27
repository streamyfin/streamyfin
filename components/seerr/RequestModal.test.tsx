import { fireEvent, render, screen } from "@testing-library/react-native";
import RequestModal from "@/components/seerr/RequestModal";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";
import { MediaType } from "@/utils/seerr/types";

// A Sonarr that keeps its anime apart: its own profile, folder and tags.
const SONARR = {
  id: 0,
  name: "Sonarr",
  is4k: false,
  isDefault: true,
  activeProfileId: 1,
  activeDirectory: "/tv",
  activeTags: [1],
  activeAnimeProfileId: 2,
  activeAnimeDirectory: "/anime",
  activeAnimeTags: [2],
};
const DETAILS = {
  server: SONARR,
  profiles: [
    { id: 1, name: "HD-1080p" },
    { id: 2, name: "Remux anime" },
  ],
  rootFolders: [
    { id: 1, path: "/tv", freeSpace: 0 },
    { id: 2, path: "/anime", freeSpace: 0 },
  ],
  tags: [
    { id: 1, label: "series" },
    { id: 2, label: "anime" },
  ],
};

let mockDetails: unknown = DETAILS;
const mockRequestMedia = jest.fn();
const mockUseSeerr = makeUseSeerr(
  makeSeerrApi(({ url }) => {
    if (url?.endsWith("/service/sonarr")) return { data: [SONARR] };
    if (url?.endsWith("/service/sonarr/0")) return { data: mockDetails };
    if (url?.includes("/user")) return { data: { results: [] } };
    return undefined;
  }),
);
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => ({ ...mockUseSeerr(), requestMedia: mockRequestMedia }),
}));

const sheet = (isAnime: boolean) => (
  <QueryWrapper>
    <GlobalModalProvider>
      <RequestModal
        id={37854}
        title='One Piece'
        type={MediaType.TV}
        isAnime={isAnime}
        requestBody={{ mediaId: 37854, mediaType: MediaType.TV, seasons: [1] }}
      />
    </GlobalModalProvider>
  </QueryWrapper>
);

const sentBody = async () => {
  await fireEvent.press(screen.getByText("seerr.request_button"));
  return mockRequestMedia.mock.lastCall?.[1];
};

beforeEach(() => {
  mockDetails = DETAILS;
});

describe("the defaults of a series request", () => {
  test("are the server's own for a series that is not an anime", async () => {
    await render(sheet(false));
    await screen.findByText("seerr.quality_profile");

    expect(await sentBody()).toMatchObject({
      profileId: 1,
      rootFolder: "/tv",
      tags: [1],
    });
  });

  // The page learns that a series is an anime from its details. Sonarr's
  // settings, cached by the series opened before, are there first.
  test("turn to the anime ones when the details arrive after the server's settings", async () => {
    const view = await render(sheet(false));
    await screen.findByText("seerr.quality_profile");

    await view.rerender(sheet(true));

    expect(await sentBody()).toMatchObject({
      profileId: 2,
      rootFolder: "/anime",
      tags: [2],
    });
  });

  // As Seerr's own form does. A Sonarr with nothing set apart for anime still
  // has a profile and a folder to offer; its anime tags are simply none.
  test("stay the server's own for an anime it sets nothing apart for", async () => {
    mockDetails = {
      ...DETAILS,
      server: {
        ...SONARR,
        activeAnimeProfileId: undefined,
        activeAnimeDirectory: "",
        activeAnimeTags: [],
      },
    };
    await render(sheet(true));
    await screen.findByText("seerr.quality_profile");

    expect(await sentBody()).toMatchObject({
      profileId: 1,
      rootFolder: "/tv",
      tags: [],
    });
  });
});
