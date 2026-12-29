import { Platform } from "react-native";
import { APP_VERSION } from "@/utils/version";
import { withUserAgent } from "./userAgent";

const setPlatform = (os: typeof Platform.OS, version: string, isTV = false) => {
  jest.replaceProperty(Platform, "OS", os);
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(isTV);
  jest.spyOn(Platform, "Version", "get").mockReturnValue(version);
};

afterEach(() => jest.restoreAllMocks());

describe("withUserAgent", () => {
  test.each([
    ["iOS", false],
    ["tvOS", true],
  ])("names the app and its version on %s", (name, isTV) => {
    setPlatform("ios", "27.2", isTV);

    expect(withUserAgent({ "cf-access-client-id": "abc" })).toEqual({
      "User-Agent": `Streamyfin/${APP_VERSION} (${name} 27.2)`,
      "cf-access-client-id": "abc",
    });
  });

  test("leaves Android alone, where OkHttp already sends one", () => {
    setPlatform("android", "36");
    const headers = {};

    expect(withUserAgent(headers)).toBe(headers);
  });

  test.each(["User-Agent", "user-agent"])(
    "leaves a %s the user configured as a custom header alone",
    (name) => {
      setPlatform("ios", "27.2");
      const headers = { [name]: "Gateway/1.0" };

      expect(withUserAgent(headers)).toBe(headers);
    },
  );
});
