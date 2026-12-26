import { sameServerAddress } from "./sameAddress";

describe("sameServerAddress", () => {
  test.each([
    ["the same text", "https://seerr.test", "https://seerr.test"],
    ["a trailing slash", "https://seerr.test/", "https://seerr.test"],
    ["the host's case", "https://Seerr.TEST", "https://seerr.test"],
    ["the scheme's case", "HTTPS://seerr.test", "https://seerr.test"],
    ["https's own port", "https://seerr.test:443", "https://seerr.test"],
    ["http's own port", "http://seerr.test:80/", "http://seerr.test"],
    ["spaces around", " https://seerr.test ", "https://seerr.test"],
    [
      "a slash after a path",
      "https://nas.test/seerr/",
      "https://nas.test/seerr",
    ],
    ["the same IPv6 text", "http://[fd00::1]:5055", "http://[fd00::1]:5055"],
    [
      "a slash after an IPv6 host",
      "http://[fd00::1]:5055/",
      "http://[fd00::1]:5055",
    ],
    ["an IPv6 host's case", "http://[FD00::1]", "http://[fd00::1]:80"],
  ])("takes %s for the same server", (_what, a, b) => {
    expect(sameServerAddress(a, b)).toBe(true);
    expect(sameServerAddress(b, a)).toBe(true);
  });

  test.each([
    ["another host", "https://own.test", "https://seerr.test"],
    ["a longer host", "https://seerr.test.evil", "https://seerr.test"],
    ["another scheme", "http://seerr.test", "https://seerr.test"],
    ["another port", "https://seerr.test:5055", "https://seerr.test"],
    ["another path", "https://nas.test/other", "https://nas.test/seerr"],
    [
      "a path in another case",
      "https://nas.test/Seerr",
      "https://nas.test/seerr",
    ],
    [
      "the host as credentials",
      "https://seerr.test@own.test",
      "https://seerr.test",
    ],
    ["another IPv6 host", "http://[fd00::2]:5055", "http://[fd00::1]:5055"],
    ["no scheme", "seerr.test", "https://seerr.test"],
  ])("takes %s for another server", (_what, a, b) => {
    expect(sameServerAddress(a, b)).toBe(false);
    expect(sameServerAddress(b, a)).toBe(false);
  });

  test.each([
    [undefined, undefined],
    ["", ""],
    [undefined, "https://seerr.test"],
    [null, "https://seerr.test"],
  ])("never matches a missing address (%p, %p)", (a, b) => {
    expect(sameServerAddress(a, b)).toBe(false);
    expect(sameServerAddress(b, a)).toBe(false);
  });
});
