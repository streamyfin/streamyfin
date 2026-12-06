import { render, screen } from "@testing-library/react-native";
import AudiobookAuthorScreen from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/audiobooks/author/[author]";
import AudiobookAuthorsScreen from "@/app/(auth)/(tabs)/(libraries)/audiobooks/[libraryId]/authors";
import AudiobookBooksScreen from "@/app/(auth)/(tabs)/(libraries)/audiobooks/[libraryId]/books";

const mockLibrary = { isError: false };
jest.mock("@/hooks/useAudiobookLibrary", () => ({
  useAudiobookLibrary: () => ({
    books: [],
    isLoading: false,
    isError: mockLibrary.isError,
    isRefetching: false,
    isOffline: false,
    refetch: jest.fn(),
  }),
  useAudiobookProgressMap: () => new Map(),
}));
jest.mock("@/components/audiobooks/AudiobookLibraryContext", () => ({
  useAudiobookLibraryId: () => "library",
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ author: "Someone", libraryId: "library" }),
}));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/components/audiobooks/AudiobookCard", () => ({
  AudiobookCard: () => null,
}));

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
