import { crowdinPrQueued } from "./crowdin-pr-queued";

type Node = {
  number: number;
  isInMergeQueue: boolean;
  isCrossRepository: boolean;
};

const pr = (number: number, queued: boolean, fromFork = false): Node => ({
  number,
  isInMergeQueue: queued,
  isCrossRepository: fromFork,
});

/** The outputs, the log and the exit of one call, with GitHub answering `nodes`. */
const run = (nodes: Node[], afterFailure = false) => {
  const outputs: string[] = [];
  const lines: string[] = [];
  const asked: string[][] = [];
  const ok = crowdinPrQueued({
    repository: "o/r",
    branch: "l10n",
    afterFailure,
    gh: (args) => {
      asked.push(args);
      return JSON.stringify({
        data: { repository: { pullRequests: { nodes } } },
      });
    },
    output: (line) => outputs.push(line),
    log: (line) => lines.push(line),
  });
  return { ok, outputs, log: lines.join("\n"), asked };
};

test("asks about the open pull requests of the translations branch", () => {
  const { asked } = run([]);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toEqual(
    expect.arrayContaining(["owner=o", "name=r", "branch=l10n"]),
  );
});

describe("before the download", () => {
  test("a queued pull request skips it and says why", () => {
    const { ok, outputs, log } = run([pr(2823, true)]);
    expect(ok).toBe(true);
    expect(outputs).toEqual(["queued=true"]);
    expect(log).toMatch(/^::notice::.*#2823.*merge queue/);
  });

  test.each([
    ["no pull request is open", []],
    ["it is open outside the queue", [pr(2823, false)]],
    // Its branch is in the fork: GitHub still accepts a push to ours.
    ["a fork queued a branch of the same name", [pr(7, true, true)]],
  ])("runs it when %s", (_, nodes) => {
    const { ok, outputs, log } = run(nodes);
    expect(ok).toBe(true);
    expect(outputs).toEqual(["queued=false"]);
    expect(log).not.toContain("::notice::");
  });
});

describe("after a failed download", () => {
  test("a pull request queued meanwhile explains the failure", () => {
    const { ok, log } = run([pr(2823, true)], true);
    expect(ok).toBe(true);
    expect(log).toMatch(/^::notice::.*#2823.*merge queue/);
  });

  test("any other failure stays red", () => {
    const { ok, log } = run([pr(2823, false)], true);
    expect(ok).toBe(false);
    expect(log).toMatch(/^::error::/);
  });
});
