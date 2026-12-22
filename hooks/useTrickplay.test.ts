import { act, renderHook } from "@testing-library/react-native";
import { prefetchServerImage } from "@/components/common/ServerImage";
import { useTrickplay } from "./useTrickplay";

jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const item = {
  Id: "movie",
  RunTimeTicks: 20_000_000,
  Trickplay: {
    movie: {
      "320": {
        Interval: 1000,
        TileWidth: 1,
        TileHeight: 1,
        Width: 320,
        Height: 180,
      },
    },
  },
};

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("retries a sheet that resolved false and keeps its successful neighbor cached", async () => {
  jest.useFakeTimers();
  const prefetch = jest.mocked(prefetchServerImage);
  prefetch.mockResolvedValueOnce(false);
  const { result } = await renderHook(() => useTrickplay(item));

  await act(async () => result.current.calculateTrickplayUrl(0));
  expect(prefetch).toHaveBeenCalledTimes(2);

  jest.advanceTimersByTime(1000);
  await act(async () => result.current.calculateTrickplayUrl(0));
  expect(prefetch).toHaveBeenCalledTimes(3);
  expect(prefetch.mock.calls[2]).toEqual(prefetch.mock.calls[0]);
});
