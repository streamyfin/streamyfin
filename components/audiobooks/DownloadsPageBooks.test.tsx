import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import DownloadsPage from "@/app/(auth)/(tabs)/(home)/downloads";
import { userAtom } from "@/utils/atoms/api";
import { type Audiobook, bookFromParts } from "@/utils/audiobooks/books";
import {
  registerDownloadedBook,
  unregisterDownloadedBook,
} from "@/utils/audiobooks/storage";

jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    downloadedItems: [],
    deleteFile: jest.fn(),
    deleteItems: jest.fn(),
    deleteFileByType: jest.fn(),
    deleteAllFiles: jest.fn(),
  }),
}));
jest.mock("@/components/downloads/ActiveDownloads", () => () => null);
jest.mock("@/components/cards/CardRow", () => ({ CardRow: () => null }));
jest.mock("@/components/audiobooks/DownloadedAudiobooksRow", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    DownloadedAudiobooksRow: ({ books }: { books: Audiobook[] }) =>
      books.map((book) => <Text key={book.id}>{book.id}</Text>),
  };
});

// Reported on #2532 by CodeRabbit: a book deleted from its card stayed on the
// page, and one started elsewhere did not show, until the page was opened
// again.
test("the downloaded books follow a book that comes or goes", async () => {
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
  const book = bookFromParts([
    { Id: "b", Name: "b", Type: "AudioBook", ServerId: "server" },
  ]);
  await render(<DownloadsPage />);
  expect(screen.queryByText("b")).toBeNull();

  await act(async () => registerDownloadedBook(book));
  expect(screen.getByText("b")).toBeTruthy();

  await act(async () => unregisterDownloadedBook("b"));
  expect(screen.queryByText("b")).toBeNull();
});
