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
  "a|b|big|center|cite|code|del|em|font|i|img|ins|mark|s|small|span|strike|strong|sub|sup|tt|u";
const BLOCKS =
  "article|blockquote|dd|div|dl|dt|h[1-6]|hr|li|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul";
// Those a tag can have without a value.
const FLAGS = "compact|hidden|ismap|itemscope|noshade|nowrap|reversed";
// What follows a tag's name. An attribute that is none of those has a value, so
// that the "x<p and y>0" of a sentence is no tag, and a quoted ">" does not end
// one.
const REST = `(?:\\s+(?:${FLAGS}))*(?:\\s+[\\w:-]+\\s*=(?:"[^"]*"|'[^']*'|[^<>"'])*|\\s*/?)>`;
const TAG = new RegExp(`</?(?:br|${INLINE}|${BLOCKS})${REST}`, "gi");
// The spaces before a tag are only looked at from the first one on: from each of
// them, a long run took seconds.
const TAGS = new RegExp(`(?<!\\s)\\s*(?:${TAG.source}\\s*)+`, "gi");
const LINE_BREAKS = /(?<![ \t])(?:[ \t]*<br>[ \t]*(?:\r?\n)?)+/g;
const BLOCK = new RegExp(`^</?(?:${BLOCKS})\\b`, "i");
const isBlock = (tag: string) => BLOCK.test(tag);
const isBreak = (tag: string) => /^<br/i.test(tag);

// Whether the text after the tags is the first of a list item: one of the items
// they open is still open at their end.
const startsItem = (tags: string[]) => {
  const lists = [false];
  for (const tag of tags) {
    if (/^<[ou]l/i.test(tag)) lists.push(false);
    else if (/^<\/[ou]l/i.test(tag)) {
      lists.pop();
      if (!lists.length) lists.push(false);
    } else if (/^<\/?li/i.test(tag)) lists[lists.length - 1] = tag[1] !== "/";
  }
  return lists.includes(true);
};

// What the tags between two texts leave of themselves. Blocks that begin or end
// there are one new line. So is a break right before them, as it ends the line
// they would end; any other is a line of its own.
const tagsAsText = (run: string, start: number, text: string) => {
  if (start + run.length === text.length) return "";
  const tags = run.match(TAG)!;
  const firstBlock = tags.findIndex(isBlock);
  if (firstBlock === -1)
    return run
      .replace(TAG, (tag) => (isBreak(tag) ? "<br>" : ""))
      .replace(LINE_BREAKS, (some) =>
        "\n".repeat(some.split("<br>").length - 1),
      );
  const breaks = tags.filter(isBreak).length;
  const empty = tags.slice(0, firstBlock).some(isBreak) ? breaks - 1 : breaks;
  return "\n".repeat(1 + empty) + (startsItem(tags) ? "• " : "");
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
    .replace(TAGS, tagsAsText)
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
