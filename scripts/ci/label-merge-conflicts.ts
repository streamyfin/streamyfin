import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

/** Keep the merge conflict label of every open pull request up to date.
 *
 * GitHub computes mergeability in the background, so a pull request can answer
 * UNKNOWN for a few seconds after a push. One in the merge queue answers
 * UNKNOWN until it leaves the queue, an hour or more, so it is never waited for.
 *
 * Usage: `bun scripts/ci/label-merge-conflicts.ts [--dry-run]` with GH_TOKEN
 * and GITHUB_REPOSITORY set. A dry run reads and decides but writes nothing.
 */

export const CONFLICT_LABEL = "⚔️ merge-conflict";
export const CONFLICT_COMMENT =
  "This pull request has merge conflicts. Please resolve the conflicts so the PR can be successfully reviewed and merged.";
/** Reads after the first one while a pull request outside the queue is UNKNOWN. */
export const REREADS = 5;
/** Tries of a call GitHub fails, the first one included. */
const ATTEMPTS = 4;
const PAUSE_MS = 5_000;

// 100 labels is all a pull request can hold, and all one read can ask for.
const QUERY = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $endCursor) {
      nodes { number mergeable isInMergeQueue labels(first: 100) { nodes { name } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export type PullRequest = {
  number: number;
  mergeable: "CONFLICTING" | "MERGEABLE" | "UNKNOWN";
  isInMergeQueue: boolean;
  labels: { nodes: { name: string }[] };
};

type Page = {
  data: { repository: { pullRequests: { nodes: PullRequest[] } } };
};

type Options = {
  repository: string;
  gh: (args: string[]) => string;
  dryRun: boolean;
  sleep: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
};

/** Resolves to false when a label or a comment could not be written. */
export const labelMergeConflicts = async ({
  repository,
  gh,
  dryRun,
  sleep,
  log,
}: Options): Promise<boolean> => {
  const retried = async (args: string[]): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return gh(args);
      } catch (error) {
        // A 404 here means the label is already gone.
        if (args.includes("DELETE") && String(error).includes("HTTP 404"))
          return "";
        if (attempt === ATTEMPTS) throw error;
        await sleep(PAUSE_MS);
      }
    }
  };

  const openPullRequests = async () => {
    const [owner, name] = repository.split("/");
    const pages: Page[] = JSON.parse(
      await retried([
        "api",
        "graphql",
        "--paginate",
        "--slurp",
        "-f",
        `query=${QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ]),
    );
    return pages.flatMap((page) => page.data.repository.pullRequests.nodes);
  };

  const unknown = (pr: PullRequest) =>
    pr.mergeable === "UNKNOWN" && !pr.isInMergeQueue;

  let pullRequests = await openPullRequests();
  for (let i = 0; i < REREADS && pullRequests.some(unknown); i++) {
    await sleep(PAUSE_MS);
    pullRequests = await openPullRequests();
  }

  const issues = `repos/${repository}/issues`;
  let ok = true;
  for (const pr of pullRequests) {
    const labelled = pr.labels.nodes.some(
      (label) => label.name === CONFLICT_LABEL,
    );
    try {
      if (pr.mergeable === "UNKNOWN") {
        const reason = pr.isInMergeQueue ? "in the merge queue" : "unknown";
        log(`#${pr.number}: skipped, ${reason}`);
      } else if (pr.mergeable === "CONFLICTING" && !labelled) {
        log(`#${pr.number}: conflicts, label added`);
        if (dryRun) continue;
        await retried([
          "api",
          "--method",
          "POST",
          `${issues}/${pr.number}/labels`,
          "-f",
          `labels[]=${CONFLICT_LABEL}`,
        ]);
        // Sent once: GitHub can answer 502 after it posted the comment.
        gh([
          "api",
          "--method",
          "POST",
          `${issues}/${pr.number}/comments`,
          "-f",
          `body=${CONFLICT_COMMENT}`,
        ]);
      } else if (pr.mergeable === "MERGEABLE" && labelled) {
        log(`#${pr.number}: no conflict left, label removed`);
        if (dryRun) continue;
        await retried([
          "api",
          "--method",
          "DELETE",
          `${issues}/${pr.number}/labels/${encodeURIComponent(CONFLICT_LABEL)}`,
        ]);
      }
    } catch (error) {
      ok = false;
      log(`::error::#${pr.number}: ${error}`);
    }
  }
  log(`${pullRequests.length} open pull requests checked`);
  return ok;
};

const main = async () => {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is not set");
  const ok = await labelMergeConflicts({
    repository,
    gh: (args) => execFileSync("gh", args, { encoding: "utf8" }),
    dryRun: process.argv.includes("--dry-run"),
    sleep: delay,
    log: console.log,
  });
  if (!ok) process.exitCode = 1;
};

if (require.main === module) {
  main();
}
