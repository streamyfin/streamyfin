import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { renderHook } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type React from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import { appRouter } from "@/test-utils/stubModules";
import { Permission } from "@/utils/seerr/permissions";
import { useSeerrSeriesRequest } from "./useSeerrSeriesRequest";

let mockSeerrApi: object | undefined = {};
let mockSeerrUser: { permissions: number } | undefined;
let mockOffline = false;
let mockConnected = true;
let mockSegments = ["(auth)", "(tabs)", "(libraries)"];

jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: mockSeerrApi, seerrUser: mockSeerrUser }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
jest.mock("@/hooks/useNetworkStatus", () => ({
  useNetworkStatus: () => ({ isConnected: mockConnected }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null) };
});

const series: BaseItemDto = {
  Id: "series-1",
  Type: "Series",
  Name: "South Park",
  ProductionYear: 1997,
  ProviderIds: { Tmdb: "2190" },
};

/** Renders the hook with the store's apiAtom holding the given api (or null). */
const renderRequest = async (
  item: BaseItemDto = series,
  api: object | null = null,
) => {
  const store = createStore();
  store.set(apiAtom, api as never);
  const wrapper: React.ComponentType<React.PropsWithChildren> = ({
    children,
  }) => <JotaiProvider store={store}>{children}</JotaiProvider>;
  return renderHook(() => useSeerrSeriesRequest(item), { wrapper });
};

beforeEach(() => {
  mockSeerrApi = {};
  mockSeerrUser = { permissions: Permission.REQUEST };
  mockOffline = false;
  mockConnected = true;
  mockSegments = ["(auth)", "(tabs)", "(libraries)"];
});

describe("useSeerrSeriesRequest", () => {
  test.each([
    ["(libraries)", "(libraries)"],
    ["(search)", "(search)"],
    ["(more)", "(more)"],
    ["(tv-favorites)", "(tv-favorites)"],
    ["(tv-watchlists)", "(tv-watchlists)"],
    // A group without the route falls back to home's copy of it.
    ["(settings)", "(home)"],
  ])("opens the series' Seerr page through %s as %s", async (segment, tab) => {
    mockSegments = ["(auth)", "(tabs)", segment];
    const { result } = await renderRequest();

    result.current?.();

    expect(appRouter.push).toHaveBeenCalledWith({
      pathname: `/(auth)/(tabs)/${tab}/seerr/page`,
      params: {
        id: "2190",
        mediaType: "tv",
        mediaTitle: "South Park",
        releaseYear: "1997",
        posterSrc: "",
        autoRequest: "true",
      },
    });
  });

  // The poster the Seerr page draws before its own details load is the
  // series' tagged primary, so it never shows a stale cached picture.
  test("passes the series' tagged poster when it has one", async () => {
    const { result } = await renderRequest(
      { ...series, ImageTags: { Primary: "tag123" } },
      { basePath: "http://server" },
    );

    result.current?.();

    const params = jest.mocked(appRouter.push).mock.calls[0][0] as {
      params: { posterSrc: string };
    };
    expect(params.params.posterSrc).toContain(
      "http://server/Items/series-1/Images/Primary",
    );
    expect(params.params.posterSrc).toContain("tag=tag123");
  });

  test("passes no poster when the series has no primary tag", async () => {
    const { result } = await renderRequest(series, {
      basePath: "http://server",
    });

    result.current?.();

    const params = jest.mocked(appRouter.push).mock.calls[0][0] as {
      params: { posterSrc: string };
    };
    expect(params.params.posterSrc).toBe("");
  });

  test.each([
    ["REQUEST", Permission.REQUEST],
    ["REQUEST_TV", Permission.REQUEST_TV],
    // An admin may request anything, as Seerr's own check has it.
    ["ADMIN", Permission.ADMIN],
  ])("offers the callback to a user with %s", async (_name, permission) => {
    mockSeerrUser = { permissions: permission };
    const { result } = await renderRequest();
    expect(result.current).toBeDefined();
  });

  test.each([
    ["no signed-in user", undefined],
    ["no permissions", { permissions: Permission.NONE }],
    // May request films, never series: the page would open a picker the
    // server refuses.
    ["REQUEST_MOVIE only", { permissions: Permission.REQUEST_MOVIE }],
  ])("offers nothing to %s", async (_name, user) => {
    mockSeerrUser = user;
    const { result } = await renderRequest();
    expect(result.current).toBeUndefined();
  });

  test("offers nothing while Seerr is not signed in", async () => {
    mockSeerrApi = undefined;
    const { result } = await renderRequest();
    expect(result.current).toBeUndefined();
  });

  // A downloaded series can be opened with no connection to Seerr at all.
  test("offers nothing offline", async () => {
    mockOffline = true;
    const { result } = await renderRequest();
    expect(result.current).toBeUndefined();
  });

  // Outside an offline route, a lost connection still cannot reach Seerr.
  test("offers nothing with no connection", async () => {
    mockConnected = false;
    const { result } = await renderRequest();
    expect(result.current).toBeUndefined();
  });

  test("offers nothing for a series Seerr cannot identify", async () => {
    const { result } = await renderRequest({ ...series, ProviderIds: {} });
    expect(result.current).toBeUndefined();
  });
});
