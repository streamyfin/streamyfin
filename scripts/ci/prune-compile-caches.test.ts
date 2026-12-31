import {
  type Cache,
  parseArgs,
  pruneCompileCaches,
} from "./prune-compile-caches";

const DEVELOP = "refs/heads/develop";
const sha = (digit: string) => digit.repeat(40);
const hash = (digit: string) => digit.repeat(64);

const cache = (
  id: number,
  key: string,
  createdAt: string,
  { ref = DEVELOP, readAt = createdAt } = {},
): Cache & { last_accessed_at: string } => ({
  id,
  ref,
  key,
  created_at: createdAt,
  last_accessed_at: readAt,
  size_in_bytes: 1_000_000,
});

const PHONE = "android-compile-phone-X64-";
const TV = "android-compile-tv-X64-";
const IOS = "ccache-ios-phone-unsigned-ARM64-";
const TVOS = "ccache-tvos-ARM64-";
const GRADLE = "Linux-X64-gradle-";
const BUN = "Linux-X64-bun-";

/** GitHub as `gh` shows it: one answer to the list, and every deletion recorded. */
const github = (caches: Cache[] | Error) => {
  const deleted: number[] = [];
  const failures = new Map<number, string>();
  const gh = (args: string[]) => {
    if (!args.includes("DELETE")) {
      if (caches instanceof Error) throw caches;
      // Two pages, as --paginate --slurp returns them.
      return JSON.stringify([
        { total_count: caches.length, actions_caches: caches.slice(0, 1) },
        { total_count: caches.length, actions_caches: caches.slice(1) },
      ]);
    }
    const id = Number(
      args.at(-1)?.match(/^repos\/o\/r\/actions\/caches\/(\d+)$/)?.[1],
    );
    const failure = failures.get(id);
    if (failure) throw new Error(`Command failed: gh\ngh: ${failure}`);
    deleted.push(id);
    return "";
  };
  return { gh, deleted, failures };
};

const run = (
  gh: (args: string[]) => string,
  { ref = DEVELOP, dryRun = false } = {},
) => {
  const lines: string[] = [];
  const ok = pruneCompileCaches({
    repository: "o/r",
    ref,
    gh,
    dryRun,
    log: (line) => lines.push(line),
  });
  return { ok, lines };
};

describe("pruneCompileCaches", () => {
  it("keeps the newest cache of each job and deletes the older ones", () => {
    const { gh, deleted } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T15:33:30.5Z"),
      cache(2, `${TV}${sha("a")}`, "2026-12-30T15:43:12Z"),
      cache(3, `${PHONE}${sha("b")}`, "2026-12-30T15:56:16.503333333Z"),
      cache(4, `${TV}${sha("b")}`, "2026-12-30T15:56:32Z"),
      cache(5, `${PHONE}${sha("c")}`, "2026-12-29T10:00:00Z"),
      cache(6, `${IOS}${sha("a")}`, "2026-12-28T10:00:00Z"),
      cache(7, `${TVOS}${sha("a")}`, "2026-12-27T10:00:00Z"),
      cache(8, `${TVOS}${sha("b")}`, "2026-12-29T10:00:00Z"),
    ]);
    expect(run(gh).ok).toBe(true);
    expect(deleted.sort()).toEqual([1, 2, 5, 7]);
  });

  // One per version of the dependencies: a pull request behind develop falls back
  // on the newest, which was filled on top of the one it asks for.
  it("keeps the newest download cache of Gradle and of Bun", () => {
    const { gh, deleted } = github([
      cache(1, `${GRADLE}${hash("a")}`, "2026-12-30T15:56:35Z"),
      cache(2, `${GRADLE}${hash("b")}`, "2026-12-30T16:17:43Z"),
      cache(3, `${BUN}${hash("a")}`, "2026-12-30T15:08:49Z"),
      cache(4, `${BUN}${hash("b")}`, "2026-12-30T16:23:40Z"),
      cache(5, `${BUN}${hash("c")}`, "2026-12-30T16:19:02Z"),
    ]);
    expect(run(gh).ok).toBe(true);
    expect(deleted.sort()).toEqual([1, 3, 5]);
  });

  // restore-keys gives the entry created last. A pull request that started
  // before it was saved can still have read an older one since.
  it("goes by the creation, not by the last read", () => {
    const { gh, deleted } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T15:00:00Z", {
        readAt: "2026-12-30T17:00:00Z",
      }),
      cache(2, `${PHONE}${sha("b")}`, "2026-12-30T16:00:00Z"),
    ]);
    run(gh);
    expect(deleted).toEqual([1]);
  });

  it("leaves the caches of every other ref alone", () => {
    const { gh, deleted } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T15:00:00Z", {
        ref: "refs/pull/42/merge",
      }),
      cache(2, `${PHONE}${sha("b")}`, "2026-12-30T15:00:00Z", {
        ref: "refs/heads/develop-2",
      }),
      cache(3, `${PHONE}${sha("c")}`, "2026-12-30T16:00:00Z"),
    ]);
    run(gh);
    expect(deleted).toEqual([]);
  });

  it("is not told which cache is newest by another ref", () => {
    const { gh, deleted } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T15:00:00Z"),
      cache(2, `${PHONE}${sha("b")}`, "2026-12-30T16:00:00Z", {
        ref: "refs/heads/gh-readonly-queue/develop/pr-1",
      }),
    ]);
    run(gh);
    expect(deleted).toEqual([]);
  });

  it.each([
    [
      "the project's own Gradle folder",
      (n: string) => `Linux-X64-android-gradle-develop-${hash(n)}`,
    ],
    ["the Mac's Bun cache", (n: string) => `macOS-ARM64-bun-${hash(n)}`],
    ["a commit in place of a hash", (n: string) => `${GRADLE}${sha(n)}`],
    ["a hash in place of a commit", (n: string) => `${PHONE}${hash(n)}`],
    ["something after the hash", (n: string) => `${BUN}${hash(n)}-v2`],
    ["a Bun binary", (n: string) => `bun-${n.repeat(27)}=`],
    ["a short commit", (n: string) => `${PHONE}${n.repeat(39)}`],
    ["a long commit", (n: string) => `${PHONE}${n.repeat(41)}`],
    ["no architecture", (n: string) => `ccache-tvos-${sha(n)}`],
    ["no job", (n: string) => `ccache-ARM64-${sha(n)}`],
    ["something after the commit", (n: string) => `${PHONE}${sha(n)}-v2`],
    ["something before the family", (n: string) => `my-${PHONE}${sha(n)}`],
    ["another family", (n: string) => `metro-phone-X64-${sha(n)}`],
  ])("leaves a key it does not know alone: %s", (_, key) => {
    const { gh, deleted } = github([
      cache(1, key("a"), "2026-12-30T15:00:00Z"),
      cache(2, key("b"), "2026-12-30T16:00:00Z"),
    ]);
    expect(run(gh).ok).toBe(true);
    expect(deleted).toEqual([]);
  });

  // GitHub lists by last read, so a build that reads a cache between two pages
  // can move it onto both.
  it("keeps the newest cache when two pages list it", () => {
    const newest = cache(2, `${PHONE}${sha("b")}`, "2026-12-30T16:00:00Z");
    const { gh, deleted } = github([
      newest,
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T15:00:00Z"),
      { ...newest },
    ]);
    run(gh);
    expect(deleted).toEqual([1]);
  });

  it("deletes nothing when there is no cache", () => {
    const { gh, deleted } = github([]);
    expect(run(gh).ok).toBe(true);
    expect(deleted).toEqual([]);
  });

  it("deletes nothing when the list cannot be read", () => {
    const { gh, deleted } = github(new Error("gh: HTTP 502"));
    expect(() => run(gh)).toThrow("HTTP 502");
    expect(deleted).toEqual([]);
  });

  it("deletes nothing when one cache has no readable date", () => {
    const { gh, deleted } = github([
      cache(1, `${TV}${sha("a")}`, "2026-12-30T15:00:00Z"),
      cache(2, `${TV}${sha("b")}`, "2026-12-30T16:00:00Z"),
      cache(3, `${PHONE}${sha("a")}`, "soon"),
      cache(4, `${PHONE}${sha("b")}`, "2026-12-30T16:00:00Z"),
    ]);
    expect(() => run(gh)).toThrow("soon");
    expect(deleted).toEqual([]);
  });

  // GitHub drops caches on its own, between the list and the deletion too.
  it("takes a cache that is already gone for deleted", () => {
    const { gh, deleted, failures } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T14:00:00Z"),
      cache(2, `${PHONE}${sha("b")}`, "2026-12-30T15:00:00Z"),
      cache(3, `${PHONE}${sha("c")}`, "2026-12-30T16:00:00Z"),
    ]);
    failures.set(1, "Not Found (HTTP 404)");
    expect(run(gh).ok).toBe(true);
    expect(deleted).toEqual([2]);
  });

  it("goes on after a deletion GitHub refuses, and says it failed", () => {
    const { gh, deleted, failures } = github([
      cache(1, `${PHONE}${sha("a")}`, "2026-12-30T14:00:00Z"),
      cache(2, `${PHONE}${sha("b")}`, "2026-12-30T15:00:00Z"),
      cache(3, `${PHONE}${sha("c")}`, "2026-12-30T16:00:00Z"),
    ]);
    failures.set(1, "Resource not accessible by integration (HTTP 403)");
    const { ok, lines } = run(gh);
    expect(ok).toBe(false);
    expect(deleted).toEqual([2]);
    expect(lines).toContainEqual(
      expect.stringMatching(/^::error::.*HTTP 403/s),
    );
  });

  it("names every cache in a dry run and deletes none", () => {
    const keys = [`${PHONE}${sha("a")}`, `${PHONE}${sha("b")}`, "bun-x="];
    const { gh, deleted } = github(
      keys.map((key, i) => cache(i + 1, key, `2026-12-30T1${i}:00:00Z`)),
    );
    const { ok, lines } = run(gh, { dryRun: true });
    expect(ok).toBe(true);
    expect(deleted).toEqual([]);
    const lineOf = (key: string) => lines.find((line) => line.includes(key));
    expect(lineOf(keys[0])).toMatch(/^would delete /);
    expect(lineOf(keys[1])).toMatch(/^newest, kept /);
    expect(lineOf(keys[2])).toMatch(/^left alone /);
  });
});

describe("parseArgs", () => {
  it("works on develop unless told otherwise", () => {
    expect(parseArgs([])).toEqual({ ref: DEVELOP, dryRun: false });
    expect(parseArgs(["--dry-run", "--ref", "refs/heads/try"])).toEqual({
      ref: "refs/heads/try",
      dryRun: true,
    });
  });

  // A misspelt --dry-run would delete for real.
  it.each([
    [["--dryrun"]],
    [["-n"]],
    [["develop"]],
    [["--ref"]],
    [["--ref", "develop"]],
    [["--ref", "--dry-run"]],
    [["--ref", "refs/pull/42/merge"]],
  ])("refuses %j", (args) => {
    expect(() => parseArgs(args)).toThrow(/Usage: /);
  });
});
