/*
 * Truncate a text longer than a certain length
 */
export const tc = (text: string | null | undefined, length = 20) => {
  if (!text) return "";
  return text.length > length ? `${text.substr(0, length)}...` : text;
};

// The tags descriptions come with. Named one by one, so that a word somebody
// put in angle brackets is left alone.
const INLINE =
  "a|b|big|br|center|cite|code|del|em|font|i|img|ins|mark|s|small|span|strike|strong|sub|sup|tt|u";
const BLOCKS =
  "article|blockquote|dd|div|dl|dt|h[1-6]|hr|li|ol|p|pre|section|ul";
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
const INLINE_TAG = new RegExp(`</?(?:${INLINE})${REST}`, "gi");
const BLOCK_TAG = new RegExp(`</?(?:${BLOCKS})${REST}`, "gi");
const BLOCK_RUN = new RegExp(`(?<!\\s)\\s*(?:${BLOCK_TAG.source}\\s*)+`, "gi");
// A line break the text asks for. Kept apart from the new lines of the source,
// which mean nothing next to a block, until the blocks are read.
const BREAK = "\v";
const countBreaks = (text: string) => text.split(BREAK).length - 1;

// Blocks that begin or end at the same place are one new line. So is a break
// right before them, as it ends the line they would end; any other is a line of
// its own.
const blockLines = (run: string) => {
  const [before, ...after] = run.split(BLOCK_TAG);
  const empty =
    Math.max(0, countBreaks(before) - 1) + countBreaks(after.join(""));
  return "\n".repeat(1 + empty) + (/<li\b/i.test(run) ? "• " : "");
};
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
    .replace(LINE_BREAKS, (tags) =>
      BREAK.repeat(tags.match(LINE_BREAK)!.length),
    )
    .replace(INLINE_TAG, "")
    .replace(BLOCK_RUN, blockLines)
    .replaceAll(BREAK, "\n")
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
