import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

/** Re-run a workflow attempt that failed only because no hosted runner was acquired.
 *
 * GitHub-hosted runners have no configurable acquisition timeout: when no
 * machine picks a job up for about 15 minutes, GitHub cancels it before it
 * starts, with the annotation "The job was not acquired by Runner of type
 * hosted even after multiple attempts". Such a job never executed a step, so
 * re-running it is the manual "re-run failed jobs" action, automated. A
 * downstream failure must have its own missing-input guard annotation and
 * every unsuccessful need must trace back to a runner acquisition failure.
 *
 * Nothing is re-run once the run's branch has left its commit: the re-run would
 * cancel the newer run of a pull request. A merge queue entry is never re-run:
 * by the end of its run the queue has dropped it or is merging it, and a re-run
 * would put its required checks back to pending. Build Apps gives the entry a
 * second try for a Mac inside the run instead.
 *
 * Usage: `bun scripts/ci/retry-runner-acquisition.ts <run id> <attempt> [--check]`
 * with GH_TOKEN and GITHUB_REPOSITORY set, from a checkout of the default branch.
 * `--check` re-runs nothing and writes `retry=true|false` to GITHUB_OUTPUT, so
 * the failure notification can stay quiet for an attempt that is being retried
 * or that a newer run replaces.
 */

export const ACQUISITION_FAILURE =
  "The job was not acquired by Runner of type hosted even after multiple attempts";
export const MISSING_INPUT_MESSAGES = new Set([
  "Neither unsigned phone job produced an IPA for signing.",
]);
// Attempts 2..MAX_ATTEMPTS are automatic; GitHub allows far more re-runs per run.
export const MAX_ATTEMPTS = 4;
/** Tries of a call GitHub fails to answer, the first one included. */
export const API_TRIES = 3;
const API_PAUSE_MS = 10_000;

type Run = {
  status?: string;
  conclusion?: string;
  run_attempt?: number;
  head_sha?: string;
  head_branch?: string;
  /** Null once the fork is deleted. */
  head_repository?: { full_name: string } | null;
  event?: string;
  path?: string;
};

type Job = {
  id: number;
  name: string;
  status?: string;
  conclusion?: string;
  runner_id?: number | null;
  runner_name?: string | null;
  steps?: unknown[];
};

type Annotation = {
  annotation_level?: string;
  message?: string;
};

const SUCCESSISH = new Set(["success", "skipped", "neutral"]);

const isUnsuccessful = (job: Job) => !SUCCESSISH.has(job.conclusion ?? "");

/** Parses job display names and needs out of a workflow file.
 *
 * The jobs API reports display names, not the workflow's job ids, and the two
 * differ here, so the dependency graph has to be keyed by the `name:` field.
 * Only single-line `needs:` forms are read; a job whose needs cannot be parsed
 * is treated as having none, which can only block a retry, never allow one.
 */
export const parseNeeds = (workflowYaml: string): Map<string, string[]> => {
  const jobs: { id: string; name?: string; needs: string[] }[] = [];
  let current: { id: string; name?: string; needs: string[] } | undefined;
  for (const line of workflowYaml.split("\n")) {
    const jobMatch = line.match(/^ {2}([\w-]+):\s*$/);
    if (jobMatch) {
      current = { id: jobMatch[1], needs: [] };
      jobs.push(current);
      continue;
    }
    if (!current) continue;
    if (/^ {2}\S/.test(line)) {
      current = undefined;
      continue;
    }
    const nameMatch = line.match(/^ {4}name:\s*(.+?)\s*$/);
    if (nameMatch) {
      current.name = nameMatch[1];
      continue;
    }
    const listMatch = line.match(/^ {4}needs:\s*\[([^\]]*)\]/);
    if (listMatch) {
      current.needs = listMatch[1]
        .split(",")
        .map((need) => need.trim())
        .filter(Boolean);
      continue;
    }
    const singleMatch = line.match(/^ {4}needs:\s*([\w-]+)\s*$/);
    if (singleMatch) current.needs = [singleMatch[1]];
  }
  // The jobs API reports display names, not job ids, while needs reference
  // ids, so rewrite everything into display-name space.
  const display = new Map(jobs.map((job) => [job.id, job.name ?? job.id]));
  const resolved = new Map<string, string[]>();
  for (const job of jobs) {
    resolved.set(
      display.get(job.id) ?? job.id,
      job.needs.map((need) => display.get(need) ?? need),
    );
  }
  return resolved;
};

/** True when GitHub cancelled the job before any runner picked it up. */
export const unacquired = (job: Job, annotations: Annotation[]): boolean =>
  job.status === "completed" &&
  (job.conclusion === "cancelled" || job.conclusion === "failure") &&
  !job.runner_id &&
  !job.runner_name &&
  (!job.steps || job.steps.length === 0) &&
  annotations.some(
    (note) =>
      note.annotation_level === "failure" &&
      note.message === ACQUISITION_FAILURE,
  );

export const decideRetry = (
  run: Run,
  jobs: Job[],
  annotationsFor: (jobId: number) => Annotation[],
  needsByName: Map<string, string[]>,
): { retry: boolean; reason: string } => {
  if (run.status !== "completed" || run.conclusion !== "failure") {
    return {
      retry: false,
      reason: `run concluded ${run.conclusion}, not failure`,
    };
  }
  if (run.event === "merge_group") {
    return { retry: false, reason: "the merge queue waits for no re-run" };
  }
  if ((run.run_attempt ?? 0) >= MAX_ATTEMPTS) {
    return {
      retry: false,
      reason: `attempt ${run.run_attempt} reached the automatic retry limit`,
    };
  }
  const unsuccessful = jobs.filter(isUnsuccessful);
  if (unsuccessful.length === 0) {
    return { retry: false, reason: "no unsuccessful job to retry" };
  }

  // A full build can run after a failed repack and fail compilation on its own.
  // Only a missing-input guard ties a downstream failure to its failed needs.
  const byName = new Map(jobs.map((entry) => [entry.name, entry]));
  const explainedCache = new Map<string, boolean>();
  const explained = (job: Job): boolean => {
    const cached = explainedCache.get(job.name);
    if (cached !== undefined) return cached;
    const annotations = annotationsFor(job.id);
    if (unacquired(job, annotations)) {
      explainedCache.set(job.name, true);
      return true;
    }
    const unsuccessfulNeeds = (needsByName.get(job.name) ?? [])
      .map((need) => byName.get(need))
      .filter((need): need is Job => !!need && isUnsuccessful(need));
    const result =
      unsuccessfulNeeds.length > 0 &&
      annotations.some(
        (note) =>
          note.annotation_level === "failure" &&
          MISSING_INPUT_MESSAGES.has(note.message ?? ""),
      ) &&
      unsuccessfulNeeds.every(explained);
    explainedCache.set(job.name, result);
    return result;
  };

  const unexplained = unsuccessful.filter((job) => !explained(job));
  if (unexplained.length > 0) {
    return {
      retry: false,
      reason:
        "real job failures: " +
        unexplained
          .map((job) => job.name)
          .sort()
          .join(", "),
    };
  }
  return {
    retry: true,
    reason:
      "runner acquisition failure explains every unsuccessful job: " +
      unsuccessful
        .map((job) => job.name)
        .sort()
        .join(", "),
  };
};

// What gh prints on stderr for a 5xx and for a connection that failed. Anything
// else, a 4xx included, gets the same answer every time.
const TRANSIENT_ERROR =
  /\bHTTP 5\d\d\b|error connecting to|\b(Get|Post) "https?:|unexpected EOF|connection reset/;

const isTransient = (error: unknown) =>
  TRANSIENT_ERROR.test(String((error as { stderr?: unknown }).stderr));

const isNotFound = (error: unknown) =>
  /\bHTTP 404\b/.test(String((error as { stderr?: unknown }).stderr));

const gh = (args: string[]) => execFileSync("gh", args, { encoding: "utf8" });

const api = async (path: string) => {
  for (let tries = 1; ; tries++) {
    try {
      return JSON.parse(gh(["api", path]));
    } catch (error) {
      if (!isTransient(error) || tries === API_TRIES) throw error;
      await delay(API_PAUSE_MS);
    }
  }
};

const attemptJobs = async (
  repository: string,
  runId: string,
  attempt: string,
): Promise<Job[]> => {
  const jobs: Job[] = [];
  for (let page = 1; page <= 10; page++) {
    const { jobs: records }: { jobs: Job[] } = await api(
      `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    );
    jobs.push(...records);
    if (records.length < 100) return jobs;
  }
  throw new Error("attempt job list exceeds bounded review budget");
};

// A push starts these again on the new commit. The weekly full build and a
// manual run have no such successor.
const REPLACED_BY_A_PUSH = new Set(["pull_request", "push"]);

/** True when the run's branch is gone or has left the run's commit. */
const isReplaced = async (run: Run): Promise<boolean> => {
  if (!REPLACED_BY_A_PUSH.has(run.event ?? "")) return false;
  if (!run.head_repository || !run.head_branch) return true;
  const branch = run.head_branch.split("/").map(encodeURIComponent).join("/");
  try {
    const ref = await api(
      `repos/${run.head_repository.full_name}/git/ref/heads/${branch}`,
    );
    return ref.object.sha !== run.head_sha;
  } catch (error) {
    if (isNotFound(error)) return true;
    throw error;
  }
};

const movedOn = (run: Run) =>
  `${run.head_branch} is no longer at ${run.head_sha}`;

const writeRetryOutput = (retry: boolean) => {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `retry=${retry}\n`);
  }
};

const USAGE = "Usage: retry-runner-acquisition.ts <run id> <attempt> [--check]";

export const parseArgs = (args: string[]) => {
  const unknown = args.filter((arg) => arg[0] === "-" && arg !== "--check");
  if (unknown.length > 0) {
    throw new Error(`Unknown option ${unknown.join(", ")}. ${USAGE}`);
  }
  const positional = args.filter((arg) => arg[0] !== "-");
  if (
    positional.length !== 2 ||
    !positional.every((arg) => /^[1-9]\d*$/.test(arg))
  ) {
    throw new Error(USAGE);
  }
  const [runId, attempt] = positional;
  return { runId, attempt, check: args.includes("--check") };
};

/** Only a strictly newer attempt owns the result: a missing or lower one must still notify. */
export const supersededBy = (runAttempt: unknown, attempt: string) =>
  Number(runAttempt) > Number(attempt);

/** Asks for the re-run. False when a push made it pointless between two tries. */
const rerunFailedJobs = async (
  repository: string,
  run: Run,
  runId: string,
  attempt: string,
): Promise<boolean> => {
  for (let tries = 1; ; tries++) {
    try {
      gh(["run", "rerun", runId, "--failed", "--repo", repository]);
      return true;
    } catch (error) {
      // GitHub can answer 502 after it started the re-run, so the request is
      // never sent again before the run is read again.
      await delay(API_PAUSE_MS);
      const now: Run = await api(`repos/${repository}/actions/runs/${runId}`);
      if (supersededBy(now.run_attempt, attempt)) return true;
      if (!isTransient(error) || tries === API_TRIES) throw error;
      // The branch can move during the pause too.
      if (await isReplaced(run)) return false;
    }
  }
};

export const main = async () => {
  const { runId, attempt, check } = parseArgs(process.argv.slice(2));
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is not set");

  const run: Run = await api(`repos/${repository}/actions/runs/${runId}`);
  if (String(run.run_attempt) !== attempt) {
    // A newer attempt already exists (for example a manual re-run); it owns its result.
    console.log(
      `Run ${runId} is at attempt ${run.run_attempt}, not ${attempt}; nothing to do`,
    );
    if (check) writeRetryOutput(supersededBy(run.run_attempt, attempt));
    return;
  }
  const jobs = await attemptJobs(repository, runId, attempt);

  // The dependency graph comes from the workflow file at the run's own commit:
  // data, not code, so the triggering ref cannot influence execution.
  const workflowPath = run.path ?? ".github/workflows/build-apps.yml";
  const workflowFile = await api(
    `repos/${repository}/contents/${workflowPath}?ref=${run.head_sha}`,
  );
  const workflowYaml = Buffer.from(workflowFile.content, "base64").toString(
    "utf8",
  );
  const needsByName = parseNeeds(workflowYaml);

  const unsuccessful = jobs.filter(isUnsuccessful);
  const annotations = new Map<number, Annotation[]>();
  for (const job of unsuccessful) {
    annotations.set(
      job.id,
      await api(
        `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`,
      ),
    );
  }

  const decision = decideRetry(
    run,
    jobs,
    (jobId) => annotations.get(jobId) ?? [],
    needsByName,
  );
  console.log(decision.reason);
  const replaced = decision.retry && (await isReplaced(run));
  if (replaced) console.log(movedOn(run));
  if (check) {
    // A replaced run asks for no ping either: the run that replaced it reports.
    writeRetryOutput(decision.retry);
    return;
  }
  if (decision.retry && !replaced) {
    const asked = await rerunFailedJobs(repository, run, runId, attempt);
    console.log(
      asked
        ? `Re-ran failed jobs of run ${runId} as attempt ${Number(attempt) + 1}`
        : movedOn(run),
    );
  }
};

if (require.main === module) {
  main();
}
