import {
  MUSIC_LETTER_JUMP_PROBES,
  MUSIC_LETTER_JUMP_WINDOW,
} from "@/constants/Music";

/**
 * Letters that Unicode does not see as an accented one but the server's order
 * does, with where it files them. Its other ones are rare in a title.
 */
const FOLDED: Record<string, string> = {
  đ: "d",
  ð: "d",
  ø: "o",
  œ: "oe",
  ł: "l",
  æ: "ae",
  ß: "ss",
  þ: "th",
  ħ: "h",
  ŧ: "t",
  ı: "i",
  ə: "a",
};
const FOLDED_LETTERS = new RegExp(`[${Object.keys(FOLDED).join("")}]`, "g");

/**
 * Whether a song title comes before a letter in the server's order by `Name`.
 * Up to 10.10 that order compares the titles as they are, so lower case comes
 * after Z. From 10.11 it compares them in lower case without diacritics, and
 * from 12 without punctuation either.
 */
export const titleIsBefore = (
  letter: string,
  serverVersion: string,
): ((title: string) => boolean) => {
  const [major, minor] = serverVersion.split(".", 2).map(Number);
  if (major === 10 && minor <= 10) return (title) => title < letter;

  const bound = letter.toLowerCase();
  return (title) => {
    const plain = title
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(FOLDED_LETTERS, (folded) => FOLDED[folded]);
    const key =
      major >= 12 ? plain.replace(/[^\p{L}\p{N}]+/gu, " ").trim() : plain;
    return key < bound;
  };
};

/**
 * Where in a list the first title that is not before a letter stands, or
 * `total` when all are.
 *
 * The server's name bounds cannot answer this for songs: they compare the sort
 * name, which starts with a song's disc and track number. So this narrows the
 * list down by looking at a few single titles at a time, and then reads the
 * titles that are left.
 */
export const findTitleStart = async (
  total: number,
  isBefore: (title: string) => boolean,
  fetchTitles: (startIndex: number, limit: number) => Promise<string[]>,
): Promise<number> => {
  // The answer is never below `low`, nor above `high`.
  let low = 0;
  let high = total;

  while (high - low > MUSIC_LETTER_JUMP_WINDOW) {
    const step = (high - low) / (MUSIC_LETTER_JUMP_PROBES + 1);
    const probes = Array.from({ length: MUSIC_LETTER_JUMP_PROBES }, (_, n) =>
      Math.floor(low + step * (n + 1)),
    );
    const titles = await Promise.all(
      probes.map(async (index) => (await fetchTitles(index, 1))[0]),
    );
    // No title there means the list got shorter since `total` was read.
    const last = titles.findLastIndex(
      (title) => title !== undefined && isBefore(title),
    );
    high = probes[last + 1] ?? high;
    low = last < 0 ? low : probes[last] + 1;
  }

  if (high <= low) return low;
  // From the last title before the letter, not up to the first one after it: a
  // letter only the server folds, like "Ŋ", reads as past Z here.
  const titles = await fetchTitles(low, high - low);
  return low + titles.findLastIndex(isBefore) + 1;
};
