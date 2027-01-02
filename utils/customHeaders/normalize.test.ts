import {
  normalizeCustomHeaders,
  refusedHeaderName,
  refusedHeaderNames,
  refusedInHeaderName,
  refusedInHeaderValue,
  typedHeaders,
  usableCustomHeaders,
} from "./normalize";

describe("normalizeCustomHeaders", () => {
  test("keeps enabled headers and trims them", () => {
    expect(
      normalizeCustomHeaders([
        { key: " CF-Access-Client-Id ", value: " id-value ", enabled: true },
      ]),
    ).toEqual({ "CF-Access-Client-Id": "id-value" });
  });

  test("drops disabled, blank and value-less headers", () => {
    expect(
      normalizeCustomHeaders([
        { key: "X-Disabled", value: "value", enabled: false },
        { key: "   ", value: "value", enabled: true },
        { key: "X-Empty", value: "   ", enabled: true },
      ]),
    ).toEqual({});
  });

  test("drops malformed names and control characters in values", () => {
    expect(
      normalizeCustomHeaders([
        { key: "Bad Header", value: "value", enabled: true },
        { key: "X-Injected", value: "value\r\nX-Other: 1", enabled: true },
      ]),
    ).toEqual({});
  });

  test("drops session headers so the Jellyfin credentials survive", () => {
    expect(
      normalizeCustomHeaders([
        { key: "authorization", value: "Basic abc", enabled: true },
        { key: "X-Emby-Token", value: "abc", enabled: true },
        { key: "X-Emby-Authorization", value: "abc", enabled: true },
        { key: "X-Kept", value: "1", enabled: true },
      ]),
    ).toEqual({ "X-Kept": "1" });
  });

  test("keeps the first of case-insensitively duplicated names", () => {
    expect(
      normalizeCustomHeaders([
        { key: "X-Token", value: "first", enabled: true },
        { key: "x-token", value: "second", enabled: true },
      ]),
    ).toEqual({ "X-Token": "first" });
  });

  test("tolerates missing and malformed stored entries", () => {
    expect(
      normalizeCustomHeaders([
        null as never,
        { key: 1 as never, value: "v", enabled: true },
        { key: "X-Ok", value: 2 as never, enabled: true },
      ]),
    ).toEqual({});
    expect(normalizeCustomHeaders(undefined)).toEqual({});
    expect(normalizeCustomHeaders(null)).toEqual({});
  });
});

describe("usableCustomHeaders", () => {
  test("keeps only the rows that would be sent", () => {
    const rows = [
      { key: "CF-Access-Client-Id", value: "id", enabled: true },
      { key: "CF-Access-Client-Secret", value: "", enabled: true },
      { key: "X-Disabled", value: "value", enabled: false },
    ];

    expect(usableCustomHeaders(rows)).toEqual([rows[0]]);
  });

  test("keeps the first row of a duplicated name, matching what is sent", () => {
    const rows = [
      { key: "X-Token", value: "first", enabled: true },
      { key: "x-token", value: "second", enabled: true },
      { key: " X-Token ", value: "third", enabled: true },
    ];

    expect(usableCustomHeaders(rows)).toEqual([rows[0]]);
  });

  test("returns nothing for an empty editor", () => {
    expect(usableCustomHeaders([])).toEqual([]);
    expect(usableCustomHeaders(undefined)).toEqual([]);
  });
});

// OkHttp takes a tab and printable ASCII in a value, and throws on the rest.
describe("the first character a header cannot carry", () => {
  test.each([
    ["clé", "é"],
    ["10 €", "€"],
    ["key 🔑", "🔑"],
    ["it’s", "’"],
    // Nothing to see on screen: said by its code.
    ["a\u00a0b", "U+00A0"],
    ["a\nb", "U+000A"],
    ["a\u200bb", "U+200B"],
    ["a\u2066b", "U+2066"],
    ["a\u2069b", "U+2069"],
    ["a\ufe0fb", "U+FE0F"],
    ["cle\u0301", "U+0301"],
  ])("in the value %j", (value, refused) => {
    expect(refusedInHeaderValue(value)).toBe(refused);
  });

  test.each(["", "Bearer abc.DEF-123=", "a\tb ~!", "\u00a0abc\n"])(
    "none in %j, as it is sent",
    (value) => {
      expect(refusedInHeaderValue(value)).toBeUndefined();
    },
  );

  test("in a name, where a space is one too", () => {
    expect(refusedInHeaderName("X-Clé")).toBe("é");
    expect(refusedInHeaderName("X Key")).toBe("U+0020");
    expect(refusedInHeaderName(" X-Api-Key ")).toBeUndefined();
  });

  test("names the header left out of the requests for it", () => {
    const plain = { key: "X-Plain", value: "abc", enabled: true };
    const accent = { key: "X-Accent", value: "clé", enabled: true };

    expect(normalizeCustomHeaders([plain, accent])).toEqual({
      "X-Plain": "abc",
    });
    expect(refusedHeaderName([plain, accent])).toBe("X-Accent");
    expect(refusedHeaderName([plain])).toBeUndefined();
    expect(refusedHeaderName([{ ...accent, enabled: false }])).toBeUndefined();
    expect(refusedHeaderName(undefined)).toBeUndefined();
    // Half filled in: there is no header to name yet.
    expect(refusedHeaderName([{ ...accent, key: " " }, accent])).toBe(
      "X-Accent",
    );
  });
});

describe("refusedHeaderNames", () => {
  const accent = { key: "X-Accent", value: "clé", enabled: true };

  test("names each header left out for a character, once", () => {
    expect(
      refusedHeaderNames([
        accent,
        { key: "X-Plain", value: "abc", enabled: true },
        { key: " X-Two ", value: "é", enabled: true },
        accent,
      ]),
    ).toEqual(["X-Accent", "X-Two"]);
  });

  test("names none for a row turned off, half filled in, or none at all", () => {
    expect(refusedHeaderNames([{ ...accent, enabled: false }])).toEqual([]);
    expect(refusedHeaderNames([{ ...accent, key: " " }])).toEqual([]);
    expect(refusedHeaderNames(undefined)).toEqual([]);
  });
});

describe("typedHeaders", () => {
  const plain = { key: "X-Plain", value: "abc", enabled: true };
  const accent = { key: "X-Accent", value: "clé", enabled: true };
  const blank = { key: "X-Blank", value: "", enabled: true };

  test("leaves the saved ones alone when nothing typed can be used", () => {
    expect(typedHeaders([])).toBeUndefined();
    expect(typedHeaders([blank])).toBeUndefined();
  });

  test("leaves out a row half filled in", () => {
    expect(typedHeaders([plain, blank])).toEqual([plain]);
  });

  test("keeps the one that cannot be sent, for the check to name it", () => {
    expect(typedHeaders([plain, blank, accent])).toEqual([plain, accent]);
  });
});
