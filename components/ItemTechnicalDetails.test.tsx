import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import { render, screen } from "@testing-library/react-native";
import { ItemTechnicalDetailsSheet } from "./ItemTechnicalDetails";

// The sheet stands open, as its content is what is under test.
jest.mock("@gorhom/bottom-sheet", () =>
  jest.requireActual("@/test-utils/bottomSheetModule"),
);
jest.mock("@/components/common/BottomSheetModal", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
}));

const renderDetails = (videoStream: MediaStream) =>
  render(
    <ItemTechnicalDetailsSheet
      ref={null}
      source={{ MediaStreams: [{ Type: "Video", ...videoStream }] }}
    />,
  );

describe("ItemTechnicalDetailsSheet frame rate badge", () => {
  // The badge read AverageFrameRate, which the server reports as 1000 for
  // some files while ReferenceFrameRate carries the real rate.
  test("shows the reference frame rate, not an unrealistic average", async () => {
    await renderDetails({ ReferenceFrameRate: 23.976, AverageFrameRate: 1000 });

    expect(screen.getByText("24 fps")).toBeTruthy();
    expect(screen.queryByText("1000 fps")).toBeNull();
  });

  test("shows the average frame rate on a server without a reference rate", async () => {
    await renderDetails({ AverageFrameRate: 25 });

    expect(screen.getByText("25 fps")).toBeTruthy();
  });

  test("shows no frame rate when the stream has none", async () => {
    await renderDetails({ AverageFrameRate: 0 });

    expect(screen.queryByText(/fps/)).toBeNull();
  });
});
