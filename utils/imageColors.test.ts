import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import type * as ImageColorsType from "react-native-image-colors";
import { fakeFiles } from "@/test-utils/fileSystem";
import { extractImageColor } from "./imageColors";

// The library decodes the image in native code; this spec gives it the answer each platform would.
jest.mock("react-native-image-colors", () => ({
  __esModule: true,
  getColors: jest.fn(),
}));

const getColors = jest.mocked(
  (require("react-native-image-colors") as typeof ImageColorsType).getColors,
);

const POSTER = "https://jellyfin.example/Items/1/Images/Primary";

beforeEach(() => {
  getColors.mockReset();
});

describe("extractImageColor", () => {
  // The library's own request would take them along a redirect.
  test("with custom headers the image is downloaded with them, and read from the phone", async () => {
    const server = new MockAdapter(axios);
    server.onGet(POSTER).reply(200, new ArrayBuffer(4));
    getColors.mockResolvedValue({
      platform: "ios",
      background: "#111111",
      primary: "#222222",
      secondary: "#333333",
      detail: "#5AA2C4",
      quality: "low",
    });
    const headers = { "X-Gateway-Token": "bench" };

    await expect(extractImageColor(POSTER, headers)).resolves.toBe("#5AA2C4");
    expect(server.history.get[0]).toMatchObject({ url: POSTER, headers });
    expect(getColors).toHaveBeenCalledWith(expect.stringMatching(/^file:/), {
      fallback: "#fff",
      cache: false,
    });
    expect(fakeFiles.remaining()).toEqual([]);
    server.restore();
  });

  test("with no custom headers the request grows no headers key", async () => {
    getColors.mockResolvedValue({
      platform: "android",
      dominant: "#D9822B",
      average: "#000000",
      vibrant: "#000000",
      darkVibrant: "#000000",
      lightVibrant: "#000000",
      darkMuted: "#000000",
      lightMuted: "#000000",
      muted: "#000000",
    });

    await expect(extractImageColor(POSTER, {})).resolves.toBe("#D9822B");
    expect(getColors).toHaveBeenCalledWith(POSTER, {
      fallback: "#fff",
      cache: false,
    });
  });

  // Palettes the iOS library read, at the sizes the app asks, from the test library's covers: background, primary,
  // secondary, detail.
  describe("vivid, on iOS", () => {
    test.each([
      [
        "a violet cover, at the bar's size",
        ["#9B4EDC", "#EBB2FB", "#E3FDD7", "#CCB6AD"],
        "#9B4EDC",
      ],
      [
        "the same at the screen's size",
        ["#9A4DDB", "#EBCEFF", "#D7D7B6", "#FFFFFF"],
        "#9A4DDB",
      ],
      [
        "a cover whose background is dark",
        ["#302B28", "#F7B044", "#E46B34", "#968250"],
        "#E46B34",
      ],
      // Its text colors are greys the library tinted: they are not in the picture.
      [
        "a grey cover, at the bar's size,",
        ["#666561", "#F9F9D3", "#C8AFAA", "#FFFFFF"],
        "#666561",
      ],
      [
        "the grey cover at the screen's size",
        ["#656460", "#C8BEAA", "#D2D2F8", "#FFFFFF"],
        "#656460",
      ],
    ])("%s gives its most vivid color", async (_, palette, expected) => {
      const [background, primary, secondary, detail] = palette;
      getColors.mockResolvedValue({
        platform: "ios",
        background,
        primary,
        secondary,
        detail,
        quality: "low",
      });

      await expect(
        extractImageColor(POSTER, {}, { vivid: true }),
      ).resolves.toBe(expected);
    });
  });

  // A swatch the image does not have comes back as the fallback, "#fff".
  describe("vivid, on Android", () => {
    test.each([
      [
        "keeps the most common color when it has one",
        "#283818",
        "#F08020",
        "#283818",
      ],
      ["takes a vivid one over a grey", "#606060", "#F08020", "#F08020"],
      ["leaves a cover in black and white grey", "#606060", "#fff", "#606060"],
    ])("%s", async (_, dominant, vibrant, expected) => {
      getColors.mockResolvedValue({
        platform: "android",
        dominant,
        average: "#606060",
        vibrant,
        darkVibrant: "#fff",
        lightVibrant: "#fff",
        darkMuted: "#fff",
        lightMuted: "#fff",
        muted: "#fff",
      });

      await expect(
        extractImageColor(POSTER, {}, { vivid: true }),
      ).resolves.toBe(expected);
    });
  });
});
