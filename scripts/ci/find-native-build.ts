/**
 * Finds an earlier CI build whose native binary this run can repack instead of
 * rebuilding on macOS.
 *
 * `build-apps.yml` names each iOS artifact after the `@expo/fingerprint` hash of
 * the native project, so an artifact with the same name holds a binary built
 * from the same native code. This script looks those names up and prints, for
 * each one, the run to download it from, or nothing when no build is usable.
 *
 * A repacked binary keeps the native code of the build it came from, so only a
 * build this run would trust with its own native code may be a source:
 *
 * - for every run, a run on `develop` in this repository;
 * - for a pull request and a merge queue entry, the merge queue's run of a
 *   commit that is now on `develop`. `develop` builds that commit again, which
 *   takes half an hour after a native change, and until then everything based
 *   on it would build in full as well;
 * - for a pull request from this repository, its own earlier runs;
 * - for a manual run, any run in this repository whose commit is part of the
 *   launched branch, so a stack's layer reuses the builds of the layers below.
 *   What it uploads counts as that branch's own build, so its pull request may
 *   reuse it. Not when it is launched on `develop`, whose builds every pull
 *   request reuses.
 *
 * A push to `develop` does not take the merge queue's build of the same commit:
 * a repack saves no ccache or Gradle entry, and other branches can restore the
 * entries saved on `develop`, never those the queue saved on its own branch.
 *
 * A binary from a pull request outside the branch must never be used, because
 * anyone can open one from a fork and name an artifact after any fingerprint.
 * A fork pull request's own builds are left out too: its runs follow its own
 * copy of the workflow, so one commit could upload any binary under the next
 * commit's fingerprint and the next revert that, leaving a binary no reviewed
 * diff contains. A branch name does not identify a pull request — a closed
 * one's branch can be reused — so a run counts as this pull request's only when
 * its head commit is one of the pull request's commits.
 */
import { appendFileSync } from "node:fs";

/** The branch whose builds every pull request and merge queue entry may reuse. */
export const TRUSTED_BRANCH = "develop";

/** What GitHub starts the name of a merge queue entry's branch into it with. */
const QUEUE_BRANCH_PREFIX = `gh-readonly-queue/${TRUSTED_BRANCH}/`;

export interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  created_at: string;
  workflow_run: {
    id: number;
    head_branch: string;
    head_repository_id: number;
    head_sha: string;
    repository_id: number;
  };
}

export interface RunContext {
  repositoryId: number;
  /**
   * Set on a `pull_request` run: the branch and repository it comes from, and
   * the commit SHAs `/pulls/{number}/commits` reports for it.
   */
  pullRequest?: {
    headRef: string;
    headRepositoryId: number;
    commits: ReadonlySet<string>;
  };
  /**
   * Set on a pull request and on a merge queue entry: the newest commits on
   * `develop`. Left out when GitHub does not list them.
   */
  developCommits?: ReadonlySet<string>;
  /**
   * Set on a manual run outside `develop`: the launched commit and those
   * before it that `develop` does not have. Left out when GitHub does not list
   * them.
   */
  manualRunCommits?: ReadonlySet<string>;
}

const isFromThisPullRequest = (artifact: Artifact, ctx: RunContext) =>
  ctx.pullRequest !== undefined &&
  ctx.pullRequest.headRepositoryId === ctx.repositoryId &&
  artifact.workflow_run.head_branch === ctx.pullRequest.headRef &&
  artifact.workflow_run.head_repository_id ===
    ctx.pullRequest.headRepositoryId &&
  ctx.pullRequest.commits.has(artifact.workflow_run.head_sha);

const isFromTrustedBranch = (artifact: Artifact, ctx: RunContext) =>
  artifact.workflow_run.head_branch === TRUSTED_BRANCH &&
  artifact.workflow_run.head_repository_id === ctx.repositoryId;

// The branch name alone proves nothing: an entry can fail or leave the queue.
// Its commit is on `develop` only once it merged.
const isFromMergedQueueEntry = (artifact: Artifact, ctx: RunContext) =>
  ctx.developCommits !== undefined &&
  artifact.workflow_run.head_branch.startsWith(QUEUE_BRANCH_PREFIX) &&
  artifact.workflow_run.head_repository_id === ctx.repositoryId &&
  ctx.developCommits.has(artifact.workflow_run.head_sha);

const isFromHistoryOfThisManualRun = (artifact: Artifact, ctx: RunContext) =>
  ctx.manualRunCommits !== undefined &&
  artifact.workflow_run.head_repository_id === ctx.repositoryId &&
  ctx.manualRunCommits.has(artifact.workflow_run.head_sha);

/**
 * Picks the artifact to repack: the newest one from this pull request, else
 * the newest one from `develop`, else the newest one the merge queue built of a
 * commit now on `develop`, else the newest one this manual run may take from
 * another branch. That one comes last because it can be a repack of a
 * binary older than `develop`'s weekly full build. Returns undefined when none
 * exists.
 */
export const pickSource = (
  artifacts: Artifact[],
  ctx: RunContext,
): Artifact | undefined => {
  const usable = artifacts
    .filter(
      (a) => !a.expired && a.workflow_run.repository_id === ctx.repositoryId,
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    usable.find((a) => isFromThisPullRequest(a, ctx)) ??
    usable.find((a) => isFromTrustedBranch(a, ctx)) ??
    usable.find((a) => isFromMergedQueueEntry(a, ctx)) ??
    usable.find((a) => isFromHistoryOfThisManualRun(a, ctx))
  );
};

const github = async <T>(url: string, token: string): Promise<T> => {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${url}`);
  }
  return (await response.json()) as T;
};

const fetchArtifacts = async (
  repository: string,
  name: string,
  token: string,
): Promise<Artifact[]> => {
  const artifacts: Artifact[] = [];
  let page = 1;
  let total = Number.POSITIVE_INFINITY;
  while (artifacts.length < total) {
    const body = await github<{ total_count: number; artifacts: Artifact[] }>(
      `https://api.github.com/repos/${repository}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100&page=${page}`,
      token,
    );
    total = body.total_count;
    artifacts.push(...body.artifacts);
    if (body.artifacts.length < 100) break;
    page += 1;
  }
  return artifacts;
};

const fetchPullRequestCommits = async (
  repository: string,
  prNumber: number,
  token: string,
): Promise<Set<string>> => {
  const commits = new Set<string>();
  let page = 1;
  for (;;) {
    const body = await github<{ sha: string }[]>(
      `https://api.github.com/repos/${repository}/pulls/${prNumber}/commits?per_page=100&page=${page}`,
      token,
    );
    for (const commit of body) commits.add(commit.sha);
    if (body.length < 100) return commits;
    page += 1;
  }
};

/**
 * The newest 100 commits on `develop`. One page is enough: the queue's build is
 * only needed until `develop` has built the same commit itself.
 */
const fetchDevelopCommits = async (
  repository: string,
  token: string,
): Promise<Set<string>> => {
  const commits = await github<{ sha: string }[]>(
    `https://api.github.com/repos/${repository}/commits?sha=${TRUSTED_BRANCH}&per_page=100`,
    token,
  );
  return new Set(commits.map(({ sha }) => sha));
};

/**
 * The commits reachable from `sha` and not from `develop`, `sha` included. The
 * comparison answers this without the history, which the job does not clone. It
 * lists no commit once `develop` contains `sha`, hence the set starting with it.
 */
const fetchCommitsSinceDevelop = async (
  repository: string,
  sha: string,
  token: string,
): Promise<Set<string>> => {
  const commits = new Set([sha]);
  let page = 1;
  for (;;) {
    const body = await github<{ commits: { sha: string }[] }>(
      `https://api.github.com/repos/${repository}/compare/${TRUSTED_BRANCH}...${sha}?per_page=100&page=${page}`,
      token,
    );
    for (const commit of body.commits) commits.add(commit.sha);
    if (body.commits.length < 100) return commits;
    page += 1;
  }
};

/**
 * Reads what this run may reuse from the workflow's environment. Rejects when a
 * pull request's commits cannot be read: the run then finds no source and builds
 * in full. A run that cannot read `develop`'s commits, or a manual run that
 * cannot read its own, keeps `develop`'s builds.
 */
export const readRunContext = async (
  env: Record<string, string | undefined>,
): Promise<RunContext> => {
  const token = env.GITHUB_TOKEN ?? "";
  const repository = env.GITHUB_REPOSITORY ?? "";
  const ctx: RunContext = { repositoryId: Number(env.REPOSITORY_ID) };
  if (env.PR_HEAD_REF) {
    ctx.pullRequest = {
      headRef: env.PR_HEAD_REF,
      headRepositoryId: Number(env.PR_HEAD_REPO_ID),
      commits: await fetchPullRequestCommits(
        repository,
        Number(env.PR_NUMBER),
        token,
      ),
    };
  } else if (
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF_NAME !== TRUSTED_BRANCH
  ) {
    try {
      ctx.manualRunCommits = await fetchCommitsSinceDevelop(
        repository,
        env.GITHUB_SHA ?? "",
        token,
      );
    } catch (error) {
      console.warn(
        `::warning::Could not list this branch's commits, so only ${TRUSTED_BRANCH}'s builds are considered. ${error}`,
      );
    }
  }
  if (
    env.GITHUB_EVENT_NAME === "pull_request" ||
    env.GITHUB_EVENT_NAME === "merge_group"
  ) {
    try {
      ctx.developCommits = await fetchDevelopCommits(repository, token);
    } catch (error) {
      console.warn(
        `::warning::Could not list ${TRUSTED_BRANCH}'s commits, so the merge queue's builds are not considered. ${error}`,
      );
    }
  }
  return ctx;
};

/**
 * Usage: `bun scripts/ci/find-native-build.ts <output>=<artifact name> ...`
 *
 * Writes `<output>=<run id>` to `$GITHUB_OUTPUT` for each pair, with an empty
 * run id when no build is usable. Reads `GITHUB_TOKEN`, `REPOSITORY_ID`, on a
 * pull request `PR_NUMBER`, `PR_HEAD_REF` and `PR_HEAD_REPO_ID`, and the
 * variables GitHub sets on every run: `GITHUB_REPOSITORY`,
 * `GITHUB_EVENT_NAME`, `GITHUB_REF_NAME` and `GITHUB_SHA`.
 */
const main = async () => {
  const env = process.env;
  const token = env.GITHUB_TOKEN ?? "";
  const repository = env.GITHUB_REPOSITORY ?? "";
  const ctx = await readRunContext(env);
  for (const pair of process.argv.slice(2)) {
    const [output, name] = pair.split("=");
    const source = pickSource(
      await fetchArtifacts(repository, name, token),
      ctx,
    );
    const runId = source ? String(source.workflow_run.id) : "";
    console.log(
      `${name}: ${source ? `run ${runId} (${source.workflow_run.head_branch})` : "none, full build"}`,
    );
    if (env.GITHUB_OUTPUT)
      appendFileSync(env.GITHUB_OUTPUT, `${output}=${runId}\n`);
  }
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
