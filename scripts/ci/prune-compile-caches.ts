import { execFileSync } from "node:child_process";

/** Delete the caches of develop that a newer one replaces.
 *
 * setup-android-cache and setup-ccache end their key with the commit, so every
 * full build on develop saves a new entry. They restore by the part before the
 * commit, which gives the entry created last: the older ones only take room.
 * GitHub keeps 10 GB for the whole repository and drops first what was read the
 * longest ago, so they pushed out the caches of the iPhone and the Apple TV,
 * which are only read when their native code changes.
 *
 * What Gradle and Bun download on Linux is saved under a hash of the files that
 * name the versions, 1.5 GB and 0.7 GB for each new one. Every workflow hashes
 * the same files, so develop reads one key at a time. A pull request behind it
 * asks for an older key, and gets the newest through restore-keys: that one was
 * filled on top of the older ones, and only what it lacks is downloaded again.
 *
 * Only a key of one of these two shapes, on that one branch, is ever deleted.
 *
 * Usage: `bun scripts/ci/prune-compile-caches.ts [--ref refs/heads/<branch>] [--dry-run]`
 * with GH_TOKEN and GITHUB_REPOSITORY set. A dry run names what it would delete.
 */

export type Cache = {
  id: number;
  ref: string;
  key: string;
  created_at: string;
  size_in_bytes: number;
};

type Options = {
  repository: string;
  ref: string;
  gh: (args: string[]) => string;
  dryRun: boolean;
  log: (line: string) => void;
};

/** `<family>-<job>-<runner.arch>-`, then the commit. */
const COMPILE_CACHE_KEY =
  /^((?:android-compile|ccache)-[\w-]+-(?:X86|X64|ARM|ARM64)-)[0-9a-f]{40}$/;

/** `<runner.os>-<runner.arch>-<tool>-`, then a hash of files. */
const DOWNLOAD_CACHE_KEY = /^(Linux-X64-(?:gradle|bun)-)[0-9a-f]{64}$/;

/** What the caches that replace each other share: the prefix they are restored by. */
export const familyOf = (key: string): string | undefined =>
  (key.match(COMPILE_CACHE_KEY) ?? key.match(DOWNLOAD_CACHE_KEY))?.[1];

const createdAt = (cache: Cache): number => {
  const time = Date.parse(cache.created_at);
  // Compared as NaN, it could make the newest cache pass for an old one.
  if (Number.isNaN(time)) {
    throw new Error(`${cache.key} was created at "${cache.created_at}"`);
  }
  return time;
};

const megabytes = (caches: Cache[]) =>
  `${Math.round(caches.reduce((sum, cache) => sum + cache.size_in_bytes, 0) / 1e6)} MB`;

/** Returns false when GitHub refused a deletion. Throws before the first one if the list cannot be read. */
export const pruneCompileCaches = ({
  repository,
  ref,
  gh,
  dryRun,
  log,
}: Options): boolean => {
  const caches = `repos/${repository}/actions/caches`;
  const pages: { actions_caches: Cache[] }[] = JSON.parse(
    gh([
      "api",
      "--paginate",
      "--slurp",
      `${caches}?ref=${encodeURIComponent(ref)}&per_page=100`,
    ]),
  );
  const onRef = pages
    .flatMap((page) => page.actions_caches)
    .filter((cache) => cache.ref === ref);

  const newest = new Map<string, Cache>();
  for (const cache of onRef) {
    const family = familyOf(cache.key);
    if (!family) continue;
    const known = newest.get(family);
    if (!known || createdAt(cache) > createdAt(known)) {
      newest.set(family, cache);
    }
  }

  const stale: Cache[] = [];
  for (const cache of onRef) {
    const family = familyOf(cache.key);
    let fate = "left alone";
    if (family && newest.get(family)?.id === cache.id) {
      fate = "newest, kept";
    } else if (family) {
      stale.push(cache);
      fate = dryRun ? "would delete" : "to delete";
    }
    log(`${fate} ${cache.key} (${cache.id}, ${megabytes([cache])})`);
  }

  const deleted: Cache[] = [];
  let ok = true;
  for (const cache of dryRun ? [] : stale) {
    try {
      gh(["api", "--method", "DELETE", `${caches}/${cache.id}`]);
      deleted.push(cache);
    } catch (error) {
      // GitHub evicts on its own too.
      if (String(error).includes("HTTP 404")) {
        log(`already gone: ${cache.key}`);
        continue;
      }
      ok = false;
      log(`::error::${cache.key}: ${error}`);
    }
  }
  log(
    dryRun
      ? `Would delete ${stale.length} of ${onRef.length} caches on ${ref}: ${megabytes(stale)} of ${megabytes(onRef)}`
      : `Deleted ${deleted.length} of ${onRef.length} caches on ${ref}: ${megabytes(deleted)} of ${megabytes(onRef)}`,
  );
  return ok;
};

const USAGE =
  "Usage: prune-compile-caches.ts [--ref refs/heads/<branch>] [--dry-run]";

export const parseArgs = (args: string[]) => {
  const options = { ref: "refs/heads/develop", dryRun: false };
  const rest = [...args];
  while (rest.length > 0) {
    const arg = rest.shift();
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--ref" && rest[0]?.startsWith("refs/heads/")) {
      options.ref = rest.shift() as string;
    } else {
      throw new Error(`Cannot read ${arg} ${rest[0] ?? ""}. ${USAGE}`);
    }
  }
  return options;
};

const main = () => {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is not set");
  const ok = pruneCompileCaches({
    repository,
    ...parseArgs(process.argv.slice(2)),
    gh: (args) => execFileSync("gh", args, { encoding: "utf8" }),
    log: console.log,
  });
  if (!ok) process.exitCode = 1;
};

if (require.main === module) {
  main();
}
