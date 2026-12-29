import {
  dehydrate,
  hydrate,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import { createElement, type PropsWithChildren } from "react";
import { MINI_PLAYER_TINT_TONES } from "@/constants/MiniPlayer";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { extractImageColor } from "@/utils/imageColors";
import { queryDehydrateOptions } from "@/utils/queryPersistence";
import { remoteTint } from "@/utils/remotePlayer/remoteTint";
import { useMiniPlayerTint } from "./useMiniPlayerTint";

jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => "#3366CC"),
}));

const image = "https://server.example/image";

it.each([
  ["the bar's by default", undefined, MINI_PLAYER_TINT_TONES],
  ["the full screen's for null", null, undefined],
])("the tint's tones are %s", async (_, tones, expected) => {
  // Held back, or a slow machine has the color before the first look at the tint.
  let read = (_color: string) => {};
  jest.mocked(extractImageColor).mockReturnValueOnce(
    new Promise((resolve) => {
      read = resolve;
    }),
  );
  const { result } = await renderHook(
    () => useMiniPlayerTint(image, undefined, tones),
    { wrapper: QueryWrapper },
  );

  expect(result.current).toEqual(remoteTint(null, expected));
  read("#3366CC");
  await waitFor(() =>
    expect(result.current).toEqual(remoteTint("#3366CC", expected)),
  );
  expect(extractImageColor).toHaveBeenLastCalledWith(image, undefined, {
    vivid: true,
  });
});

// Its image is asked of the server, which a book on the phone plays without.
it("a color read online is still there once the app starts again offline", async () => {
  const started = () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(QueryClientProvider, { client }, children);
    return { client, wrapper };
  };
  const online = started();
  const first = await renderHook(
    () => useMiniPlayerTint(image, undefined, null),
    { wrapper: online.wrapper },
  );
  await waitFor(() =>
    expect(first.result.current).toEqual(remoteTint("#3366CC")),
  );
  const disk = JSON.stringify(dehydrate(online.client, queryDehydrateOptions));

  jest.mocked(extractImageColor).mockRejectedValue(new Error("offline"));
  const offline = started();
  hydrate(offline.client, JSON.parse(disk));
  const second = await renderHook(
    () => useMiniPlayerTint(image, undefined, null),
    { wrapper: offline.wrapper },
  );
  expect(second.result.current).toEqual(remoteTint("#3366CC"));
});
