/*
 * Truncate a text longer than a certain length
 */
export const tc = (text: string | null | undefined, length = 20) => {
  if (!text) return "";
  return text.length > length ? `${text.substr(0, length)}...` : text;
};

// The tags descriptions come with. Named one by one, so that a word somebody
// put in angle brackets is left alone.
const TAGS =
  "a|b|blockquote|br|center|div|em|font|h[1-6]|hr|i|img|li|ol|p|s|small|span|strong|sub|sup|u|ul";
// What follows a tag's name. The first attribute has a value, so that the
// "x<p and y>0" of a sentence is no tag, and a quoted ">" does not end one.
const REST = `(?:\\s+[\\w:-]+\\s*=(?:"[^"]*"|'[^']*'|[^<>"'])*)?\\s*/?>`;
const LINE_BREAK = new RegExp(`[ \\t]*<br${REST}[ \\t]*(?:\\r?\\n)?`, "gi");
// One or more blocks that begin or end at the same place are one new line.
const BLOCK = new RegExp(
  `\\s*(?:<(?:/li|/?(?:blockquote|div|h[1-6]|hr|ol|p|ul))${REST}\\s*)+`,
  "gi",
);
const LIST_ITEM = new RegExp(`<li${REST}\\s*`, "gi");
const ANY_TAG = new RegExp(`</?(?:${TAGS})${REST}`, "gi");
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};
const ENTITY = new RegExp(
  `&(?:#(\\d{1,7})|#x([\\da-f]{1,6})|(${Object.keys(NAMED).join("|")}));`,
  "gi",
);

const character = (code: number, entity: string) =>
  code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;

/**
 * A description as plain text. Some metadata plugins hand over HTML, which
 * Jellyfin passes on as it is.
 */
export const plainText = (text: string): string =>
  text
    .replace(LINE_BREAK, "\n")
    .replace(BLOCK, "\n")
    .replace(LIST_ITEM, "• ")
    .replace(ANY_TAG, "")
    // After the tags, so that an escaped "<b>" stays the text it stands for.
    .replace(ENTITY, (entity, decimal, hex, name) => {
      if (name) return NAMED[name.toLowerCase()];
      return character(
        decimal ? Number(decimal) : Number.parseInt(hex, 16),
        entity,
      );
    })
    .trim();
