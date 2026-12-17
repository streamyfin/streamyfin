import { createReportQueue, type PlaybackReport } from "./reportQueue";

const report = (
  kind: PlaybackReport["kind"],
  key: string,
  positionTicks = 0,
): PlaybackReport => ({
  kind,
  key,
  itemId: `item-${key}`,
  playSessionId: null,
  mediaSourceId: null,
  positionTicks,
  isPaused: false,
  playMethod: "DirectPlay",
});

const describeReport = (sent: PlaybackReport) =>
  sent.kind === "progress"
    ? `${sent.kind} ${sent.key} @${sent.positionTicks}`
    : `${sent.kind} ${sent.key}`;

/** A send that waits for the test to open its gate, one gate per report. */
const gatedSend = () => {
  const sent: string[] = [];
  const gates: Array<{ resolve: () => void; reject: () => void }> = [];
  const send = (sentReport: PlaybackReport) => {
    sent.push(describeReport(sentReport));
    return new Promise<void>((resolve, reject) =>
      gates.push({ resolve, reject: () => reject(new Error("offline")) }),
    );
  };
  return { sent, gates, send };
};

const flush = async () => {
  for (let tick = 0; tick < 5; tick++) await Promise.resolve();
};

describe("report queue", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("sends one report at a time, in the order pushed", async () => {
    const { sent, gates, send } = gatedSend();
    const queue = createReportQueue(send);
    queue.push(report("stop", "a"));
    queue.push(report("start", "b"));
    expect(sent).toEqual(["stop a"]);
    gates[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual(["stop a", "start b"]);
  });

  it("replaces a waiting progress with a newer one for the same entry, never across a start or a stop", async () => {
    const { sent, gates, send } = gatedSend();
    const queue = createReportQueue(send);
    queue.push(report("start", "a"));
    queue.push(report("progress", "a", 10));
    queue.push(report("progress", "a", 20));
    queue.push(report("stop", "a", 30));
    queue.push(report("progress", "b", 1));
    for (let at = 0; at < 4; at++) {
      gates[at]?.resolve();
      await flush();
    }
    expect(sent).toEqual([
      "start a",
      "progress a @20",
      "stop a",
      "progress b @1",
    ]);
  });

  it("never replaces the progress already on its way", async () => {
    const { sent, gates, send } = gatedSend();
    const queue = createReportQueue(send);
    queue.push(report("progress", "a", 10));
    queue.push(report("progress", "a", 20));
    gates[0].resolve();
    await flush();
    expect(sent).toEqual(["progress a @10", "progress a @20"]);
  });

  it("drops a report that fails and sends the next one", async () => {
    const { sent, gates, send } = gatedSend();
    const queue = createReportQueue(send);
    queue.push(report("start", "a"));
    queue.push(report("stop", "a"));
    const settled = queue.settled();
    gates[0].reject();
    await flush();
    expect(sent).toEqual(["start a", "stop a"]);
    gates[1].resolve();
    await expect(settled).resolves.toBeUndefined();
  });

  it("drops a report whose send throws before it returns", async () => {
    const sent: string[] = [];
    const queue = createReportQueue(async (sentReport) => {
      sent.push(describeReport(sentReport));
    });
    const throwing = createReportQueue(() => {
      throw new Error("no api");
    });
    throwing.push(report("start", "a"));
    await expect(throwing.settled()).resolves.toBeUndefined();
    queue.push(report("start", "a"));
    await queue.settled();
    expect(sent).toEqual(["start a"]);
  });

  it("settles on what was pushed so far, not on what comes after", async () => {
    const { gates, send } = gatedSend();
    const queue = createReportQueue(send);
    queue.push(report("stop", "a"));
    let settled = false;
    queue.settled().then(() => {
      settled = true;
    });
    queue.push(report("start", "b"));
    gates[0].resolve();
    await flush();
    expect(settled).toBe(true);
  });

  it("settles at once when nothing is waiting, and after a clear", async () => {
    const { sent, gates, send } = gatedSend();
    const queue = createReportQueue(send);
    await expect(queue.settled()).resolves.toBeUndefined();
    queue.push(report("start", "a"));
    queue.push(report("progress", "a", 10));
    const afterClear = queue.settled();
    queue.clear();
    // The report on its way still goes; the waiting ones are dropped.
    let settled = false;
    afterClear.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    gates[0].resolve();
    await flush();
    expect(settled).toBe(true);
    expect(sent).toEqual(["start a"]);
  });

  it("schedules no timer", () => {
    jest.useFakeTimers();
    const queue = createReportQueue(() => new Promise(() => {}));
    queue.push(report("progress", "a"));
    queue.push(report("progress", "a", 10));
    expect(jest.getTimerCount()).toBe(0);
  });
});
