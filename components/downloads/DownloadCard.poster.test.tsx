import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { POSTER_ASPECT_RATIO } from "@/constants/Values";
import type { JobStatus } from "@/providers/Downloads/types";
import { storage } from "@/utils/mmkv";
import { DownloadCard } from "./DownloadCard";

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

// #2253: without a shape of its own the poster stretched, and the card grew past the screen.
it("gives the poster its shape", async () => {
  storage.set("item", "/9j/4AAQ");
  await render(<DownloadCard process={job} />);

  const { className, style } = screen.getByTestId("download-card-poster").props;
  expect(className.split(" ")).toContain("w-14");
  expect(StyleSheet.flatten(style)?.aspectRatio).toBe(POSTER_ASPECT_RATIO);
});
