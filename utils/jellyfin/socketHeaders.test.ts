import { stubReactNative } from "@/test-utils/reactNative";
import { withoutValuesRefusedBySocket } from "./socketHeaders";

afterEach(() => stubReactNative());

const HEADERS = {
  "X-Plain": "invented value\t1~",
  "X-Accent": "cl\u00e9",
  "X-Euro": "\u20ac",
  "X-Delete": "a\u007f",
};

test("Android leaves out the values OkHttp refuses", () => {
  stubReactNative({ OS: "android" });
  expect(withoutValuesRefusedBySocket(HEADERS)).toEqual({
    "X-Plain": HEADERS["X-Plain"],
  });
});

test("Android keeps a header whatever its name", () => {
  stubReactNative({ OS: "android" });
  const headers = { constructor: "invented", prototype: "invented" };
  expect(withoutValuesRefusedBySocket(headers)).toEqual(headers);
});

test("iOS sends them all", () => {
  stubReactNative({ OS: "ios" });
  expect(withoutValuesRefusedBySocket(HEADERS)).toBe(HEADERS);
});
