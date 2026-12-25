import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { makeApi } from "@/test-utils/jellyfinApi";

const mockSavedServer = "https://saved.example.com";
jest.mock("@/utils/customHeaders", () => {
  const double = jest
    .requireActual("@/test-utils/customHeaders")
    .customHeadersModule();
  return {
    ...double,
    getHeadersForUrl: (
      url: string,
      { jellyfinBaseUrl }: { jellyfinBaseUrl?: string },
    ) =>
      double.getJellyfinHeadersForUrl(url, jellyfinBaseUrl) ??
      double.getJellyfinHeadersForUrl(url, mockSavedServer),
  };
});

import { transferHeaders } from "./address";

const SERVER = "https://jellyfin.example.com";
const AUTHORIZATION = {
  Authorization: 'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
};
const PROXY = { "X-Proxy-Auth": "proxy" };

beforeEach(() => setJellyfinHeaders());

describe("the headers of a transfer", () => {
  test.each([
    ["the token of the session", `${SERVER}/a.mp4?ApiKey=SECRET_TOKEN`],
    ["the older name of that token", `${SERVER}/a.mp4?api_key=SECRET_TOKEN`],
    ["no token", `${SERVER}/a.mp4?VideoBitrate=8000000`],
  ])("carry Authorization to the server, for a link with %s", (_label, url) => {
    expect(transferHeaders(url, makeApi())).toEqual(AUTHORIZATION);
  });

  test("carry the proxy headers next to Authorization", () => {
    setJellyfinHeaders(PROXY);
    expect(
      transferHeaders(`${SERVER}/a.mp4?ApiKey=SECRET_TOKEN`, makeApi()),
    ).toEqual({ ...PROXY, ...AUTHORIZATION });
  });

  test("never carry Authorization to another host", () => {
    setJellyfinHeaders(PROXY);
    expect(
      transferHeaders("https://other.example/a.mp4", makeApi()),
    ).toBeUndefined();
  });

  // The header wins over the token in the link: the file would be asked for with the rights of
  // whoever is signed in now.
  test("leave Authorization out for the link of another account", () => {
    expect(
      transferHeaders(`${SERVER}/a.mp4?ApiKey=OTHER_TOKEN`, makeApi()),
    ).toBeUndefined();
  });

  test("still carry the proxy headers of a saved server when signed out", () => {
    setJellyfinHeaders(PROXY);
    expect(transferHeaders(`${mockSavedServer}/a.mp4`, null)).toEqual(PROXY);
  });
});
