// Spec for the TV request sheet and its lists, app/(auth)/tv-request-modal and
// tv-option-modal, on real routes. It lives here rather than next to them
// because Expo Router turns every file under app/ into a route.
import { onlineManager } from "@tanstack/react-query";
import { Stack } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { Provider } from "jotai";
import { Text } from "react-native";
import TVOptionModal from "@/app/(auth)/tv-option-modal";
import TVRequestModalPage from "@/app/(auth)/tv-request-modal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { useTVRequestModal } from "@/hooks/useTVRequestModal";
import { userAtom } from "@/providers/JellyfinProvider";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  backdropCount,
  cardAround,
  listenForBack,
  openRoutes,
  preferredCards,
  pressBack,
  pressMenu,
  SignInRedirect,
} from "@/test-utils/tvModalRoutes";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { tvRequestModalAtom } from "@/utils/atoms/tvRequestModal";
import { MediaType } from "@/utils/seerr/types";
import { store } from "@/utils/store";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

// The suite stubs it: Back is pressed here, down to the navigator's handler.
jest.mock("@/hooks/useTVBackPress", () =>
  jest.requireActual("@/hooks/useTVBackPress"),
);

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
  useTVTextGrowth: () => 1,
}));

// The barrel carries every TV component, down to the players. The sheets only
// take these, which stay real.
jest.mock("@/components/tv", () => ({
  TVButton: jest.requireActual("@/components/tv/TVButton").TVButton,
  TVOptionCard: jest.requireActual("@/components/tv/TVOptionCard").TVOptionCard,
  TVOptionSelector: jest.requireActual("@/components/tv/TVOptionSelector")
    .TVOptionSelector,
}));

const mockRequestMedia = jest.fn();
const mockSeerr = {
  // May request for others, so the sheet offers the user as well.
  seerrUser: { id: 1, displayName: "Admin", permissions: 2 },
  seerrApi: {
    service: async () => [{ id: 0, name: "Radarr", isDefault: true }],
    serviceDetails: async (_type?: string, _id?: number) => ({
      server: { activeProfileId: 2, activeDirectory: "/films", activeTags: [] },
      profiles: [
        { id: 1, name: "SD" },
        { id: 2, name: "HD" },
        { id: 3, name: "UHD" },
      ],
      rootFolders: [
        { id: 1, path: "/films" },
        { id: 2, path: "/archive" },
      ],
      tags: [{ id: 7, label: "kids" }],
    }),
    user: async () => [
      { id: 1, displayName: "Admin" },
      { id: 2, displayName: "Guest" },
    ],
  },
  requestMedia: mockRequestMedia,
};
jest.mock("@/hooks/useSeerr", () => ({ useSeerr: () => mockSeerr }));

const REQUEST = "(auth)/tv-request-modal";
const LIST = "(auth)/tv-option-modal";

const PROFILE = "seerr.quality_profile";
const FOLDER = "seerr.root_folder";
const USER = "seerr.request_as";

/** Stands for the title's page, and for any other page that opens a list. */
function TitlePage() {
  const { showRequestModal } = useTVRequestModal();
  const { showOptions } = useTVOptionModal();
  return (
    <>
      <Text
        onPress={() =>
          showRequestModal({
            requestBody: { mediaId: 1, mediaType: MediaType.MOVIE },
            title: "Movie",
            id: 1,
            mediaType: MediaType.MOVIE,
            isAnime: false,
            onRequested: () => {},
          })
        }
      >
        Request
      </Text>
      <Text
        onPress={() =>
          showOptions({
            title: "Audio",
            options: ["English", "French"].map((label) => ({
              label,
              value: label,
              selected: label === "French",
            })),
            onSelect: () => {},
          })
        }
      >
        Open audio
      </Text>
    </>
  );
}

const renderApp = () =>
  renderRouter({
    _layout: () => (
      <Provider store={store}>
        <QueryWrapper>
          <SignInRedirect />
          <Stack>
            <Stack.Screen
              name={REQUEST}
              options={{ presentation: "transparentModal" }}
            />
            <Stack.Screen
              name={LIST}
              options={{ presentation: "transparentModal" }}
            />
          </Stack>
        </QueryWrapper>
      </Provider>
    ),
    index: TitlePage,
    login: () => <Text>Sign in</Text>,
    [REQUEST]: TVRequestModalPage,
    [LIST]: TVOptionModal,
  });

/** Presses a label, then waits for what it brings up. */
const press = async (label: string, brings?: string) => {
  await fireEvent.press(screen.getByText(label));
  if (brings) await screen.findByText(brings);
};

const start = async (OS: "ios" | "android") => {
  stubReactNative({ OS, isTV: true });
  store.set(userAtom, { Id: "viewer" });
  return renderApp();
};

const openRequestOn = async (OS: "ios" | "android") => {
  const app = await start(OS);
  await press("Request", PROFILE);
  expect(openRoutes(app)).toEqual(["index", REQUEST]);
  return app;
};

const send = async () => {
  await press("seerr.request_button");
  return mockRequestMedia.mock.calls.at(-1)?.[1];
};

/**
 * Makes `id` the default service on a refresh, and waits for the sheet to show
 * its profile. Service 5 names its own "HD 2"; service 0 never answers again.
 */
const refreshServiceTo = async (id: 0 | 5) => {
  const { seerrApi } = mockSeerr;
  jest.restoreAllMocks();
  const { profiles, ...rest } = await seerrApi.serviceDetails();
  jest
    .spyOn(seerrApi, "service")
    .mockResolvedValue([{ id, name: "Radarr", isDefault: true }]);
  const details = jest
    .spyOn(seerrApi, "serviceDetails")
    .mockImplementation((_type, asked) =>
      asked === 0
        ? new Promise(() => {})
        : Promise.resolve({
            ...rest,
            profiles: profiles.map((p) => ({ ...p, name: `${p.name} 2` })),
          }),
    );
  await act(async () => onlineManager.setOnline(false));
  await act(async () => onlineManager.setOnline(true));
  // Hidden while a list lies over it.
  await screen.findByText(id === 0 ? "HD" : "HD 2", {
    includeHiddenElements: true,
  });
  return details;
};

/** Drops everything but the defaults on a refresh, the service unchanged. */
const refreshWithoutExtras = async () => {
  const { seerrApi } = mockSeerr;
  const { profiles, rootFolders, ...rest } = await seerrApi.serviceDetails();
  const users = await seerrApi.user();
  jest.spyOn(seerrApi, "serviceDetails").mockResolvedValue({
    ...rest,
    profiles: [{ ...profiles[1], name: "HD renamed" }],
    rootFolders: rootFolders.slice(0, 1),
    tags: [{ id: 8, label: "family" }],
  });
  jest.spyOn(seerrApi, "user").mockResolvedValue(users.slice(0, 1));
  await act(async () => onlineManager.setOnline(false));
  await act(async () => onlineManager.setOnline(true));
  await screen.findByText("HD renamed", { includeHiddenElements: true });
};

afterEach(() => {
  jest.restoreAllMocks();
  store.set(tvRequestModalAtom, null);
  store.set(tvOptionModalAtom, null);
});

// tvOS hands Menu to the top screen, never to JavaScript: a list drawn inside
// the request's own route closed the whole request with it, and never took
// the focus from the rows behind it.
describe("the request sheet on Apple TV", () => {
  test.each([
    [PROFILE, "UHD"],
    [FOLDER, "/archive"],
    [USER, "Guest"],
  ])(
    "Menu leaves the %s list first, back on its row, then the request",
    async (row, option) => {
      const app = await openRequestOn("ios");
      await press(row, option);
      expect(openRoutes(app)).toEqual(["index", REQUEST, LIST]);

      await pressMenu();
      expect(openRoutes(app)).toEqual(["index", REQUEST]);
      expect(screen.queryByText(option)).toBeNull();
      expect(preferredCards()).toEqual([row]);
      expect(store.get(tvRequestModalAtom)).not.toBeNull();

      await pressMenu();
      expect(openRoutes(app)).toEqual(["index"]);
      expect(store.get(tvRequestModalAtom)).toBeNull();
    },
  );

  test("the picks come back to the request and leave with it", async () => {
    const app = await openRequestOn("ios");
    await press(PROFILE, "UHD");
    await press("UHD");
    expect(openRoutes(app)).toEqual(["index", REQUEST]);
    expect(screen.getByText("UHD")).toBeTruthy();

    await press(FOLDER, "/archive");
    await press("/archive");
    expect(preferredCards()).toEqual([FOLDER]);

    // A list left with Menu changes nothing that was picked.
    await press(PROFILE, "SD");
    await pressMenu();

    expect(await send()).toMatchObject({
      mediaId: 1,
      profileId: 3,
      rootFolder: "/archive",
    });
  });

  // Two routes, one backdrop: a second one darkened the page again.
  test("an open list does not dim the page twice", async () => {
    await openRequestOn("ios");
    expect(backdropCount()).toBe(1);

    await press(PROFILE, "UHD");
    expect(backdropCount()).toBe(1);
  });

  // The answer closes the top route: a list opened meanwhile would have been
  // the one to go, and the request would have stayed up, spent.
  test("no list opens over a request that is on its way", async () => {
    let answer = () => {};
    mockRequestMedia.mockImplementationOnce(
      (_title, _body, onSuccess: () => void) =>
        new Promise<void>((resolve) => {
          answer = () => {
            onSuccess();
            resolve();
          };
        }),
    );
    const app = await openRequestOn("ios");
    // Not fireEvent: it waits for what the press starts, here until the answer.
    await act(async () => {
      cardAround("seerr.request_button").props.onClick({ eventType: "select" });
    });
    expect(mockRequestMedia).toHaveBeenCalledTimes(1);
    await press(PROFILE);
    expect(openRoutes(app)).toEqual(["index", REQUEST]);

    await act(async () => answer());
    expect(openRoutes(app)).toEqual(["index"]);
  });

  // Seerr's default service can change under the sheet, on a refresh: a profile
  // of the first one means nothing to the second.
  test.each(["before", "after"])(
    "a profile picked %s a refresh changed the service is not sent to the new one",
    async (when) => {
      await openRequestOn("ios");
      await press(PROFILE, "UHD");
      if (when === "before") await press("UHD");

      await refreshServiceTo(5);

      if (when === "after") await press("UHD");
      expect(await send()).toMatchObject({ serverId: 5, profileId: 2 });

      await press(FOLDER, "/archive");
      await press("/archive");
      expect(await send()).toMatchObject({
        serverId: 5,
        profileId: 2,
        rootFolder: "/archive",
      });
    },
  );

  test("a tag picked on the first service does not count on the new one", async () => {
    await openRequestOn("ios");
    await press("kids");
    expect(await send()).toMatchObject({ serverId: 0, tags: [7] });

    await refreshServiceTo(5);
    expect(await send()).toMatchObject({ serverId: 5, tags: [] });
    await press("kids");
    expect(await send()).toMatchObject({ serverId: 5, tags: [7] });
  });

  // The open list still offers what a refresh removed: the row fell back to the
  // default while the request left with the removed entry.
  test.each([
    [PROFILE, "UHD", expect.objectContaining({ profileId: 2 })],
    [FOLDER, "/archive", expect.objectContaining({ rootFolder: "/films" })],
    [USER, "Guest", expect.not.objectContaining({ userId: 2 })],
  ])(
    "a %s removed while its list is open is not sent",
    async (row, option, sent) => {
      await openRequestOn("ios");
      await press(row, option);
      await refreshWithoutExtras();
      await press(option);

      expect(screen.queryByText(option)).toBeNull();
      expect(await send()).toEqual(sent);
    },
  );

  test("a picked tag the service no longer has is not sent", async () => {
    await openRequestOn("ios");
    await press("kids");
    await refreshWithoutExtras();
    expect(await send()).toMatchObject({ tags: [] });

    await press("family");
    expect(await send()).toMatchObject({ tags: [8] });
  });

  // Back on the first service while its details are still being read again, the
  // query is not run a second time: the sheet kept naming the other service.
  test("a pick made once the first service is the default again leaves with it", async () => {
    await openRequestOn("ios");
    await press(USER, "Guest");
    await press("Guest");

    await refreshServiceTo(5);
    const details = await refreshServiceTo(0);
    expect(details).not.toHaveBeenCalledWith("radarr", 0);
    expect(await send()).toMatchObject({ serverId: 0, profileId: 2 });

    await press(PROFILE, "UHD");
    await press("UHD");
    expect(await send()).toMatchObject({
      serverId: 0,
      profileId: 3,
      userId: 2,
    });
  });

  // The redirect replaces the top route only: the request stayed in the stack
  // under the sign-in page.
  test("the session ending over an open list takes the request away too", async () => {
    const app = await openRequestOn("ios");
    await press(PROFILE, "UHD");
    expect(openRoutes(app)).toEqual(["index", REQUEST, LIST]);

    await act(async () => store.set(userAtom, null));

    expect(openRoutes(app)).toEqual(["index", "login"]);
    expect(store.get(tvRequestModalAtom)).toBeNull();
  });
});

describe("a list opened from a page", () => {
  // tvOS ignores a card asking for the focus in a modal route and takes the
  // first one it can: the list opened on its first option instead.
  test("only the current pick can take the focus on Apple TV, until it has it", async () => {
    await start("ios");
    await press("Open audio", "French");

    const canFocus = () =>
      ["English", "French"].filter(
        (label) => cardAround(label).props.focusable !== false,
      );
    expect(canFocus()).toEqual(["French"]);

    await fireEvent(cardAround("French"), "focus");
    expect(canFocus()).toEqual(["English", "French"]);
  });

  test("dims the page itself, and leaves it alone when the session ends", async () => {
    const app = await start("ios");
    await press("Open audio", "French");
    expect(backdropCount()).toBe(1);

    await act(async () => store.set(userAtom, null));
    expect(openRoutes(app)).toEqual(["index", "login"]);
  });
});

// Back reaches JavaScript there, and a closed modal route leaves nothing
// focused: the lists stay inside the sheet.
test("on Android TV a list opens inside the request and its pick is kept", async () => {
  const app = await openRequestOn("android");
  await press(PROFILE, "UHD");
  expect(openRoutes(app)).toEqual(["index", REQUEST]);

  await press("UHD");
  await waitFor(() => expect(screen.queryByText("SD")).toBeNull());
  expect(await send()).toMatchObject({ profileId: 3 });
});

// Nothing in the sheet listened to Back, so the navigator took the whole
// request away, list and picks with it.
test.each([
  [PROFILE, "UHD"],
  [FOLDER, "/archive"],
  [USER, "Guest"],
])(
  "on Android TV, Back leaves the %s list first, back on its row, then the request",
  async (row, option) => {
    listenForBack();
    const app = await openRequestOn("android");
    await press(row, option);

    await pressBack();
    expect(openRoutes(app)).toEqual(["index", REQUEST]);
    expect(screen.queryByText(option)).toBeNull();
    expect(preferredCards()).toEqual([row]);

    await pressBack();
    expect(openRoutes(app)).toEqual(["index"]);
    expect(store.get(tvRequestModalAtom)).toBeNull();
  },
);
