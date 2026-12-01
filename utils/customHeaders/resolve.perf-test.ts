import { measureFunction } from "reassure";

// The resolution path under test is the real one, secure store included.
jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);

import { clearSecureStore } from "@/test-utils/secureStore";
import { updateServerCustomHeaders } from "@/utils/secureCredentials";
import { getHeadersForUrl, getJellyfinHeadersForUrl } from "./resolve";
import { bumpCustomHeadersVersion } from "./secureValues";

const SERVER = "https://jellyfin.example.com";
const SEERR = "https://seerr.example.com";

// Every <Image> resolves headers for its URL. The warm path — caches hit,
// only the URL match and a Map read — is the per-image cost; the cold one,
// after the header configuration changed, re-parses the server list and
// re-reads the secure values once.
const IMAGES = 500;
const HEADERS = 8;

const imageUrl = (index: number) =>
  `${SERVER}/Items/item-${index}/Images/Primary?tag=tag-${index}`;

const seedHeaders = () => {
  updateServerCustomHeaders(
    SERVER,
    Array.from({ length: HEADERS }, (_, index) => ({
      key: `X-Proxy-Header-${index}`,
      value: `value-${index}`,
      enabled: true,
    })),
  );
};

test("resolving image headers while the configuration is warm", async () => {
  clearSecureStore();
  seedHeaders();
  const urls = Array.from({ length: IMAGES }, (_, index) => imageUrl(index));

  await measureFunction(
    () => {
      for (const url of urls) getJellyfinHeadersForUrl(url, SERVER);
      for (const url of urls) {
        getHeadersForUrl(url, {
          jellyfinBaseUrl: SERVER,
          seerrBaseUrl: SEERR,
        });
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("re-reading headers after the configuration changed", async () => {
  clearSecureStore();
  seedHeaders();

  // Each invalidation is what a settings save costs the next image to render:
  // the server list is re-parsed and every secure value re-read once.
  await measureFunction(
    () => {
      for (let change = 0; change < 300; change++) {
        bumpCustomHeadersVersion();
        getJellyfinHeadersForUrl(imageUrl(change), SERVER);
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
