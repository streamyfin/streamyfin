import { redirectedAddress } from "./redirectedAddress";

const ASKED = "https://media.example.com/System/Info/Public";

test.each([
  ["another name", ASKED, "https://www.media.example.com/x"],
  ["another port", ASKED, "https://media.example.com:8443/x"],
  ["https on its own port", "http://nas:8096/x", "https://nas:8920/x"],
])("names the server a redirect led to: %s", (_, asked, answered) => {
  expect(redirectedAddress(asked, answered)).toBe(new URL(answered).origin);
});

// An address given with http:// is asked with the headers at once, in clear text. Without it,
// http is only tried when https does not answer.
test.each([
  ["another name", "http://www.media.example.com/x", "www.media.example.com"],
  ["another port", "http://media.example.com:8096/x", "media.example.com:8096"],
])("does not suggest http once on https: %s", (_, answered, address) => {
  expect(redirectedAddress(ASKED, answered)).toBe(address);
});

test.each([
  ["the same address", ASKED, ASKED],
  ["the same address over http", ASKED, "http://media.example.com/x"],
  ["another path", ASKED, "https://media.example.com/login"],
  ["another spelling", ASKED, "https://MEDIA.example.com:443/x"],
  [
    "http to https",
    "http://media.example.com/x",
    "https://media.example.com/x",
  ],
  ["no address given", ASKED, undefined],
  ["an unreadable one", ASKED, "about:"],
])("says nothing for %s", (_, asked, answered) => {
  expect(redirectedAddress(asked, answered)).toBeUndefined();
});
