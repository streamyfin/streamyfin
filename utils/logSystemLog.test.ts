// The real log is under test, not the silent double `test-utils/unitSetup.ts` installs.
jest.unmock("@/utils/log");

import { MAX_SYSTEM_LOG_LINE, UNRENDERABLE_LOG_VALUE } from "@/constants/Logs";
import { write } from "@/modules/system-log";
import { clearMmkv } from "@/test-utils/mmkv";
import { readFromLog, writeToLog } from "./log";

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

  test("a line past the limit is cut with a marker", () => {
    writeToLog("INFO", "x".repeat(5000));
    const line = writeMock.mock.calls[0][1];
    expect(line).toHaveLength(MAX_SYSTEM_LOG_LINE);
    expect(line.endsWith("[cut]")).toBe(true);
    expect(readFromLog()[0].message).toHaveLength(5000);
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
