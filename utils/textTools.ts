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
  "a|article|b|big|blockquote|br|center|cite|code|dd|del|div|dl|dt|em|font|h[1-6]|hr|i|img|ins|li|mark|ol|p|pre|s|section|small|span|strike|strong|sub|sup|tt|u|ul";
// Those a tag can have without a value.
const FLAGS = "compact|hidden|ismap|itemscope|noshade|nowrap|reversed";
// What follows a tag's name. An attribute that is none of those has a value, so
// that the "x<p and y>0" of a sentence is no tag, and a quoted ">" does not end
// one.
const REST = `(?:\\s+(?:${FLAGS}))*(?:\\s+[\\w:-]+\\s*=(?:"[^"]*"|'[^']*'|[^<>"'])*|\\s*/?)>`;
// The spaces before a tag are only looked at from the first one on: from each of
// them, a long run took seconds.
const LINE_BREAK = new RegExp(`<br${REST}`, "gi");
const LINE_BREAKS = new RegExp(
  `(?<![ \\t])(?:[ \\t]*${LINE_BREAK.source}[ \\t]*(?:\\r?\\n)?)+`,
  "gi",
);
// One or more blocks that begin or end at the same place are one new line.
const BLOCK = new RegExp(
  `(?<!\\s)\\s*(?:<(?:/li|/?(?:article|blockquote|dd|div|dl|dt|h[1-6]|hr|ol|p|pre|section|ul))${REST}\\s*)+`,
  "gi",
);
const LIST_ITEM = new RegExp(`(?<!\\s)\\s*<li${REST}\\s*`, "gi");
const ANY_TAG = new RegExp(`</?(?:${TAGS})${REST}`, "gi");
// The names of the characters from 160 on, in their order.
const LATIN =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const NAMED = new Map([
  ...LATIN.split(" ").map(
    (name, index) => [name, String.fromCharCode(160 + index)] as const,
  ),
  ...Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    lsquo: "‘",
    rsquo: "’",
    sbquo: "‚",
    ldquo: "“",
    rdquo: "”",
    bdquo: "„",
    lsaquo: "‹",
    rsaquo: "›",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    bull: "•",
    euro: "€",
    trade: "™",
    OElig: "Œ",
    oelig: "œ",
    Scaron: "Š",
    scaron: "š",
  }),
]);
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,7}));/gi;

// Half of a pair is no character of its own.
const isSurrogate = (code: number) => code >= 0xd800 && code <= 0xdfff;
const character = (code: number, entity: string) =>
  code > 0 && code <= 0x10ffff && !isSurrogate(code)
    ? String.fromCodePoint(code)
    : entity;

/**
 * A description as plain text. Some metadata plugins hand over HTML, which
 * Jellyfin passes on as it is.
 */
export const plainText = (text: string): string =>
  text
    .replace(LINE_BREAKS, (tags) => "\n".repeat(tags.match(LINE_BREAK)!.length))
    .replace(BLOCK, "\n")
    .replace(LIST_ITEM, "\n• ")
    .replace(ANY_TAG, "")
    // After the tags, so that an escaped "<b>" stays the text it stands for.
    .replace(ENTITY, (entity, decimal, hex, name) => {
      if (name)
        return NAMED.get(name) ?? NAMED.get(name.toLowerCase()) ?? entity;
      return character(
        decimal ? Number(decimal) : Number.parseInt(hex, 16),
        entity,
      );
    })
    .trim();
