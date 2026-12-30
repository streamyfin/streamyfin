import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

/** Say whether the translations pull request is in the merge queue.
 *
 * GitHub refuses every push to the branch of a queued pull request (GH006), so
 * crowdin.yml asks before it downloads the translations into that branch, and
 * once more when the download failed: the pull request can enter the queue
 * during the run. Nothing is lost, the next run downloads everything again.
 *
 * Usage: `bun scripts/ci/crowdin-pr-queued.ts [--after-failure]` with GH_TOKEN,
 * GITHUB_REPOSITORY, GITHUB_OUTPUT and LOCALIZATION_BRANCH set.
 */

const QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, headRefName: $branch, first: 20) {
      nodes { number isInMergeQueue isCrossRepository }
    }
  }
}`;

type PullRequest = {
  number: number;
  isInMergeQueue: boolean;
  isCrossRepository: boolean;
};

type Options = {
  repository: string;
  branch: string;
  /** The download failed: a queued pull request is the only accepted reason. */
  afterFailure: boolean;
  gh: (args: string[]) => string;
  output: (line: string) => void;
  log: (line: string) => void;
};

/** Resolves to false when the download failed for another reason. */
export const crowdinPrQueued = ({
  repository,
  branch,
  afterFailure,
  gh,
  output,
  log,
}: Options): boolean => {
  const [owner, name] = repository.split("/");
  const answer = JSON.parse(
    gh([
      "api",
      "graphql",
      "-f",
      `query=${QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `branch=${branch}`,
    ]),
  );
  const pullRequests: PullRequest[] = answer.data.repository.pullRequests.nodes;
  // A fork's pull request locks the fork's branch, not this one.
  const queued = pullRequests.find(
    (pr) => pr.isInMergeQueue && !pr.isCrossRepository,
  );

  output(`queued=${queued !== undefined}`);
  if (queued) {
    log(
      `::notice::#${queued.number} is in the merge queue, so GitHub refuses a push to ${branch}. The next run downloads the translations.`,
    );
  } else if (afterFailure) {
    log(
      "::error::The download failed, and not because of the merge queue. See the step above.",
    );
  } else {
    log(`No pull request of ${branch} is in the merge queue.`);
  }
  return queued !== undefined || !afterFailure;
};

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

if (require.main === module) {
  const outputFile = required("GITHUB_OUTPUT");
  const ok = crowdinPrQueued({
    repository: required("GITHUB_REPOSITORY"),
    branch: required("LOCALIZATION_BRANCH"),
    afterFailure: process.argv.includes("--after-failure"),
    gh: (args) => execFileSync("gh", args, { encoding: "utf8" }),
    output: (line) => appendFileSync(outputFile, `${line}\n`),
    log: console.log,
  });
  if (!ok) process.exitCode = 1;
}
