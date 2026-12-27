import { FlashList } from "@shopify/flash-list";
import { act, render, screen } from "@testing-library/react-native";
import AudiobookAuthorScreen from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/audiobooks/author/[author]";
import AudiobookAuthorsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/audiobooks/[libraryId]/authors";
import AudiobookBooksScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/audiobooks/[libraryId]/books";
import AudiobookListenNowScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/audiobooks/[libraryId]/listen";
import { AUDIOBOOK_DOWNLOADS_KEY } from "@/constants/Audiobooks";
import { flashListOffset, scrollFlashList } from "@/test-utils/flashList";
import { PageFrame } from "@/test-utils/pageFrame";
import { type Audiobook, bookFromParts } from "@/utils/audiobooks/books";
import {
  registerDownloadedBook,
  unregisterDownloadedBook,
} from "@/utils/audiobooks/storage";
import { storage } from "@/utils/mmkv";

const mockLibrary = {
  isError: false,
  askedFor: [] as (string | undefined)[],
  books: [] as Audiobook[],
};
const mockParams: { current: Record<string, string> } = {
  current: { author: "Someone", libraryId: "library" },
};
let mockWindowWidth = 800;
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({
    width: mockWindowWidth,
    height: 834,
    scale: 2,
    fontScale: 1,
  }),
}));
// The shared list double, with what it is given readable.
jest.mock("@shopify/flash-list", () => {
  const { FlashList } = jest.requireActual(
    "@/test-utils/flashList",
  ).flashListModule;
  return { FlashList: jest.fn((props) => <FlashList {...props} />) };
});
jest.mock("@/hooks/useAudiobookLibrary", () => ({
  useAudiobook: (itemId?: string) => ({
    libraryId: itemId === "from-downloads" ? "book-library" : null,
    isLoading: itemId === "still-loading",
    isError: itemId === "not-found",
  }),
  useAudiobookLibrary: (libraryId?: string) => {
    mockLibrary.askedFor.push(libraryId);
    return {
      books: mockLibrary.books,
      isLoading: false,
      isError: mockLibrary.isError,
      isRefetching: false,
      isOffline: false,
      refetch: jest.fn(),
    };
  },
  useAudiobookProgressMap: () => new Map(),
}));
jest.mock("@/components/audiobooks/AudiobookLibraryContext", () => ({
  useAudiobookLibraryId: () => "library",
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => mockParams.current,
}));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/components/audiobooks/AudiobookCard", () => ({
  AudiobookCard: () => null,
}));
jest.mock("@/components/Loader", () => {
  const { Text } = jest.requireActual("react-native");
  return { Loader: () => <Text>loading</Text> };
});
jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({ book: null, isFinished: false }),
}));

afterEach(() => {
  mockWindowWidth = 800;
  mockLibrary.books = [];
});

// Reported on #2532 by CodeRabbit: a library that failed to load read as an
// empty one, which told the user it had no books.
describe("a library that failed to load", () => {
  beforeEach(() => {
    mockLibrary.isError = true;
  });

  test.each([
    ["books", AudiobookBooksScreen],
    ["authors", AudiobookAuthorsScreen],
    ["an author's books", AudiobookAuthorScreen],
  ])("its %s say it failed to load", async (_, Screen) => {
    await render(<Screen />);

    expect(screen.getByText("audiobooks.failed_to_load_library")).toBeTruthy();
  });
});

describe("a library that loaded empty", () => {
  beforeEach(() => {
    mockLibrary.isError = false;
  });

  test.each([
    ["books", AudiobookBooksScreen, "audiobooks.no_books"],
    ["authors", AudiobookAuthorsScreen, "audiobooks.no_authors"],
    ["an author's books", AudiobookAuthorScreen, "audiobooks.no_books"],
  ])("its %s say it is empty", async (_, Screen, key) => {
    await render(<Screen />);

    expect(screen.getByText(key)).toBeTruthy();
  });
});

describe("a grid of books beside the player's panel", () => {
  test.each([
    ["books", AudiobookBooksScreen],
    ["an author's books", AudiobookAuthorScreen],
  ])(
    "its %s take the columns of their page, not of the window",
    async (_, Screen) => {
      mockLibrary.isError = false;
      const columns = () =>
        jest.mocked(FlashList).mock.lastCall?.[0].numColumns;
      const first = await render(<Screen />);
      const inWindowOf800 = columns();
      await first.unmount();

      mockWindowWidth = 1210;
      const second = await render(<Screen />);
      expect(columns()).toBeGreaterThan(inWindowOf800 ?? 0);
      await second.unmount();

      await render(
        <PageFrame width={800} height={834}>
          <Screen />
        </PageFrame>,
      );
      expect(columns()).toBe(inWindowOf800);
    },
  );
});

test("an author's page opened from a book with no library reads the book's", async () => {
  mockLibrary.isError = false;
  mockParams.current = { author: "Someone", bookId: "from-downloads" };

  await render(<AudiobookAuthorScreen />);

  expect(mockLibrary.askedFor.at(-1)).toBe("book-library");
  mockParams.current = { author: "Someone", libraryId: "library" };
});

// Reported on #2532 by CodeRabbit: the Downloaded row kept its books until the
// screen was opened again.
test("the Downloaded row follows a download that starts or goes", async () => {
  mockLibrary.isError = false;
  const book = bookFromParts([
    { Id: "b", Name: "b", Type: "AudioBook", ServerId: "server" },
  ]);
  mockLibrary.books = [book];
  await render(<AudiobookListenNowScreen />);
  expect(screen.queryByText("audiobooks.downloaded")).toBeNull();

  await act(async () => registerDownloadedBook(book));
  expect(screen.getByText("audiobooks.downloaded")).toBeTruthy();

  await act(async () => unregisterDownloadedBook("b"));
  expect(screen.queryByText("audiobooks.downloaded")).toBeNull();
  mockLibrary.books = [];
});

// Reported on #2532 by CodeRabbit: the Downloaded row read the whole list of
// downloads again for each book of the library.
test("the Downloaded row reads the device's downloads once", async () => {
  mockLibrary.isError = false;
  mockLibrary.books = ["b1", "b2", "b3"].map((id) =>
    bookFromParts([{ Id: id, Name: id, Type: "AudioBook", ServerId: "s" }]),
  );
  registerDownloadedBook(mockLibrary.books[1]);
  const read = jest.spyOn(storage, "getString");

  await render(<AudiobookListenNowScreen />);

  const reads = read.mock.calls.filter(
    ([key]) => key === AUDIOBOOK_DOWNLOADS_KEY,
  );
  expect(reads).toHaveLength(1);
  expect(screen.getByText("audiobooks.downloaded")).toBeTruthy();
  read.mockRestore();
  unregisterDownloadedBook("b2");
  mockLibrary.books = [];
});

// Reported reviewing #2532: opened from a downloaded book, the author's page
// said the author had no books while it found the book's library, and when
// it could not.
describe("an author's page opened from a book with no library", () => {
  afterEach(() => {
    mockParams.current = { author: "Someone", libraryId: "library" };
  });

  test.each([
    ["while the book is read", "still-loading", "loading"],
    [
      "when the book cannot be read",
      "not-found",
      "audiobooks.failed_to_load_library",
    ],
  ])("tells it %s", async (_, bookId, shown) => {
    mockLibrary.isError = false;
    mockParams.current = { author: "Someone", bookId };

    await render(<AudiobookAuthorScreen />);

    expect(screen.getByText(shown)).toBeTruthy();
    expect(screen.queryByText("audiobooks.no_books")).toBeNull();
  });

  test("reads the library the book was downloaded from", async () => {
    mockLibrary.isError = false;
    registerDownloadedBook(
      bookFromParts([{ Id: "kept", Name: "kept", Type: "AudioBook" }]),
      { libraryId: "stored-library" },
    );
    mockParams.current = { author: "Someone", bookId: "kept" };

    await render(<AudiobookAuthorScreen />);

    expect(mockLibrary.askedFor.at(-1)).toBe("stored-library");
    unregisterDownloadedBook("kept");
  });
});

// Keyed by its number of columns, the grid was built again on a rotation and
// opened at the top.
test.each([
  ["books", AudiobookBooksScreen],
  ["an author's books", AudiobookAuthorScreen],
])("%s stay where they were scrolled to on a rotation", async (_, Screen) => {
  mockLibrary.isError = false;
  mockLibrary.books = Array.from({ length: 9 }, (_, index) =>
    bookFromParts([
      {
        Id: `b${index}`,
        Name: `Book ${index}`,
        Type: "AudioBook",
        ServerId: "s",
        AlbumArtist: "Someone",
      },
    ]),
  );
  mockWindowWidth = 390;
  const view = await render(<Screen />);
  await scrollFlashList(500);

  mockWindowWidth = 844;
  await view.rerender(<Screen />);

  expect(flashListOffset()).toBe(500);
});
