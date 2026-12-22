import {
  type Artifact,
  pickSource,
  type RunContext,
  readRunContext,
} from "./find-native-build";

const REPO = 1000;
const FORK = 2000;

let nextId = 1;
const artifact = (
  headBranch: string,
  createdAt: string,
  overrides: Partial<Artifact> & {
    headRepositoryId?: number;
    headSha?: string;
    repositoryId?: number;
  } = {},
): Artifact => {
  const {
    headRepositoryId = REPO,
    headSha,
    repositoryId = REPO,
    ...rest
  } = overrides;
  const id = nextId++;
  return {
    id,
    name: "streamyfin-ios-phone-unsigned-ipa-fp-abc",
    expired: false,
    created_at: createdAt,
    workflow_run: {
      id: id * 10,
      head_branch: headBranch,
      head_repository_id: headRepositoryId,
      head_sha: headSha ?? `sha-${id}`,
      repository_id: repositoryId,
    },
    ...rest,
  };
};

const onPullRequest = (
  headRef: string,
  commits: string[],
  headRepositoryId = REPO,
): RunContext => ({
  repositoryId: REPO,
  pullRequest: { headRef, headRepositoryId, commits: new Set(commits) },
});

const onMergeQueue: RunContext = { repositoryId: REPO };

const QUEUE_BRANCH = "gh-readonly-queue/develop/pr-1-abc";

const onPushOf = (sha: string): RunContext => ({
  repositoryId: REPO,
  pushedCommit: sha,
});

const onManualRun = (history: string[]): RunContext => ({
  repositoryId: REPO,
  manualRunCommits: new Set(history),
});

describe("pickSource", () => {
  it("prefers the pull request's own earlier build over develop", () => {
    const develop = artifact("develop", "2026-11-04T12:00:00Z");
    const own = artifact("feat/thing", "2026-11-03T12:00:00Z");
    expect(
      pickSource(
        [develop, own],
        onPullRequest("feat/thing", [own.workflow_run.head_sha]),
      ),
    ).toBe(own);
  });

  it("takes the newest develop build when the pull request has none", () => {
    const older = artifact("develop", "2026-11-01T12:00:00Z");
    const newer = artifact("develop", "2026-11-04T12:00:00Z");
    expect(
      pickSource([older, newer], onPullRequest("feat/thing", ["sha-x"])),
    ).toBe(newer);
  });

  it("never takes another pull request's build", () => {
    // Anyone can open a PR and name an artifact after a matching fingerprint,
    // so its binary may carry native code this PR never reviewed.
    const other = artifact("feat/other", "2026-11-04T12:00:00Z");
    const ctx = onPullRequest("feat/thing", [other.workflow_run.head_sha]);
    expect(pickSource([other], ctx)).toBeUndefined();
    expect(pickSource([other], onMergeQueue)).toBeUndefined();
  });

  it("never takes a closed pull request's build on a reused branch", () => {
    // The branch matches, but its old head commit is not in this pull request.
    const closed = artifact("feat/thing", "2026-11-04T12:00:00Z", {
      headSha: "sha-closed",
    });
    expect(
      pickSource([closed], onPullRequest("feat/thing", ["sha-mine"])),
    ).toBeUndefined();
  });

  it("falls through a closed pull request's build to the next of this one", () => {
    const closed = artifact("feat/thing", "2026-11-04T12:00:00Z", {
      headSha: "sha-closed",
    });
    const own = artifact("feat/thing", "2026-11-03T12:00:00Z");
    expect(
      pickSource(
        [closed, own],
        onPullRequest("feat/thing", [own.workflow_run.head_sha]),
      ),
    ).toBe(own);
  });

  it("never takes a fork's branch that is named develop", () => {
    const forkDevelop = artifact("develop", "2026-11-04T12:00:00Z", {
      headRepositoryId: FORK,
    });
    expect(pickSource([forkDevelop], onMergeQueue)).toBeUndefined();
  });

  it("never takes a same-named branch from another repository", () => {
    // A fork PR from `feat/thing` must not match the upstream `feat/thing`.
    const upstream = artifact("feat/thing", "2026-11-04T12:00:00Z");
    expect(
      pickSource(
        [upstream],
        onPullRequest("feat/thing", [upstream.workflow_run.head_sha], FORK),
      ),
    ).toBeUndefined();
  });

  // A fork pull request runs its own copy of the workflow: an earlier commit
  // could upload any binary under the next commit's fingerprint and the next
  // commit revert that, leaving a binary no reviewed diff contains.
  it("never lets a fork pull request reuse its own earlier build", () => {
    const develop = artifact("develop", "2026-11-03T12:00:00Z");
    const own = artifact("feat/thing", "2026-11-04T12:00:00Z", {
      headRepositoryId: FORK,
    });
    expect(
      pickSource(
        [develop, own],
        onPullRequest("feat/thing", [own.workflow_run.head_sha], FORK),
      ),
    ).toBe(develop);
  });

  it("skips expired artifacts", () => {
    const expired = artifact("develop", "2026-11-04T12:00:00Z", {
      expired: true,
    });
    const live = artifact("develop", "2026-11-01T12:00:00Z");
    expect(pickSource([expired, live], onMergeQueue)).toBe(live);
  });

  it("skips merge queue builds, which are not develop", () => {
    const queue = artifact(QUEUE_BRANCH, "2026-11-04T12:00:00Z");
    expect(pickSource([queue], onMergeQueue)).toBeUndefined();
    expect(
      pickSource(
        [queue],
        onPullRequest("feat/thing", [queue.workflow_run.head_sha]),
      ),
    ).toBeUndefined();
  });

  describe("on a push", () => {
    it("takes the merge queue's build of the same commit", () => {
      const queue = artifact(QUEUE_BRANCH, "2026-11-04T12:00:00Z");
      expect(pickSource([queue], onPushOf(queue.workflow_run.head_sha))).toBe(
        queue,
      );
    });

    it("never takes the merge queue's build of another commit", () => {
      // An entry that left the queue was built but never reached develop.
      const queue = artifact(QUEUE_BRANCH, "2026-11-04T12:00:00Z");
      expect(pickSource([queue], onPushOf("sha-pushed"))).toBeUndefined();
    });

    it("never takes a queue branch from another repository", () => {
      const fork = artifact(QUEUE_BRANCH, "2026-11-04T12:00:00Z", {
        headRepositoryId: FORK,
      });
      expect(
        pickSource([fork], onPushOf(fork.workflow_run.head_sha)),
      ).toBeUndefined();
    });

    it("never takes another branch's build of the same commit", () => {
      for (const branch of [
        "feat/thing",
        "gh-readonly-queue/master/pr-1-abc",
        "feat/gh-readonly-queue/develop/pr-1-abc",
      ]) {
        const other = artifact(branch, "2026-11-04T12:00:00Z");
        expect(
          pickSource([other], onPushOf(other.workflow_run.head_sha)),
        ).toBeUndefined();
      }
    });

    it("prefers a develop build, even an older one", () => {
      // The entry may have repacked last week's binary while the weekly full
      // build ran: taking it would put the old binary back on develop.
      const weekly = artifact("develop", "2026-11-03T12:00:00Z");
      const queue = artifact(QUEUE_BRANCH, "2026-11-04T12:00:00Z");
      expect(
        pickSource([queue, weekly], onPushOf(queue.workflow_run.head_sha)),
      ).toBe(weekly);
    });
  });

  describe("on a manual run", () => {
    it("takes a build of an earlier commit, whatever its branch", () => {
      // A layer of a stack holds the commits of the layers below it.
      const lower = artifact("feat/lower-layer", "2026-11-04T12:00:00Z");
      expect(
        pickSource(
          [lower],
          onManualRun(["sha-head", lower.workflow_run.head_sha]),
        ),
      ).toBe(lower);
    });

    it("prefers a develop build, even an older one", () => {
      const develop = artifact("develop", "2026-11-03T12:00:00Z");
      const own = artifact("feat/thing", "2026-11-04T12:00:00Z");
      expect(
        pickSource([own, develop], onManualRun([own.workflow_run.head_sha])),
      ).toBe(develop);
    });

    it("never takes a build of a commit outside its history", () => {
      const upper = artifact("feat/upper-layer", "2026-11-04T12:00:00Z");
      const develop = artifact("develop", "2026-11-03T12:00:00Z");
      const ctx = onManualRun(["sha-head"]);
      expect(pickSource([upper], ctx)).toBeUndefined();
      expect(pickSource([upper, develop], ctx)).toBe(develop);
    });

    it("never takes a fork's build, even of a commit in its history", () => {
      // A fork's commit can be merged into the branch; its binary still comes
      // from the fork's own copy of the workflow.
      const fork = artifact("feat/thing", "2026-11-04T12:00:00Z", {
        headRepositoryId: FORK,
      });
      expect(
        pickSource([fork], onManualRun([fork.workflow_run.head_sha])),
      ).toBeUndefined();
    });
  });

  it("finds nothing in an empty list", () => {
    expect(pickSource([], onMergeQueue)).toBeUndefined();
  });
});

describe("readRunContext", () => {
  const env = {
    GITHUB_REPOSITORY: "streamyfin/streamyfin",
    GITHUB_SHA: "sha-head",
    REPOSITORY_ID: String(REPO),
  };
  const manualRun = {
    ...env,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF_NAME: "feat/thing",
  };

  let fetchMock: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
  });
  afterEach(() => {
    fetchMock.mockRestore();
  });

  const answerWith = (...pages: string[][]) => {
    for (const shas of pages) {
      fetchMock.mockResolvedValueOnce(
        Response.json({ commits: shas.map((sha) => ({ sha })) }),
      );
    }
  };

  it("keeps the pushed commit on a push", async () => {
    expect(
      await readRunContext({
        ...env,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF_NAME: "develop",
      }),
    ).toEqual({ repositoryId: REPO, pushedCommit: "sha-head" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives a push to master no merge queue build", async () => {
    expect(
      await readRunContext({
        ...env,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF_NAME: "master",
      }),
    ).toEqual({ repositoryId: REPO });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads nothing more on a merge queue entry", async () => {
    expect(
      await readRunContext({
        ...env,
        GITHUB_EVENT_NAME: "merge_group",
        GITHUB_REF_NAME: QUEUE_BRANCH,
      }),
    ).toEqual({ repositoryId: REPO });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads every page of a manual run's commits since develop", async () => {
    const first = Array.from({ length: 100 }, (_, i) => `sha-${i}`);
    answerWith(first, ["sha-last"]);
    const ctx = await readRunContext(manualRun);
    expect(ctx.manualRunCommits).toEqual(
      new Set(["sha-head", ...first, "sha-last"]),
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/streamyfin/streamyfin/compare/develop...sha-head?per_page=100&page=1",
      "https://api.github.com/repos/streamyfin/streamyfin/compare/develop...sha-head?per_page=100&page=2",
    ]);
  });

  it("keeps the launched commit of a branch develop already contains", async () => {
    // The comparison lists no commit then, not even the launched one.
    answerWith([]);
    const ctx = await readRunContext(manualRun);
    expect(ctx.manualRunCommits).toEqual(new Set(["sha-head"]));
  });

  it("gives a manual run on develop no other branch's build", async () => {
    // Every pull request reuses what this run uploads.
    answerWith(["sha-head"]);
    expect(
      await readRunContext({ ...manualRun, GITHUB_REF_NAME: "develop" }),
    ).toEqual({ repositoryId: REPO });
  });

  it("fails when the comparison fails, so every app builds in full", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(readRunContext(manualRun)).rejects.toThrow("503");
  });

  it("reads a pull request's branch and commits", async () => {
    fetchMock.mockResolvedValueOnce(Response.json([{ sha: "sha-mine" }]));
    expect(
      await readRunContext({
        ...env,
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF_NAME: "12/merge",
        PR_NUMBER: "12",
        PR_HEAD_REF: "feat/thing",
        PR_HEAD_REPO_ID: String(REPO),
      }),
    ).toEqual(onPullRequest("feat/thing", ["sha-mine"]));
  });

  it("reads every page of a pull request's commits", async () => {
    const first = Array.from({ length: 100 }, (_, i) => `sha-${i}`);
    for (const shas of [first, ["sha-last"]]) {
      fetchMock.mockResolvedValueOnce(
        Response.json(shas.map((sha) => ({ sha }))),
      );
    }
    const ctx = await readRunContext({
      ...env,
      GITHUB_EVENT_NAME: "pull_request",
      PR_NUMBER: "12",
      PR_HEAD_REF: "feat/thing",
      PR_HEAD_REPO_ID: String(REPO),
    });
    expect(ctx.pullRequest?.commits).toEqual(new Set([...first, "sha-last"]));
  });
});
