import * as Notifications from "expo-notifications";
import { Stack, Tabs, usePreventRemove } from "expo-router";
import { useNavigation } from "expo-router/react-navigation";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useState } from "react";
import { Platform, Text } from "react-native";
import { PLAYER_PAGE_LEAVE_WAIT_MS } from "@/constants/Playback";
import useRouter from "@/hooks/useAppRouter";
import { useNotificationRegistration } from "@/hooks/useNotificationRegistration";
import { redirectSystemPath } from "@/utils/nativeIntent";
import {
  announcePageFromOutside,
  onPageFromOutside,
} from "@/utils/pageFromOutside";

// The real router, the real notification hook and the real link hook. Only the
// player page is a stand-in: it takes itself out the way the page does, whose
// own registration is in utils/directPlayer/directPlayerPage.test.tsx.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/utils/background-tasks", () => ({
  registerBackgroundFetchAsyncSessions: async () => {},
  unregisterBackgroundFetchAsyncSessions: async () => {},
}));
jest.mock("expo-device", () => ({ isDevice: false }));

type UrlListener = (event: { url: string }) => Promise<void> | void;
let urlListeners: UrlListener[] = [];

type RouteState = {
  name: string;
  params?: object;
  state?: { index?: number; routes: RouteState[] };
};

/** What the player did, in order. */
let film: string[] = [];
let inPictureInPicture = false;
let staysUp = false;

function Player() {
  const navigation = useNavigation();
  useEffect(() => {
    film.push("opened");
    return () => {
      film.push("gone");
    };
  }, []);
  useEffect(
    () =>
      onPageFromOutside(() => navigation.isFocused() && !inPictureInPicture),
    [navigation],
  );
  const [leaving, setLeaving] = useState(false);
  usePreventRemove(!leaving, ({ repeat }) => {
    if (staysUp) return;
    film.push("stopped");
    setLeaving(true);
    repeat();
  });
  return <Text>The film</Text>;
}

let playFromPage = () => {};
function ItemPage() {
  const router = useRouter();
  playFromPage = () => router.push("/player/direct-player?itemId=a" as never);
  return <Text>An item</Text>;
}

let goBack = () => {};
function Root() {
  const router = useRouter();
  goBack = () => router.back();
  useNotificationRegistration();
  return null;
}

const renderApp = () =>
  renderRouter({
    "+native-intent": { redirectSystemPath },
    _layout: {
      unstable_settings: { anchor: "(auth)/(tabs)" },
      default: () => (
        <>
          <Stack>
            <Stack.Screen name='(auth)/(tabs)' />
            <Stack.Screen name='(auth)/player' />
          </Stack>
          <Root />
        </>
      ),
    },
    "(auth)/(tabs)/_layout": {
      unstable_settings: { anchor: "(home)" },
      default: () => (
        <Tabs backBehavior='initialRoute'>
          <Tabs.Screen name='(home)' />
          <Tabs.Screen name='(libraries)' />
          <Tabs.Screen name='index' />
        </Tabs>
      ),
    },
    "(auth)/(tabs)/index": () => null,
    "(auth)/(tabs)/(home)/_layout": () => <Stack />,
    "(auth)/(tabs)/(home)/index": () => <Text>Home</Text>,
    "(auth)/(tabs)/(libraries)/_layout": () => <Stack />,
    "(auth)/(tabs)/(libraries)/libraries": () => <Text>Libraries</Text>,
    "(auth)/(tabs)/(home,libraries)/items/page": ItemPage,
    "(auth)/player/_layout": () => <Stack />,
    "(auth)/player/direct-player": Player,
  } as never);

let app: Awaited<ReturnType<typeof renderApp>>;

/** The page in front, with its params. */
const front = () => {
  let routes = app.getRouterState() as RouteState["state"];
  let page: RouteState | undefined;
  while (routes) {
    page = routes.routes[routes.index ?? routes.routes.length - 1];
    routes = page.state;
  }
  return { name: page?.name, params: page?.params };
};
const item = (id: string, more = {}) => ({
  name: "items/page",
  params: { id, ...more },
});
const FILM = { name: "direct-player", params: { itemId: "a" } };

const openLink = async (url: string) => {
  await act(async () => {
    await urlListeners.at(-1)?.({ url });
  });
  await act(async () => {});
};

/** Several ids: all tapped before the router has moved. */
const tapNotifications = async (
  ids: string[],
  actionIdentifier: string = Notifications.DEFAULT_ACTION_IDENTIFIER,
) => {
  const onResponse = jest
    .mocked(Notifications.addNotificationResponseReceivedListener)
    .mock.calls.at(-1)?.[0];
  await act(async () => {
    for (const id of ids) {
      onResponse?.({
        actionIdentifier,
        notification: {
          request: { content: { title: "New", data: { type: "movie", id } } },
        },
      } as never);
    }
  });
  await act(async () => {});
};
const tapNotification = (id: string, actionIdentifier?: string) =>
  tapNotifications([id], actionIdentifier);

/** The film of item A, playing over its page. */
const playOverItemA = async (query = "") => {
  app = await renderApp();
  await openLink(`streamyfin://items/page?id=a${query}`);
  await act(async () => playFromPage());
  expect(front()).toEqual(FILM);
  expect(film).toEqual(["opened"]);
};

beforeEach(() => {
  film = [];
  inPictureInPicture = false;
  staysUp = false;
  urlListeners = [];
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest
    .spyOn(
      jest.requireMock("expo-linking") as { addEventListener: () => unknown },
      "addEventListener",
    )
    .mockImplementation(((_type: string, listener: UrlListener) => {
      urlListeners.push(listener);
      return { remove: () => {} };
    }) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("a notification tapped over the Classic player", () => {
  test("stops the film once and puts its page in front", async () => {
    await playOverItemA();
    await tapNotification("b");

    expect(film).toEqual(["opened", "stopped", "gone"]);
    expect(front()).toEqual(item("b"));
    expect(screen.queryByText("The film")).toBeNull();
  });

  test("goes back to the page the film was played from", async () => {
    await playOverItemA();
    await tapNotification("b");
    await act(async () => goBack());

    expect(front()).toEqual(item("a"));
  });

  test("goes back to an offline page still offline", async () => {
    await playOverItemA("&offline=true");
    await tapNotification("b");
    await act(async () => goBack());

    expect(front()).toEqual(item("a", { offline: "true" }));
  });

  test("leaves the film playing in picture in picture", async () => {
    await playOverItemA();
    inPictureInPicture = true;
    await tapNotification("b");

    expect(film).toEqual(["opened"]);
    expect(front()).toEqual(item("b"));
  });

  test("does nothing for one of its buttons", async () => {
    await playOverItemA();
    await tapNotification("b", "mark-as-played");

    expect(film).toEqual(["opened"]);
    expect(front()).toEqual(FILM);
  });

  test("stops the film once for two taps", async () => {
    await playOverItemA();
    await tapNotification("b");
    await tapNotification("c");

    expect(film).toEqual(["opened", "stopped", "gone"]);
    expect(front()).toEqual(item("c"));
  });

  test("opens the last page tapped while the player was leaving", async () => {
    await playOverItemA();
    await tapNotifications(["b", "c"]);

    expect(film.filter((step) => step === "gone")).toHaveLength(1);
    expect(front()).toEqual(item("c"));

    await act(async () => goBack());
    expect(front()).toEqual(item("a"));
  });

  // The page must open whatever happens to the player: a tap that does nothing
  // is worse than a page opened over the film.
  test("opens its page after a while when the player does not leave", async () => {
    await playOverItemA();
    staysUp = true;
    await tapNotification("b");
    expect(front()).toEqual(FILM);

    await act(async () => {
      jest.advanceTimersByTime(PLAYER_PAGE_LEAVE_WAIT_MS);
    });
    expect(front()).toEqual(item("b"));
  });
});

test("a notification with no film opens its page at once", async () => {
  app = await renderApp();
  await tapNotification("b");

  expect(front()).toEqual(item("b"));
});

describe("a link opened over the Classic player", () => {
  test("stops the film once and puts its page in front", async () => {
    await playOverItemA();
    await openLink("streamyfin://items/page?id=b");

    expect(film).toEqual(["opened", "stopped", "gone"]);
    expect(front()).toEqual(item("b"));
  });

  test("stops the film once for two links", async () => {
    await playOverItemA();
    await openLink("streamyfin://items/page?id=b");
    await openLink("streamyfin://items/page?id=c");

    expect(film).toEqual(["opened", "stopped", "gone"]);
    expect(front()).toEqual(item("c"));
  });

  test("leaves the film alone for the music notification's", async () => {
    await playOverItemA();
    await openLink("trackplayer://notification.click");

    expect(film).toEqual(["opened"]);
    expect(front()).toEqual(FILM);
  });
});

describe("which links are announced to the players", () => {
  const announced = (path: string, initial = false) => {
    const player = jest.fn(() => false);
    const forget = onPageFromOutside(player);
    redirectSystemPath({ path, initial });
    forget();
    return player.mock.calls.length;
  };

  test("a link to a page is, once", () => {
    expect(announced("streamyfin://items/page?id=b")).toBe(1);
  });

  test.each(["streamyfin://", "trackplayer://notification.click"])(
    "%s is not: it opens no page",
    (path) => {
      expect(announced(path)).toBe(0);
    },
  );

  test("the link that starts the app is not", () => {
    expect(announced("streamyfin://items/page?id=b", true)).toBe(0);
  });

  test("none is on TV", () => {
    const wasTV = Platform.isTV;
    Object.defineProperty(Platform, "isTV", {
      value: true,
      configurable: true,
    });
    try {
      expect(announced("streamyfin://topshelf/item?id=b")).toBe(0);
    } finally {
      Object.defineProperty(Platform, "isTV", {
        value: wasTV,
        configurable: true,
      });
    }
  });
});

test("a player that is gone is not asked", () => {
  const player = jest.fn(() => true);
  onPageFromOutside(player)();

  expect(announcePageFromOutside()).toBeNull();
  expect(player).not.toHaveBeenCalled();
});
