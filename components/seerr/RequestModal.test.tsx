import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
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

// Another Sonarr, whose profile 2 is not the first one's.
const OTHER_DETAILS = {
  server: { ...SONARR, id: 5, activeDirectory: "/shows", activeTags: [] },
  profiles: [
    { id: 1, name: "SD" },
    { id: 2, name: "UHD" },
  ],
  rootFolders: [
    { id: 1, path: "/shows", freeSpace: 0 },
    { id: 2, path: "/archive", freeSpace: 0 },
  ],
  tags: [{ id: 2, label: "kids" }],
};
const USERS = [
  { id: 1, displayName: "Requester" },
  { id: 2, displayName: "Guest" },
];

// What Seerr answers now: its default server, and its users.
let mockDetails: Omit<typeof DETAILS, "server"> & {
  server: Partial<typeof SONARR>;
} = DETAILS;
let mockUsers = USERS;
let mockListsStatus = 200;
const mockRequestMedia = jest.fn();
const mockUseSeerr = makeUseSeerr(
  makeSeerrApi(({ url }) => {
    if (url?.endsWith("/service/sonarr")) return { data: [mockDetails.server] };
    if (url?.endsWith(`/service/sonarr/${mockDetails.server.id}`)) {
      return { status: mockListsStatus, data: mockDetails };
    }
    if (url?.includes("/user")) {
      return { status: mockListsStatus, data: { results: mockUsers } };
    }
    return undefined;
  }),
);
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => ({ ...mockUseSeerr(), requestMedia: mockRequestMedia }),
}));

let queryClient: QueryClient;
const CacheHandle = () => {
  queryClient = useQueryClient();
  return null;
};

// A title opened from another leaves the first one's page, and its sheet,
// mounted under its own.
const sheet = (isAnime: boolean, ids = [37854]) => (
  <QueryWrapper>
    <CacheHandle />
    <GlobalModalProvider>
      {ids.map((id) => (
        <RequestModal
          key={id}
          id={id}
          title='One Piece'
          type={MediaType.TV}
          isAnime={isAnime}
          requestBody={{ mediaId: id, mediaType: MediaType.TV, seasons: [1] }}
        />
      ))}
    </GlobalModalProvider>
  </QueryWrapper>
);

const sentBody = async (page = 0) => {
  await fireEvent.press(screen.getAllByText("seerr.request_button")[page]);
  return mockRequestMedia.mock.lastCall?.[1];
};

beforeEach(() => {
  mockDetails = DETAILS;
  mockUsers = USERS;
  mockListsStatus = 200;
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

// Sonarr can be slow to answer, or down: the request still leaves, and an empty
// list would have Seerr drop its own default tags.
test("a request sent without the server's details leaves the tags to Seerr", async () => {
  mockListsStatus = 503;
  await render(sheet(false));

  await waitFor(async () =>
    expect(await sentBody()).toMatchObject({ serverId: 0 }),
  );
  expect((await sentBody()).tags).toBeUndefined();
});

// Seerr's settings can change while a title's page is up. It reads them again
// when another title is opened from it, or when the network comes back.
describe("the picks of a request once Seerr's settings changed", () => {
  const pick = (option: string) =>
    fireEvent.press(screen.getAllByText(option)[0]);

  const openSheet = async (picks: string[] = []) => {
    const view = await render(sheet(false));
    await screen.findByText("seerr.quality_profile");
    await screen.findByText("Guest");
    for (const option of picks) await pick(option);
    return view;
  };

  test.each([
    ["profile", "Remux anime", { profileId: 1 }],
    ["folder", "/anime (0 Bytes)", { rootFolder: "/tv" }],
    ["tag", "anime", { tags: [1] }],
    ["user", "Guest", { userId: undefined }],
  ])("a picked %s that is gone is not sent", async (_kind, option, sent) => {
    const view = await openSheet([option]);

    mockDetails = {
      ...DETAILS,
      profiles: DETAILS.profiles.slice(0, 1),
      rootFolders: DETAILS.rootFolders.slice(0, 1),
      tags: DETAILS.tags.slice(0, 1),
    };
    mockUsers = USERS.slice(0, 1);
    await view.rerender(sheet(false, [37854, 1429]));
    await waitFor(() => expect(screen.queryByText(option)).toBeNull());

    const body = await sentBody();
    expect({ userId: body.userId, ...body }).toMatchObject(sent);
  });

  test("those still offered are kept", async () => {
    const view = await openSheet(["Remux anime", "/anime (0 Bytes)", "Guest"]);

    mockDetails = { ...DETAILS, tags: [] };
    await view.rerender(sheet(false, [37854, 1429]));
    await waitFor(() => expect(screen.queryByText("series")).toBeNull());

    expect(await sentBody()).toMatchObject({
      serverId: 0,
      profileId: 2,
      rootFolder: "/anime",
      userId: 2,
    });
  });

  test("a new default server gets its own defaults, then what is picked on it", async () => {
    const view = await openSheet(["Remux anime", "/anime (0 Bytes)", "anime"]);

    mockDetails = OTHER_DETAILS;
    await view.rerender(sheet(false, [37854, 1429]));
    await screen.findAllByText("/shows (0 Bytes)");
    expect(await sentBody()).toMatchObject({
      serverId: 5,
      profileId: 1,
      rootFolder: "/shows",
      tags: [],
    });

    await pick("UHD");
    await pick("kids");
    expect(await sentBody()).toMatchObject({
      serverId: 5,
      profileId: 2,
      rootFolder: "/shows",
      tags: [2],
    });
  });

  // Only one of the two pages runs the read of the new server's details, and
  // the other went on naming the server before.
  test("a page opened from another names the server its defaults come from", async () => {
    const view = await openSheet();

    mockDetails = OTHER_DETAILS;
    await view.rerender(sheet(false, [37854, 1429]));
    await waitFor(() => expect(screen.queryByText("/tv (0 Bytes)")).toBeNull());
    await screen.findAllByText("/shows (0 Bytes)");

    for (const page of [0, 1]) {
      expect(await sentBody(page)).toMatchObject({
        serverId: 5,
        rootFolder: "/shows",
      });
    }
  });

  // Signing out of Seerr and in again empties the cache under the page. A list
  // not read yet says nothing of a pick: dropped, the request was the caller's
  // own, and asked for no tag.
  test("those made before stay until the lists are read again", async () => {
    const view = await openSheet(["Remux anime", "anime", "Guest"]);

    mockListsStatus = 503;
    await act(async () => queryClient.removeQueries());
    await view.rerender(sheet(false));
    await waitFor(() => expect(screen.queryByText("Guest")).toBeNull());

    await waitFor(async () =>
      expect(await sentBody()).toMatchObject({ serverId: 0 }),
    );
    expect(await sentBody()).toMatchObject({
      profileId: 2,
      tags: [1, 2],
      userId: 2,
    });
  });
});
