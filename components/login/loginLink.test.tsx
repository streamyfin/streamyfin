// Login links on the phone's and the TV's login screens, with the real
// provider: a double of it cannot show which server a sign-in is sent to.
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { atom, Provider as JotaiProvider, useAtomValue } from "jotai";
import { useState } from "react";
import { Alert, Text } from "react-native";
import { JellyfinProvider, useJellyfin } from "@/providers/JellyfinProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import type { CustomHeader } from "@/utils/customHeaders";
import {
  checkJellyfinServer,
  HeaderNotSentError,
} from "@/utils/jellyfin/checkServer";
import { store } from "@/utils/store";
import { Login } from "./Login";
import { TVLogin } from "./TVLogin";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/utils/atoms/settings", () => {
  const settingsModule = jest
    .requireActual("@/test-utils/settings")
    .makeSettingsModule();
  const handles = {
    setPluginSettings: () => {},
    forgetPluginSignIns: () => {},
    refreshStreamyfinPluginSettings: async () => undefined,
  };
  return {
    ...settingsModule,
    useSettings: () => ({ ...settingsModule.useSettings(), ...handles }),
  };
});
// The keys, and the header a sentence names.
jest.mock("i18next", () => ({
  t: (key: string, params?: { name?: string }) =>
    key === "custom_headers.not_sent" ? `${key}: ${params?.name}` : key,
}));
jest.mock("@/hooks/useSeerr", () => {
  const seerr = {
    clearAllSeerrData: async () => {},
    seerrUser: undefined,
    setSeerrUser: () => {},
  };
  return { SeerrApi: class {}, useSeerr: () => seerr };
});
jest.mock("@/utils/tvDiscovery/sync", () => ({
  clearTVDiscoverySafely: () => {},
}));
jest.mock("@/components/login/QuickConnectCodeModal", () => ({
  QuickConnectCodeModal: () => null,
}));
jest.mock("@/components/Button", () => ({ Button: () => null }));
jest.mock("@/components/common/Input", () => ({ Input: () => null }));
jest.mock("@/components/JellyfinServerDiscovery", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/PreviousServersList", () => ({
  PreviousServersList: () => null,
}));
jest.mock("@/components/settings/CustomHeaderSheet", () => ({
  CustomHeaderSheet: () => null,
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: (sheet: HeaderSheet) => {
      mockSheet.open = sheet;
    },
    hideModal: mockSheet.hide,
    isVisible: mockSheet.open !== undefined,
  }),
}));
jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock("expo-web-browser", () => ({ dismissBrowser: async () => {} }));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({}),
}));
jest.mock("@/components/login/TVAddServerForm", () => ({
  TVAddServerForm: (props: AddServerFormProps) => MockAddServerForm(props),
}));
jest.mock("@/components/login/TVAddUserForm", () => ({
  TVAddUserForm: (props: AddUserFormProps) => MockAddUserForm(props),
}));
jest.mock("@/components/login/TVServerSelectionScreen", () => ({
  TVServerSelectionScreen: () => null,
}));
jest.mock("@/components/login/TVUserSelectionScreen", () => ({
  TVUserSelectionScreen: () => null,
}));
jest.mock("@/components/login/TVQRCodeDisplay", () => ({
  TVQRCodeDisplay: () => null,
}));
jest.mock("@/components/login/TVSaveAccountModal", () => ({
  TVSaveAccountModal: (props: { visible: boolean }) => MockSaveModal(props),
}));
jest.mock("@/components/login/TVPINEntryModal", () => ({
  TVPINEntryModal: () => null,
}));
jest.mock("@/components/login/TVPasswordEntryModal", () => ({
  TVPasswordEntryModal: () => null,
}));
jest.mock("@/utils/jellyfin/checkServer", () => ({
  ...jest.requireActual("@/utils/jellyfin/checkServer"),
  checkJellyfinServer: jest.fn(),
}));

type HeaderSheet = React.ReactElement<{
  onChange: (headers: CustomHeader[]) => void;
}>;
const mockSheet: { open?: HeaderSheet; hide: jest.Mock } = {
  hide: jest.fn(() => {
    mockSheet.open = undefined;
  }),
};
type AddServerFormProps = { initialServerURL?: string; onBack: () => void };
// Reads its address once, as the real form does; a press edits it.
const MockAddServerForm = (props: AddServerFormProps) => {
  const [address, setAddress] = useState(props.initialServerURL);
  return (
    <>
      <Text onPress={() => setAddress("edited.example.com")}>
        {`address: ${address}`}
      </Text>
      <Text onPress={props.onBack}>leave the form</Text>
    </>
  );
};
type AddUserFormProps = {
  onLogin: (username: string, password: string, save: boolean) => void;
};
const MockAddUserForm = ({ onLogin }: AddUserFormProps) => (
  <Text onPress={() => onLogin("bob", "hunter2", true)}>sign in and save</Text>
);
const MockSaveModal = ({ visible }: { visible: boolean }) =>
  visible ? <Text>protect the account</Text> : null;

type Params = Record<string, string | undefined>;
type Route = { key: string; name: string; params?: Params; path?: string };
// The login route as Expo Router holds it: a link sets its params and its path.
const routeAtom = atom<Route>({ key: "login-1", name: "login" });
const mockRoute = {
  getState: () => ({ index: 0, routes: [store.get(routeAtom)] }),
  reset: (state: { routes: Route[] }) => store.set(routeAtom, state.routes[0]),
  useParams: () => useAtomValue(routeAtom, { store }).params ?? {},
};
jest.mock("expo-router", () => {
  const { expoRouterModule } = jest.requireActual("@/test-utils/expoRouter");
  const navigation = {
    ...expoRouterModule.useNavigation(),
    getState: () => mockRoute.getState(),
    reset: (state: { routes: Route[] }) => mockRoute.reset(state),
  };
  return {
    ...expoRouterModule,
    useNavigation: () => navigation,
    useLocalSearchParams: () => mockRoute.useParams(),
  };
});

const CREDENTIALS = { username: "alice", password: "secret" };
const checkServer = jest.mocked(checkJellyfinServer);
const alert = jest.spyOn(Alert, "alert");
let server: MockAdapter;
const signIns = () =>
  server.history.post
    .map((request) => request.url)
    .filter((url) => url?.endsWith("/Users/AuthenticateByName"));
const selectedServer = () => store.get(apiAtom)?.basePath;

const setLink = (params: Record<string, string>) =>
  store.set(routeAtom, (route) => ({
    ...route,
    params,
    path: `/login?${new URLSearchParams(params)}`,
  }));
const openLink = (params: Record<string, string>) =>
  act(async () => setLink(params));

const renderLogin = async (
  Screen: React.FC,
  /** Awaited before the provider's setServer resolves. */
  onServerSet?: () => Promise<void> | undefined,
) => {
  let provider: ReturnType<typeof useJellyfin> | undefined;
  const Probe = () => {
    provider = useJellyfin();
    return null;
  };
  const client = new QueryClient({
    defaultOptions: { mutations: { gcTime: Number.POSITIVE_INFINITY } },
    mutationCache: new MutationCache({
      // Leaving a server is a mutation too, with nothing passed to it.
      onSuccess: (_data, server) => (server ? onServerSet?.() : undefined),
    }),
  });
  await render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={client}>
        <JellyfinProvider>
          <Screen />
          <Probe />
        </JellyfinProvider>
      </QueryClientProvider>
    </JotaiProvider>,
  );
  return {
    changeServer: () => act(async () => provider?.removeServer()),
    selectServer: (address: string) =>
      act(async () => provider?.setServer({ address })),
  };
};

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
  store.set(routeAtom, { key: "login-1", name: "login" });
  store.set(apiAtom, null);
  store.set(userAtom, null);
  alert.mockImplementation(() => {});
  // Every server answers, over https.
  checkServer.mockImplementation(async (address) => ({
    url: `https://${address}`,
    name: address,
  }));
  server = new MockAdapter(axios);
  server.onPost(/AuthenticateByName/).reply(401);
});

afterEach(() => {
  server.restore();
});

afterAll(() => {
  alert.mockRestore();
});

describe.each([
  ["phone", Login],
  ["TV", TVLogin],
])("a login link on the %s", (_device, Screen) => {
  test.each(["server", "apiUrl"])(
    "connects to the server %s names, and signs in on it",
    async (name) => {
      setLink({ [name]: "first.example.com", ...CREDENTIALS });
      await renderLogin(Screen);

      expect(selectedServer()).toBe("https://first.example.com");
      expect(signIns()).toEqual([
        "https://first.example.com/Users/AuthenticateByName",
      ]);
    },
  );

  // A gateway refuses the app without it, and the address is not to blame.
  test("says which saved header the server went without", async () => {
    checkServer.mockRejectedValue(new HeaderNotSentError("X-Gateway"));
    await renderLogin(Screen);
    await openLink({ server: "gateway.example.com" });

    expect(alert.mock.calls).toEqual([
      ["login.connection_failed", "custom_headers.not_sent: X-Gateway"],
    ]);
    expect(selectedServer()).toBeUndefined();
  });

  test("says so when the server refuses its credentials", async () => {
    await renderLogin(Screen);
    await openLink({ server: "first.example.com", ...CREDENTIALS });

    expect(alert).toHaveBeenCalledWith(
      "login.connection_failed",
      "login.invalid_username_or_password",
    );
  });

  // Whoever blocks https on the network could otherwise read the password.
  test("sends no credentials by itself to a server that fell back to http", async () => {
    checkServer.mockImplementation(async (address) => ({
      url: `http://${address.replace("http://", "")}`,
      name: address,
    }));
    await renderLogin(Screen);
    await openLink({ server: "first.example.com", ...CREDENTIALS });
    expect(selectedServer()).toBe("http://first.example.com");
    expect(signIns()).toEqual([]);

    // Asked for by the link itself, http is fine.
    await openLink({ server: "http://lan.example.com", ...CREDENTIALS });
    expect(signIns()).toEqual([
      "http://lan.example.com/Users/AuthenticateByName",
    ]);
  });

  // A hop on the way may have been http, whatever the last one is.
  test("sends no credentials by itself to a server that redirects", async () => {
    checkServer.mockImplementation(async (address) => ({
      url: address,
      name: address,
      redirected: true,
    }));
    await renderLogin(Screen);
    await openLink({ server: "https://first.example.com", ...CREDENTIALS });
    expect(selectedServer()).toBe("https://first.example.com");
    expect(signIns()).toEqual([]);

    // Nothing to keep off http when the link asks for it, as with a proxy
    // that takes http://… to https.
    await openLink({ server: "http://second.example.com", ...CREDENTIALS });
    expect(signIns()).toEqual([
      "http://second.example.com/Users/AuthenticateByName",
    ]);
  });

  // The check itself is the real one here: which address it picks matters.
  describe("to an address under /emby", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = realFetch;
    });
    /** A Jellyfin server at each address, 404 anywhere else. */
    const serve = (servers: Record<string, string>) => {
      checkServer.mockImplementation(
        jest.requireActual("@/utils/jellyfin/checkServer").checkJellyfinServer,
      );
      globalThis.fetch = (async (url: string) => {
        const id = servers[url.replace("/System/Info/Public", "")];
        return {
          ok: id !== undefined,
          status: id === undefined ? 404 : 200,
          url,
          json: async () => ({
            Id: id,
            Version: "10.11.0",
            ProductName: "Jellyfin Server",
          }),
        };
      }) as unknown as typeof fetch;
    };
    const link = { server: "https://host.example/emby", ...CREDENTIALS };

    test("signs in there, not on another server at the root", async () => {
      serve({
        "https://host.example": "root",
        "https://host.example/emby": "typed",
      });
      await renderLogin(Screen);
      await openLink(link);

      expect(selectedServer()).toBe("https://host.example/emby");
      expect(signIns()).toEqual([
        "https://host.example/emby/Users/AuthenticateByName",
      ]);
    });

    // Jellyfin 12, or another server while the one meant is down.
    test("connects to the root when only it answers, and sends it nothing", async () => {
      serve({ "https://host.example": "root" });
      await renderLogin(Screen);
      await openLink(link);

      expect(selectedServer()).toBe("https://host.example");
      expect(signIns()).toEqual([]);
    });
  });

  test("never sends its credentials to the server selected before it", async () => {
    await renderLogin(Screen);
    await openLink({ server: "first.example.com" });
    await openLink({ server: "second.example.com", ...CREDENTIALS });

    expect(signIns()).toEqual([
      "https://second.example.com/Users/AuthenticateByName",
    ]);
  });

  // That server's sign-in form would take what the user types for the link's.
  test("leaves the server selected before it while it checks its own", async () => {
    await renderLogin(Screen);
    await openLink({ server: "first.example.com" });
    checkServer.mockImplementation(() => new Promise(() => {}));
    await openLink({ server: "slow.example.com" });

    expect(selectedServer()).toBeUndefined();
  });

  // The user turns their Wi-Fi back on and taps the same link again.
  test("tries again when opened again after a failure", async () => {
    checkServer.mockResolvedValueOnce(undefined);
    await renderLogin(Screen);
    await openLink({ server: "first.example.com" });
    expect(selectedServer()).toBeUndefined();

    await openLink({ server: "first.example.com" });
    expect(selectedServer()).toBe("https://first.example.com");
  });

  test("connects again when opened again after Change server", async () => {
    const { changeServer } = await renderLogin(Screen);
    await openLink({ server: "first.example.com" });
    await changeServer();
    expect(selectedServer()).toBeUndefined();

    await openLink({ server: "first.example.com" });
    expect(selectedServer()).toBe("https://first.example.com");
  });

  test("counts over an earlier link whose server answers later", async () => {
    let answer: () => void = () => {};
    checkServer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ url: "https://slow.example.com", name: "" });
        }),
    );
    await renderLogin(Screen);
    await openLink({ server: "slow.example.com" });
    await openLink({ server: "second.example.com" });
    await act(async () => answer());

    expect(selectedServer()).toBe("https://second.example.com");
  });

  // Its credentials would wait for that server, and go out by themselves the
  // day the user picks it.
  test("drops the credentials of an earlier link still selecting its server", async () => {
    let finish: () => void = () => {};
    const setServer = jest.fn<Promise<void> | undefined, []>();
    setServer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { selectServer } = await renderLogin(Screen, setServer);
    await openLink({ server: "first.example.com", ...CREDENTIALS });
    expect(selectedServer()).toBe("https://first.example.com");
    expect(signIns()).toEqual([]);
    await openLink({ server: "second.example.com" });
    await act(async () => finish());
    expect(selectedServer()).toBe("https://second.example.com");

    await selectServer("https://first.example.com");
    expect(signIns()).toEqual([]);
  });

  test("does not leave its password in the navigation state", async () => {
    await renderLogin(Screen);
    await openLink({ server: "first.example.com", ...CREDENTIALS });

    // The same key: another would mount the screen again.
    expect(store.get(routeAtom)).toEqual({ key: "login-1", name: "login" });
  });

  // A saved account's sign-in, started before the link, can be the first over.
  test.each(["signed in", "gone from the screen"])(
    "selects no server for a user %s during its check",
    async (how) => {
      let answer: () => void = () => {};
      checkServer.mockImplementation(
        (address) =>
          new Promise((resolve) => {
            answer = () =>
              resolve({ url: `https://${address}`, name: address });
          }),
      );
      await renderLogin(Screen);
      await openLink({ server: "slow.example.com", ...CREDENTIALS });
      if (how === "signed in") {
        await act(async () => store.set(userAtom, { Id: "user-1" }));
      } else {
        await screen.unmount();
      }
      await act(async () => answer());

      expect(selectedServer()).toBeUndefined();
      expect(signIns()).toEqual([]);
    },
  );

  test("changes nothing for a user who is signed in", async () => {
    await renderLogin(Screen);
    await act(async () => store.set(userAtom, { Id: "user-1" }));
    await openLink({ server: "first.example.com", ...CREDENTIALS });

    expect(checkServer).not.toHaveBeenCalled();
    expect(selectedServer()).toBeUndefined();
    expect(signIns()).toEqual([]);
  });
});

describe("a login link on the phone", () => {
  // Connect, pressed again after a failure, would send them to the link's.
  test("drops the proxy headers typed for another address", async () => {
    checkServer.mockResolvedValue(undefined);
    await renderLogin(Login);
    await fireEvent.press(screen.getByText("custom_headers.advanced_title"));
    const sheet = mockSheet.open;
    const type = () =>
      act(async () =>
        sheet?.props.onChange([{ key: "X-Key", value: "a", enabled: true }]),
      );
    await type();
    expect(screen.queryByText("custom_headers.source_none")).toBeNull();

    await openLink({ server: "typo.example.com" });
    expect(screen.getByText("custom_headers.source_none")).toBeTruthy();
    // Its fields write once more as the sheet closes on them.
    expect(mockSheet.open).toBeUndefined();
    await type();
    expect(screen.getByText("custom_headers.source_none")).toBeTruthy();

    // Hidden when it is not up, the sheet would not open again.
    mockSheet.hide.mockClear();
    await openLink({ server: "other.example.com" });
    expect(mockSheet.hide).not.toHaveBeenCalled();
  });
});

describe("a login link on the TV", () => {
  test("leaves its address in the form to correct when nothing answers", async () => {
    checkServer.mockResolvedValue(undefined);
    await renderLogin(TVLogin);
    await openLink({ server: "typo.example.com" });

    expect(screen.getByText("address: typo.example.com")).toBeTruthy();
  });

  test("puts its address back in a form edited since, when opened again", async () => {
    checkServer.mockResolvedValue(undefined);
    await renderLogin(TVLogin);
    await openLink({ server: "typo.example.com" });
    await fireEvent.press(screen.getByText("address: typo.example.com"));
    expect(screen.getByText("address: edited.example.com")).toBeTruthy();

    await openLink({ server: "typo.example.com" });
    expect(screen.getByText("address: typo.example.com")).toBeTruthy();
  });

  test("drops the link when its form is left during the check", async () => {
    let answer = () => {};
    checkServer.mockImplementation(
      (address) =>
        new Promise((resolve) => {
          answer = () => resolve({ url: `https://${address}`, name: address });
        }),
    );
    await renderLogin(TVLogin);
    await openLink({ server: "slow.example.com", ...CREDENTIALS });
    await fireEvent.press(screen.getByText("leave the form"));
    // The check itself is told, and saves no proxy headers.
    expect(checkServer.mock.lastCall?.[3]?.isWanted?.()).toBe(false);
    await act(async () => answer());

    expect(selectedServer()).toBeUndefined();
    expect(signIns()).toEqual([]);
  });

  // Answered later, the sheet would send that password to the link's server.
  test("closes the save sheet of a sign-in on the server before it", async () => {
    await renderLogin(TVLogin);
    await openLink({ server: "first.example.com" });
    await fireEvent.press(screen.getByText("sign in and save"));
    expect(screen.getByText("protect the account")).toBeTruthy();

    await openLink({ server: "second.example.com" });
    expect(screen.queryByText("protect the account")).toBeNull();
  });
});
