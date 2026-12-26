// The real log is under test, not the silent double `test-utils/unitSetup.ts` installs.
jest.unmock("@/utils/log");

import * as Sentry from "@sentry/react-native";
import { AxiosError } from "axios";
import {
  MAX_SYSTEM_LOG_LINE_BYTES,
  SYSTEM_LOG_CUT_MARKER,
  UNRENDERABLE_LOG_VALUE,
} from "@/constants/Logs";
import { write } from "@/modules/system-log";
import { clearMmkv } from "@/test-utils/mmkv";
import { readFromLog, writeToLog } from "./log";
import { scrubDeep } from "./sentry";

const writeMock = jest.mocked(write);

beforeEach(() => clearMmkv());

describe("writeToLog and the system log", () => {
  test("sends the system log the same redacted text it stores", () => {
    writeToLog("INFO", "GET https://jf.example.com/Items?api_key=SECRET123", {
      url: "https://jf.example.com/Videos/1/stream?ApiKey=SECRET456",
    });

    const [stored] = readFromLog();
    expect(JSON.stringify(stored)).not.toMatch(/SECRET/);
    expect(writeMock).toHaveBeenCalledTimes(1);
    const [level, line] = writeMock.mock.calls[0];
    expect(level).toBe("INFO");
    expect(line).not.toMatch(/SECRET/);
    expect(line).toBe(
      `[INFO] ${stored.message} ${JSON.stringify(stored.data)}`,
    );
  });

  // The app's beforeBreadcrumb hook scrubs a breadcrumb in place, and Sentry
  // hands it the message itself: a caught object used to be rewritten there.
  test("Sentry's scrubbing changes neither a caught object nor the log lines", () => {
    jest.mocked(Sentry.addBreadcrumb).mockImplementationOnce((breadcrumb) => {
      scrubDeep({ ...breadcrumb });
    });
    const caught = { at: "https://jf.example.com/Items", server: "10.0.0.2" };
    writeToLog("ERROR", caught as unknown as string);

    expect(Sentry.addBreadcrumb).toHaveBeenCalledTimes(1);
    expect(caught).toEqual({
      at: "https://jf.example.com/Items",
      server: "10.0.0.2",
    });
    expect(readFromLog()[0].message).toEqual(caught);
    expect(writeMock.mock.calls[0][1]).toBe(
      `[ERROR] ${JSON.stringify(caught)}`,
    );
  });

  test("an entry without data is the level and the message", () => {
    writeToLog("WARN", "slow");
    expect(writeMock).toHaveBeenCalledWith("WARN", "[WARN] slow");
  });

  test("a debug entry is passed on with its level, for the native side to persist", () => {
    writeToLog("DEBUG", "sync");
    expect(writeMock).toHaveBeenCalledWith("DEBUG", "[DEBUG] sync");
  });

  test("an error goes at error level", () => {
    writeToLog("ERROR", "boom");
    expect(writeMock).toHaveBeenCalledWith("ERROR", "[ERROR] boom");
  });

  const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

  test("a line past the limit is cut with a marker", () => {
    writeToLog("INFO", "x".repeat(5000));
    const line = writeMock.mock.calls[0][1];
    expect(byteLength(line)).toBe(MAX_SYSTEM_LOG_LINE_BYTES);
    expect(line.endsWith(SYSTEM_LOG_CUT_MARKER)).toBe(true);
    expect(readFromLog()[0].message).toHaveLength(5000);
  });

  // Measured on iOS 27.3: past 1015 bytes the system cuts the line itself, and
  // the marker goes with the end.
  test.each([
    ["ASCII", "x"],
    ["CJK", "字"],
  ])("a cut %s line fits what iOS keeps of it", (_name, char) => {
    writeToLog("INFO", char.repeat(5000));
    expect(byteLength(writeMock.mock.calls[0][1])).toBeLessThanOrEqual(1015);
  });

  // 400 CJK characters are 1200 bytes.
  test("the limit counts UTF-8 bytes, not characters", () => {
    writeToLog("INFO", "字".repeat(400));
    const line = writeMock.mock.calls[0][1];
    expect(byteLength(line)).toBeLessThanOrEqual(MAX_SYSTEM_LOG_LINE_BYTES);
    expect(line.endsWith(SYSTEM_LOG_CUT_MARKER)).toBe(true);
    expect(line.startsWith("[INFO] 字字")).toBe(true);
  });

  test("a line of exactly the limit stays whole", () => {
    const message =
      "字".repeat(300) + "x".repeat(MAX_SYSTEM_LOG_LINE_BYTES - 907);
    writeToLog("INFO", message);
    const line = writeMock.mock.calls[0][1];
    expect(byteLength(line)).toBe(MAX_SYSTEM_LOG_LINE_BYTES);
    expect(line).toBe(`[INFO] ${message}`);
  });

  test("a cut never splits a surrogate pair", () => {
    // 4-byte code points: every cut position lands next to one.
    for (let pad = 0; pad < 4; pad++) {
      writeMock.mockClear();
      writeToLog("INFO", "x".repeat(pad) + "😀".repeat(400));
      const line = writeMock.mock.calls[0][1];
      expect(byteLength(line)).toBeLessThanOrEqual(MAX_SYSTEM_LOG_LINE_BYTES);
      expect(line.endsWith(SYSTEM_LOG_CUT_MARKER)).toBe(true);
      expect(line).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
      );
    }
  });

  // Catch blocks pass whatever they caught as the message, and the stored
  // entry keeps the object.
  test("a message that is an object is written as JSON, not [object Object]", () => {
    writeToLog("ERROR", { code: 7, why: "denied" } as unknown as string);
    expect(writeMock).toHaveBeenCalledWith(
      "ERROR",
      '[ERROR] {"code":7,"why":"denied"}',
    );
  });

  // A caught request serializes its whole config, headers included.
  test("a failed request passed as the message keeps its headers out", () => {
    const error = new AxiosError("Network Error", AxiosError.ERR_NETWORK, {
      url: "https://jf.example.com/Items",
      headers: { Authorization: 'MediaBrowser Token="SECRET"' } as never,
    });
    writeToLog("ERROR", error as unknown as string);

    const line = writeMock.mock.calls[0][1];
    expect(line).not.toContain("SECRET");
    expect(line).toContain("Network Error");
    expect(JSON.stringify(readFromLog())).not.toContain("SECRET");
  });

  test("an error passed as the message says what failed", () => {
    writeToLog("ERROR", new Error("disk full") as unknown as string);
    expect(writeMock.mock.calls[0][1]).toContain('"message":"disk full"');
  });

  test("a message with no JSON form is written as the placeholder", () => {
    writeToLog("ERROR", undefined as unknown as string);
    expect(writeMock).toHaveBeenCalledWith(
      "ERROR",
      `[ERROR] ${UNRENDERABLE_LOG_VALUE}`,
    );
  });

  test("a native write that throws does not throw from writeToLog", () => {
    writeMock.mockImplementationOnce(() => {
      throw new Error("native");
    });
    expect(() => writeToLog("ERROR", "still stored")).not.toThrow();
    expect(readFromLog()).toHaveLength(1);
  });
});
