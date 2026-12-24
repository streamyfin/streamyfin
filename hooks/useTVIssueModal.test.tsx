import { act, renderHook } from "@testing-library/react-native";
import { appRouter } from "@/test-utils/stubModules";
import { tvIssueModalAtom } from "@/utils/atoms/tvIssueModal";
import { store } from "@/utils/store";
import { useTVIssueModal } from "./useTVIssueModal";

let mockServerUrl: string | undefined;
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({
    seerrApi: mockServerUrl
      ? { axios: { defaults: { baseURL: mockServerUrl } } }
      : undefined,
  }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/utils/tvModalOpener", () => ({ armPressedOpener: jest.fn() }));

describe("useTVIssueModal", () => {
  beforeEach(() => {
    mockServerUrl = "https://seerr.example";
    store.set(tvIssueModalAtom, null);
    jest.mocked(appRouter.push).mockClear();
  });

  test("binds the draft to the server that resolved the title", async () => {
    const { result } = await renderHook(() => useTVIssueModal());

    await act(async () => {
      result.current.showIssueModal({
        title: "Show",
        mediaId: 42,
        seasonNumber: 2,
      });
    });

    expect(store.get(tvIssueModalAtom)).toEqual({
      title: "Show",
      mediaId: 42,
      seasonNumber: 2,
      seerrServerUrl: "https://seerr.example",
    });
    expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-issue-modal");
  });

  test("leaves the server empty when no Seerr client is configured", async () => {
    mockServerUrl = undefined;
    const { result } = await renderHook(() => useTVIssueModal());

    await act(async () => {
      result.current.showIssueModal({ title: "Show", mediaId: 42 });
    });

    expect(store.get(tvIssueModalAtom)).toEqual({
      title: "Show",
      mediaId: 42,
      seerrServerUrl: undefined,
    });
  });
});
