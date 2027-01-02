import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { File } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import type { ReactElement } from "react";
import { toast } from "sonner-native";
import LogsPage from "@/app/(auth)/(tabs)/(more)/settings/logs/viewer/index";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { writeErrorLog } from "@/utils/log";

const mockLogs = [
  {
    timestamp: 1_700_000_000_000,
    level: "ERROR",
    message: "Playback failed",
    data: { code: "E_DECODER" },
  },
];
jest.mock("@/utils/log", () => ({
  useLog: () => ({ logs: mockLogs }),
  writeErrorLog: jest.fn(),
}));
let mockHeaderRight: () => ReactElement;
const mockNavigation = {
  setOptions: (options: { headerRight: () => ReactElement }) => {
    mockHeaderRight = options.headerRight;
  },
};
jest.mock("expo-router", () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: () => {},
}));
jest.mock("expo-sharing", () => ({ shareAsync: jest.fn() }));
jest.mock("@/components/filters/FilterButton", () => ({
  FilterButton: () => null,
}));

describe("logs page", () => {
  test("shows a log's payload only while its row is open", async () => {
    await render(<LogsPage />);
    const payload = /E_DECODER/;
    expect(screen.queryByText(payload)).toBeNull();

    await fireEvent.press(screen.getByText("Playback failed"));
    expect(screen.getByText(payload)).toBeTruthy();

    await fireEvent.press(screen.getByText("Playback failed"));
    expect(screen.queryByText(payload)).toBeNull();
  });

  describe("export", () => {
    const EXPORT = "home.settings.logs.export_logs";
    const FAILED = "common.something_went_wrong";

    /** The page, then its header button, which the native stack draws outside of it. */
    const pressExport = async () => {
      await render(<LogsPage />);
      await render(mockHeaderRight());
      await fireEvent.press(screen.getByText(EXPORT));
    };

    beforeEach(() => fakeFiles.clear());

    // expo-file-system 58 made write() asynchronous: unawaited, the share sheet could
    // open on a file that was not there yet.
    test("opens the share sheet once the whole log is in the file", async () => {
      const received: string[] = [];
      jest.mocked(shareAsync).mockImplementationOnce(async (uri) => {
        received.push(await new File(uri).text());
      });

      await pressExport();

      await waitFor(() => expect(received).toEqual([JSON.stringify(mockLogs)]));
      // The sheet closed, shared or not: shareAsync resolves the same way.
      expect(writeErrorLog).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    test("says a refused write failed and leaves the share sheet closed", async () => {
      fakeFiles.lock(`${DOCUMENTS}/logs.txt`);

      await pressExport();

      await waitFor(() =>
        expect(writeErrorLog).toHaveBeenCalledWith(
          expect.any(String),
          new Error("EPERM"),
        ),
      );
      expect(toast.error).toHaveBeenCalledWith(FAILED);
      expect(shareAsync).not.toHaveBeenCalled();
    });

    test("says a share sheet that cannot open failed", async () => {
      jest.mocked(shareAsync).mockRejectedValueOnce(new Error("No activity"));

      await pressExport();

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(FAILED));
    });
  });
});
