import { MUSIC_LETTER_JUMP_WINDOW } from "@/constants/Music";
import { findTitleStart, titleIsBefore } from "./songTitleJump";

/** A server that lists these titles, and counts the rounds it is asked in. */
const serve = (titles: string[]) => {
  const requests: [startIndex: number, limit: number][] = [];
  return {
    requests,
    fetchTitles: async (startIndex: number, limit: number) => {
      requests.push([startIndex, limit]);
      return titles.slice(startIndex, startIndex + limit);
    },
  };
};

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

describe("findTitleStart", () => {
  // 20,000 songs, a different number for each letter and none for Q.
  const titles = [
    ...Array.from({ length: 137 }, (_, n) => `${n}`.padStart(4, "0")),
    ...[...LETTERS].flatMap((letter, index) =>
      letter === "Q"
        ? []
        : Array.from({ length: 300 + index * 37 }, () => `${letter} song`),
    ),
  ];

  test.each([...LETTERS])("finds the first title at %s", async (letter) => {
    const { fetchTitles, requests } = serve(titles);
    const start = await findTitleStart(
      titles.length,
      titleIsBefore(letter, "10.11.5"),
      fetchTitles,
    );
    expect(start).toBe(titles.findIndex((title) => title >= letter));
    // Four rounds of three single titles, then the rest in one request.
    expect(requests.length).toBeLessThanOrEqual(13);
    expect(requests.at(-1)?.[1]).toBeLessThanOrEqual(MUSIC_LETTER_JUMP_WINDOW);
  });

  test("reads a short list in one request", async () => {
    const { fetchTitles, requests } = serve(["1", "Alpha", "Beta", "Gamma"]);
    const isBefore = titleIsBefore("B", "10.11.5");
    expect(await findTitleStart(4, isBefore, fetchTitles)).toBe(2);
    expect(requests).toEqual([[0, 4]]);
  });

  test("ends past the list when every title is before the letter", async () => {
    const many = Array.from({ length: 1000 }, () => "Alpha");
    const { fetchTitles } = serve(many);
    const isBefore = titleIsBefore("Z", "10.11.5");
    expect(await findTitleStart(1000, isBefore, fetchTitles)).toBe(1000);
    expect(await findTitleStart(0, isBefore, fetchTitles)).toBe(0);
  });

  test("copes with a list that got shorter since it was counted", async () => {
    const many = Array.from({ length: 300 }, () => "Alpha");
    const { fetchTitles } = serve(many);
    const isBefore = titleIsBefore("Z", "10.11.5");
    expect(await findTitleStart(2000, isBefore, fetchTitles)).toBe(300);
  });

  // The server files these under D, and a jump past them looks at some of them.
  test("finds a letter past many titles only the server folds", async () => {
    const many = [
      ...Array.from({ length: 400 }, () => "Dan"),
      ...Array.from({ length: 800 }, () => "Đêm"),
      ...Array.from({ length: 400 }, () => "Em"),
      ...Array.from({ length: 400 }, () => "Hoa"),
    ];
    const { fetchTitles } = serve(many);
    for (const letter of ["E", "H"]) {
      const isBefore = titleIsBefore(letter, "10.11.5");
      expect(await findTitleStart(many.length, isBefore, fetchTitles)).toBe(
        many.findIndex((title) => title.startsWith(letter)),
      );
    }
  });

  // The server sorts it as "nal".
  test("is not led astray by a letter it reads as past Z", async () => {
    const { fetchTitles } = serve(["Alpha", "Ŋal", "Nova", "Oscar"]);
    const isBefore = titleIsBefore("O", "10.11.5");
    expect(await findTitleStart(4, isBefore, fetchTitles)).toBe(3);
  });
});

describe("titleIsBefore", () => {
  test("ignores case and accents from Jellyfin 10.11 on", () => {
    const isBefore = titleIsBefore("E", "10.11.5");
    expect(["dance", "Zebra", "Élan", "echo"].map(isBefore)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("files the Danish o and the Polish l where the server does", () => {
    expect(titleIsBefore("P", "10.11.5")("Øresund")).toBe(true);
    expect(titleIsBefore("O", "10.11.5")("Øresund")).toBe(false);
    expect(titleIsBefore("M", "12.0.0")("Łódź")).toBe(true);
  });

  test("ignores leading punctuation only from Jellyfin 12 on", () => {
    expect(titleIsBefore("H", "10.11.5")('"Heroes"')).toBe(true);
    expect(titleIsBefore("H", "12.0.0")('"Heroes"')).toBe(false);
  });

  test("puts lower case after Z up to Jellyfin 10.10", () => {
    const isBefore = titleIsBefore("Z", "10.10.7");
    expect(isBefore("Yellow")).toBe(true);
    expect(isBefore("alpha")).toBe(false);
  });
});
