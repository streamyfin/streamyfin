import {
  CONFLICT_COMMENT,
  CONFLICT_LABEL,
  labelMergeConflicts,
  type PullRequest,
  REREADS,
} from "./label-merge-conflicts";

const pr = (
  number: number,
  mergeable: PullRequest["mergeable"],
  { labelled = false, queued = false } = {},
): PullRequest => ({
  number,
  mergeable,
  isInMergeQueue: queued,
  labels: { nodes: labelled ? [{ name: CONFLICT_LABEL }] : [] },
});

/**
 * GitHub as `gh` shows it: each read answers with the next list, the last one
 * again once they run out, and every write is recorded.
 */
const github = (...reads: (PullRequest[] | Error)[]) => {
  const writes: string[] = [];
  let read = 0;
  let failing = (_write: string) => false;
  const gh = (args: string[]) => {
    if (args.includes("graphql")) {
      const answer = reads[Math.min(read++, reads.length - 1)];
      if (answer instanceof Error) throw answer;
      // Two pages, as --paginate --slurp returns them.
      const page = (nodes: PullRequest[]) => ({
        data: { repository: { pullRequests: { nodes } } },
      });
      return JSON.stringify([page(answer.slice(0, 1)), page(answer.slice(1))]);
    }
    const [, method, path, , field] = args.slice(1);
    const write = [method, path, field].filter(Boolean).join(" ");
    if (failing(write)) throw new Error("gh: HTTP 502");
    writes.push(write);
    return "";
  };
  return {
    gh,
    writes,
    reads: () => read,
    failOn: (test: (write: string) => boolean) => {
      failing = test;
    },
  };
};

const run = (gh: (args: string[]) => string, dryRun = false) =>
  labelMergeConflicts({
    repository: "o/r",
    gh,
    dryRun,
    sleep: async () => {},
    log: () => {},
  });

const added = (number: number) => [
  `POST repos/o/r/issues/${number}/labels labels[]=${CONFLICT_LABEL}`,
  `POST repos/o/r/issues/${number}/comments body=${CONFLICT_COMMENT}`,
];
const removed = (number: number) =>
  `DELETE repos/o/r/issues/${number}/labels/${encodeURIComponent(CONFLICT_LABEL)}`;

describe("labelMergeConflicts", () => {
  test("labels a conflicting pull request and comments once", async () => {
    const { gh, writes } = github([
      pr(1, "CONFLICTING"),
      pr(2, "CONFLICTING", { labelled: true }),
    ]);
    expect(await run(gh)).toBe(true);
    expect(writes).toEqual(added(1));
  });

  test("removes the label once the conflict is gone", async () => {
    const { gh, writes } = github([
      pr(1, "MERGEABLE", { labelled: true }),
      pr(2, "MERGEABLE"),
    ]);
    await run(gh);
    expect(writes).toEqual([removed(1)]);
  });

  // A queued pull request stays UNKNOWN until it leaves the queue: #2684 did
  // for over an hour, and every run slept ten minutes on it.
  test("does not wait for a pull request in the merge queue", async () => {
    const { gh, writes, reads } = github([
      pr(1, "UNKNOWN", { queued: true, labelled: true }),
      pr(2, "CONFLICTING"),
    ]);
    await run(gh);
    expect(reads()).toBe(1);
    expect(writes).toEqual(added(2));
  });

  test("reads again while GitHub computes the mergeability", async () => {
    const { gh, writes, reads } = github(
      [pr(1, "UNKNOWN"), pr(2, "MERGEABLE")],
      [pr(1, "CONFLICTING"), pr(2, "MERGEABLE")],
    );
    await run(gh);
    expect(reads()).toBe(2);
    expect(writes).toEqual(added(1));
  });

  test("gives up on one that stays unknown and handles the others", async () => {
    const { gh, writes, reads } = github([
      pr(1, "UNKNOWN", { labelled: true }),
      pr(2, "CONFLICTING"),
    ]);
    expect(await run(gh)).toBe(true);
    expect(reads()).toBe(1 + REREADS);
    expect(writes).toEqual(added(2));
  });

  test("survives a read GitHub fails once", async () => {
    const { gh, writes } = github(new Error("gh: HTTP 502"), [
      pr(1, "CONFLICTING"),
    ]);
    expect(await run(gh)).toBe(true);
    expect(writes).toEqual(added(1));
  });

  test("fails when GitHub never answers", async () => {
    const { gh } = github(new Error("gh: HTTP 502"));
    await expect(run(gh)).rejects.toThrow("HTTP 502");
  });

  test("reports a failed write and still handles the next one", async () => {
    const { gh, writes, failOn } = github([
      pr(1, "CONFLICTING"),
      pr(2, "CONFLICTING"),
    ]);
    failOn((write) => write.includes("/issues/1/labels"));
    expect(await run(gh)).toBe(false);
    expect(writes).toEqual(added(2));
  });

  // A 502 can hide a comment that was posted: a second try would double it.
  test("does not send a failed comment twice", async () => {
    const { gh, failOn } = github([pr(1, "CONFLICTING")]);
    let comments = 0;
    failOn((write) => write.includes("/comments") && ++comments > 0);
    expect(await run(gh)).toBe(false);
    expect(comments).toBe(1);
  });

  // A 502 can hide a removal that worked, and anyone can remove the label by hand.
  test.each([
    ["after a removal answered 502", ["HTTP 502", "HTTP 404"]],
    ["before the first try", ["HTTP 404"]],
  ])("accepts a label already gone %s", async (_, answers) => {
    const { gh } = github([pr(1, "MERGEABLE", { labelled: true })]);
    let removals = 0;
    const ok = await run((args) => {
      if (args.includes("DELETE")) throw new Error(answers[removals++]);
      return gh(args);
    });
    expect(ok).toBe(true);
    expect(removals).toBe(answers.length);
  });

  test("writes nothing in a dry run", async () => {
    const { gh, writes } = github([
      pr(1, "CONFLICTING"),
      pr(2, "MERGEABLE", { labelled: true }),
    ]);
    await run(gh, true);
    expect(writes).toEqual([]);
  });
});
