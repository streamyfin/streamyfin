import type { Audiobook } from "@/utils/audiobooks/books";
import { filterAndSortBooks, groupByAuthor } from "@/utils/audiobooks/listing";

const book = (
  id: string,
  title: string,
  fields: Partial<Audiobook> = {},
): Audiobook => ({
  id,
  title,
  authors: [],
  narrators: [],
  imageItemId: null,
  folderId: null,
  parts: [],
  overview: null,
  year: null,
  genres: null,
  dateCreated: null,
  serverId: null,
  ...fields,
});

const titles = (books: Audiobook[]) => books.map((b) => b.title);

const sorted = (
  books: Audiobook[],
  sort: "title" | "author" | "added",
  language: string,
) =>
  filterAndSortBooks(books, new Map(), {
    search: "",
    sort,
    filter: "all",
    language,
  });

describe("filterAndSortBooks", () => {
  test("orders titles in the app's language", () => {
    const books = [
      book("1", "白蛇"),
      book("2", "Avatar"),
      book("3", "阿凡达"),
      book("4", "霸王别姬"),
    ];
    expect(titles(sorted(books, "title", "zh-CN"))).toEqual([
      "阿凡达",
      "霸王别姬",
      "白蛇",
      "Avatar",
    ]);
  });

  test("files a title under its word after an English article", () => {
    const books = [book("1", "The Hobbit"), book("2", "Ivanhoe")];
    expect(titles(sorted(books, "title", "en"))).toEqual([
      "The Hobbit",
      "Ivanhoe",
    ]);
  });

  test("orders a series by its numbers", () => {
    const books = [book("1", "Book 10"), book("2", "Book 2")];
    expect(titles(sorted(books, "title", "en"))).toEqual(["Book 2", "Book 10"]);
  });

  test("puts a book with no author after the others", () => {
    const books = [
      book("1", "Anonymous"),
      book("2", "Emma", { authors: ["Jane Austen"] }),
      book("3", "Dracula", { authors: ["Bram Stoker"] }),
    ];
    expect(titles(sorted(books, "author", "en"))).toEqual([
      "Dracula",
      "Emma",
      "Anonymous",
    ]);
  });

  test("puts the newest first, then by title", () => {
    const books = [
      book("1", "Old", { dateCreated: "2025-01-01T00:00:00Z" }),
      book("2", "New B", { dateCreated: "2026-01-01T00:00:00Z" }),
      book("3", "New A", { dateCreated: "2026-01-01T00:00:00Z" }),
      book("4", "Undated"),
    ];
    expect(titles(sorted(books, "added", "en"))).toEqual([
      "New A",
      "New B",
      "Old",
      "Undated",
    ]);
  });
});

describe("groupByAuthor", () => {
  test("orders authors in the app's language", () => {
    const books = [
      book("1", "活着", { authors: ["余华"] }),
      book("2", "边城", { authors: ["沈从文"] }),
      book("3", "呐喊", { authors: ["鲁迅"] }),
      book("4", "1984", { authors: ["George Orwell"] }),
    ];
    expect(groupByAuthor(books, "zh-CN").map((a) => a.name)).toEqual([
      "鲁迅",
      "沈从文",
      "余华",
      "George Orwell",
    ]);
  });
});
