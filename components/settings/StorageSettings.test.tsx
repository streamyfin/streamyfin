import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react-native";
import "@/augmentations/number";
import { StorageUsage } from "./StorageSettings";

jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    appSizeUsage: async () => ({ appSize: 10, total: 100, remaining: 50 }),
  }),
}));
jest.mock("@/providers/AudioStorage", () => ({
  getAudioStorageSize: () => 0,
}));
jest.mock("@/utils/imageCache", () => ({ clearImageCache: jest.fn() }));
jest.mock("./rows/ActionRow", () => ({ ActionRow: () => null }));

// Jest lays nothing out, so this holds what makes the widths right: a
// percentage is of the parent, and a wrapper around the segments is only as
// wide as they are, which shrank both.
it("sizes each part of the storage bar against the whole bar", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  await render(
    <QueryClientProvider client={client}>
      <StorageUsage />
    </QueryClientProvider>,
  );

  const bar = await screen.findByTestId("storage-bar");
  const widths = bar.children.map(
    (part) => typeof part !== "string" && part.props.style?.width,
  );

  expect(widths).toEqual(["10%", "40%"]);
});
