import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type React from "react";
import { useSeerrAutoRequest } from "@/hooks/useSeerrAutoRequest";
import {
  MediaStatus,
  MediaType,
  type PublicSettings,
  type TvDetails,
} from "@/utils/seerr/types";
import { useSeerrRequestOffer } from "./useSeerrRequestOffer";

// The public-settings query stays real — it is what the offer now reads —
// behind a Seerr client the test controls.
let mockSeerrApi:
  | {
      axios: { defaults: { baseURL: string } };
      publicSettings: jest.Mock;
    }
  | undefined;
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => ({
    seerrApi: mockSeerrApi,
    seerrUser: { id: 7, permissions: 32 },
  }),
}));

// A series the library already has in full but for its specials season:
// with the specials counted out, nothing is left to request.
const SPECIALS_ONLY = {
  id: 2190,
  name: "South Park",
  seasons: [
    { seasonNumber: 0, episodeCount: 7 },
    { seasonNumber: 1, episodeCount: 10 },
  ],
  mediaInfo: {
    id: 44,
    status: MediaStatus.AVAILABLE,
    requests: [],
    seasons: [{ seasonNumber: 1, status: MediaStatus.AVAILABLE }],
  },
} as unknown as TvDetails;

// A series with a regular season still to ask for: its offer never
// depended on the settings.
const UNREQUESTED = {
  id: 2190,
  name: "South Park",
  seasons: [{ seasonNumber: 1, episodeCount: 10 }],
  mediaInfo: { id: 44, status: MediaStatus.AVAILABLE, requests: [] },
} as unknown as TvDetails;

let queryClient: QueryClient;
let mockOnOpen: jest.Mock;
let mockRefetch: jest.Mock;
let resolveSettings: (settings: Partial<PublicSettings>) => void;
let rejectSettings: (error: unknown) => void;

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** The offer plus the auto-request wiring the seerr pages give it. */
const renderOffer = (details: TvDetails) =>
  renderHook(
    ({ focused }: { focused: boolean }) => {
      const offer = useSeerrRequestOffer(details, MediaType.TV);
      useSeerrAutoRequest({
        enabled: true,
        isFocused: focused,
        isFetchedAfterMount: true,
        isFetching: offer.isSettingsLoading,
        isError: false,
        offersRequest: offer.offersRequest,
        refetch: mockRefetch,
        onOpen: mockOnOpen,
      });
      return offer;
    },
    { wrapper, initialProps: { focused: true } },
  );

beforeEach(() => {
  queryClient = new QueryClient({
    // No garbage collection timer nor retry: either keeps Jest from exiting.
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  mockOnOpen = jest.fn();
  mockRefetch = jest.fn();
  mockSeerrApi = {
    axios: { defaults: { baseURL: "http://seerr.test" } },
    publicSettings: jest.fn(
      () =>
        new Promise<Partial<PublicSettings>>((resolve, reject) => {
          resolveSettings = resolve;
          rejectSettings = reject;
        }),
    ),
  };
});

describe("useSeerrRequestOffer", () => {
  // The regression this spec pins: the details settled before /settings/public
  // did, and a series with only its specials left read offersRequest:false on
  // the provisional defaults — the auto request latched on it and the season
  // picker never opened once enableSpecialEpisodes arrived true.
  test("a series with only the specials left waits for the settings before opening", async () => {
    const { result } = await renderOffer(SPECIALS_ONLY);

    // The settings are still out: nothing can be settled on the defaults.
    expect(result.current.isSettingsLoading).toBe(true);
    expect(result.current.offersRequest).toBe(false);
    expect(mockOnOpen).not.toHaveBeenCalled();

    await act(async () => {
      resolveSettings({ enableSpecialEpisodes: true });
    });
    await waitFor(() => expect(result.current.isSettingsLoading).toBe(false));

    expect(result.current.offersRequest).toBe(true);
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("a server without specials settles on that answer and stays settled", async () => {
    const { result, rerender } = await renderOffer(SPECIALS_ONLY);

    await act(async () => {
      resolveSettings({ enableSpecialEpisodes: false });
    });
    await waitFor(() => expect(result.current.isSettingsLoading).toBe(false));

    expect(result.current.offersRequest).toBe(false);
    expect(mockOnOpen).not.toHaveBeenCalled();

    // Settled on the real answer, not a pending one: a blur/focus cycle
    // neither refetches nor opens.
    await rerender({ focused: false });
    await rerender({ focused: true });
    await act(async () => {});
    expect(mockRefetch).not.toHaveBeenCalled();
    expect(mockOnOpen).not.toHaveBeenCalled();
  });

  test("a settings failure settles on the defaults rather than hanging", async () => {
    const { result } = await renderOffer(UNREQUESTED);
    expect(result.current.isSettingsLoading).toBe(true);

    await act(async () => {
      rejectSettings(new Error("503"));
    });
    await waitFor(() => expect(result.current.isSettingsLoading).toBe(false));

    expect(result.current.offersRequest).toBe(true);
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("no client means no settings to wait on", async () => {
    mockSeerrApi = undefined;

    const { result } = await renderOffer(UNREQUESTED);

    expect(result.current.isSettingsLoading).toBe(false);
  });
});
