import { MIN_REDACTED_HEADER_VALUE_LENGTH } from "@/constants/Privacy";
import {
  normalizeCustomHeaders,
  usableCustomHeaders,
} from "./customHeaders/normalize";
import { redactHeaderValues, rememberHeaderValue } from "./redactHeaderValues";

// Every value is invented.
const row = (value: string) => [
  { key: "X-Gateway-Token", value, enabled: true },
];

describe("the value OkHttp quotes when it refuses a header", () => {
  // The header was never seen by the gate in this session: a log stored by an
  // earlier build, or a request the native side sends on its own.
  test.each([
    [
      "expo/fetch",
      "fetch failed: java.lang.IllegalArgumentException: Unexpected char 0xe9 at 2 in X-Probe value: clé",
      "fetch failed: java.lang.IllegalArgumentException: Unexpected char 0xe9 at 2 in X-Probe value: [redacted]",
    ],
    [
      "a value with spaces, quotes and a colon",
      'Unexpected char 0xe9 at 2 in X-Probe value: clé "one": two, three',
      "Unexpected char 0xe9 at 2 in X-Probe value: [redacted]",
    ],
    [
      "a stack, whose other lines stay",
      "Error: Unexpected char 0x20ac at 0 in X-Probe value: €uro\n    at start (index.js:1:2)",
      "Error: Unexpected char 0x20ac at 0 in X-Probe value: [redacted]\n    at start (index.js:1:2)",
    ],
  ])("%s", (_, message, redacted) => {
    expect(redactHeaderValues(message)).toBe(redacted);
  });
});

describe("a value that was put on a request", () => {
  test("is known from the gate every one of them goes through", () => {
    normalizeCustomHeaders(row("invented-gate-0"));
    expect(redactHeaderValues("got invented-gate-0")).toBe("got [redacted]");
  });

  // The sign-in form filters its rows at every key pressed.
  test("is not known from what is typed before it", () => {
    usableCustomHeaders(row("Bearer"));
    usableCustomHeaders(row("Bearer invented-typed"));
    expect(redactHeaderValues("a Bearer token")).toBe("a Bearer token");
  });

  test("is taken out of any message", () => {
    rememberHeaderValue("invented-sécret-1");
    expect(redactHeaderValues("got <invented-sécret-1> twice")).toBe(
      "got <[redacted]> twice",
    );
  });

  test.each([
    ["without its spaces", "word one sécret", "wordonesécret"],
    ["percent-encoded", "sécret/two+2", "s%C3%A9cret%2Ftwo%2B2"],
    [
      "percent-encoded in lower case",
      "sécret/three+3",
      "s%c3%a9cret%2fthree%2b3",
    ],
    ["escaped in JSON", 'four"sécret\\4', 'four\\"sécret\\\\4'],
    ["as UTF-8 read as Latin-1", "sécret-five", "sÃ©cret-five"],
    ["without its scheme", "Bearer invented-six-6", "invented-six-6"],
    ["with characters a pattern reads", "a.b*c(d)[e]$^", "a.b*c(d)[e]$^"],
  ])("%s", (_, value, derived) => {
    rememberHeaderValue(value);
    expect(redactHeaderValues(`before ${derived} after`)).toBe(
      "before [redacted] after",
    );
  });

  test("goes whole when a shorter one is part of it", () => {
    rememberHeaderValue("invented-seven");
    rememberHeaderValue("invented-seven-and-more");
    expect(redactHeaderValues("x invented-seven-and-more x")).toBe(
      "x [redacted] x",
    );
  });

  test("is still known once it was changed for another", () => {
    rememberHeaderValue("invented-old-8");
    rememberHeaderValue("invented-new-8");
    expect(redactHeaderValues("invented-old-8")).toBe("[redacted]");
  });

  test("stays when it is too short to be told from ordinary text", () => {
    const short = "true!".padEnd(MIN_REDACTED_HEADER_VALUE_LENGTH - 1, "!");
    rememberHeaderValue("a");
    rememberHeaderValue(short);
    expect(redactHeaderValues(`a table, ${short}`)).toBe(`a table, ${short}`);

    const longEnough = "z".repeat(MIN_REDACTED_HEADER_VALUE_LENGTH);
    rememberHeaderValue(longEnough);
    expect(redactHeaderValues(longEnough)).toBe("[redacted]");
  });
});

test("a value that cannot be encoded does not throw", () => {
  expect(() => rememberHeaderValue("lone \ud800 surrogate")).not.toThrow();
  expect(redactHeaderValues("lone \ud800 surrogate")).toBe("[redacted]");
});
