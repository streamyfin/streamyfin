import { render, screen } from "@testing-library/react-native";
import { StyleSheet, View } from "react-native";
import { POSTER_ASPECT_RATIO } from "@/constants/Values";
import type { JobStatus } from "@/providers/Downloads/types";
import { storage } from "@/utils/mmkv";

jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ cancelDownload: jest.fn() }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({
  useNetworkAwareQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

const job = {
  id: "item",
  status: "downloading",
  progress: 40,
  item: { Id: "item", Name: "Episode 5", Type: "Episode" },
  maxBitrate: { key: "Max", value: undefined },
} as JobStatus;

// #2253: NativeWind remembers a class as empty for good when it is rendered before a module
// that declares it has loaded. A Seerr poster builds this one at run time, so the card's
// poster lost its height, and the card grew past the screen.
it("keeps the poster's shape when a Seerr poster was shown before the downloads page loaded", async () => {
  storage.set("item", "/9j/4AAQ");
  const ratio = "10/15";
  await render(<View className={`aspect-[${ratio}]`} />);

  const { DownloadCard } =
    require("./DownloadCard") as typeof import("./DownloadCard");
  await render(<DownloadCard process={job} />);

  const poster = StyleSheet.flatten(
    screen.getByTestId("download-card-poster").props.style,
  );
  expect(poster.width).toBe(56);
  expect(poster.aspectRatio).toBeCloseTo(POSTER_ASPECT_RATIO);
});
