/**
 * Live series request checks must only send fixture credentials to loopback servers.
 * Run setup.py and seed.py first, then:
 * bun e2e/suites/syncplay/seerr-series-request-integration.ts
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { resolveItemImage } from "../../../utils/jellyfin/image/resolveItemImage";
import { titleOf, yearOf } from "../../../utils/seerr/media";
import {
  seerrTabGroup,
  seerrTabGroupOrHome,
} from "../../../utils/seerr/navigation";
import { hasPermission, Permission } from "../../../utils/seerr/permissions";
import { requestOffer } from "../../../utils/seerr/requests";
import { seasonRows, unrequestedSeasons } from "../../../utils/seerr/seasons";
import { seerrSeriesPageParams } from "../../../utils/seerr/seriesRequest";
import { MediaType, type TvDetails } from "../../../utils/seerr/types";

type Credentials = {
  url: string;
  password: string;
  host: { name: string; userId: string; token: string };
};
type Check = { name: string; passed: boolean; detail?: string };

const directory = import.meta.dir;
const reportPath = join(
  directory,
  "artifacts/seerr-series-request-integration.json",
);
const checks: Check[] = [];
const shows = [
  { name: "Annie Oakley", id: "13577", year: 1954 },
  { name: "Flash Gordon", id: "15116", year: 1954 },
  { name: "Lights Out", id: "24684", year: 1949 },
  { name: "Rocky Jones, Space Ranger", id: "13842", year: 1954 },
] as const;

class FixtureError extends Error {}

const check = (name: string, condition: unknown) => {
  checks.push({ name, passed: !!condition });
};

type AttemptResult<T> =
  | { passed: true; value: T }
  | { passed: false; detail: string };

async function runAttempt<T>(
  work: () => Promise<T>,
): Promise<AttemptResult<T>> {
  try {
    return { passed: true, value: await work() };
  } catch (error) {
    return {
      passed: false,
      detail:
        error instanceof FixtureError ? error.message : "Operation failed",
    };
  }
}

async function attempt<T>(name: string, work: () => Promise<T>) {
  const outcome = await runAttempt(work);
  if (outcome.passed) {
    checks.push({ name, passed: true });
    return outcome.value;
  }
  checks.push({ name, passed: false, detail: outcome.detail });
  return undefined;
}

function loopback(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FixtureError("Invalid fixture URL");
  }
  if (
    url.hostname !== "127.0.0.1" ||
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new FixtureError("Fixture URL must be an HTTP 127.0.0.1 origin");
  }
  return url.origin;
}

async function credentials(): Promise<Credentials> {
  let raw: string;
  try {
    raw = await readFile(join(directory, ".state/credentials.json"), "utf8");
  } catch {
    throw new FixtureError("Missing fixture credentials; run e2e:setup first");
  }
  let creds: Credentials;
  try {
    creds = JSON.parse(raw) as Credentials;
  } catch {
    throw new FixtureError("Invalid fixture credentials; run e2e:setup");
  }
  loopback(creds.url);
  if (
    !creds.host?.name ||
    !creds.host.userId ||
    !creds.host.token ||
    !creds.password
  ) {
    throw new FixtureError("Fixture credentials are incomplete; run e2e:setup");
  }
  return creds;
}

async function seerrUrl(): Promise<string> {
  let env = "";
  try {
    env = await readFile(join(directory, ".env"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const explicit = process.env.SYNCPLAY_SEERR_PORT?.trim();
  const saved = /^SYNCPLAY_SEERR_PORT=(.*)$/m.exec(env)?.[1].trim();
  if (explicit && saved && explicit !== saved) {
    throw new FixtureError(
      `SYNCPLAY_SEERR_PORT=${explicit} conflicts with ${saved} in fixture .env`,
    );
  }
  const port = explicit || saved || "15055";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new FixtureError("Invalid SYNCPLAY_SEERR_PORT");
  }
  return loopback(`http://127.0.0.1:${port}`);
}

async function request(
  url: string,
  path: string,
  options: RequestInit = {},
): Promise<Response> {
  const response = await fetch(`${url}${path}`, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new FixtureError(`${path} returned HTTP ${response.status}`);
  }
  return response;
}

async function run() {
  const creds = await attempt(
    "Read loopback Jellyfin credentials",
    credentials,
  );
  const seerr = await attempt("Read loopback Seerr URL", seerrUrl);
  if (!creds || !seerr) return;

  const items = await attempt("Fetch Jellyfin series", async () => {
    const path = `/Users/${encodeURIComponent(creds.host.userId)}/Items?Recursive=true&IncludeItemTypes=Series&Fields=ProviderIds,Overview,ImageTags`;
    const response = await request(loopback(creds.url), path, {
      headers: { "X-Emby-Token": creds.host.token },
    });
    const body = (await response.json()) as { Items: BaseItemDto[] };
    if (!Array.isArray(body.Items)) {
      throw new FixtureError("Jellyfin returned no series list");
    }
    return body.Items;
  });
  const byName = new Map(items?.map((item) => [item.Name, item]) ?? []);
  check(
    "Seeded catalog includes four TMDB series and the unmatched Show",
    shows.every(
      (show) => byName.get(show.name)?.ProviderIds?.Tmdb === show.id,
    ) &&
      !!byName.get("Show") &&
      !byName.get("Show")?.ProviderIds?.Tmdb,
  );
  const placeholder = byName.get("Show");
  check(
    "Unmatched Show cannot open a Seerr series request",
    !!placeholder &&
      seerrSeriesPageParams({ item: placeholder, posterSrc: "" }) === undefined,
  );

  for (const show of shows) {
    const item = byName.get(show.name);
    const params = item && seerrSeriesPageParams({ item, posterSrc: "" });
    check(
      `${show.name}: Seerr series page parameters`,
      !!params &&
        params.id === show.id &&
        params.id === item?.ProviderIds?.Tmdb &&
        params.mediaType === MediaType.TV &&
        params.mediaTitle === show.name &&
        params.releaseYear === String(show.year) &&
        params.posterSrc === "" &&
        params.autoRequest === "true",
    );
    check(
      `${show.name}: poster resolves only when tagged`,
      !!item &&
        (item.ImageTags?.Primary
          ? resolveItemImage(item, "poster") !== null
          : resolveItemImage(item, "poster") === null),
    );
  }

  const cookie = await attempt("Sign in to Seerr", async () => {
    const response = await request(seerr, "/api/v1/auth/jellyfin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: creds.host.name,
        password: creds.password,
      }),
    });
    const session = response.headers
      .get("set-cookie")
      ?.match(/(?:^|,\s*)(connect\.sid=[^;,]+)/)?.[1];
    if (!session)
      throw new FixtureError("Seerr login returned no session cookie");
    return session;
  });
  const settings = await attempt("Fetch Seerr public settings", async () => {
    const response = await request(seerr, "/api/v1/settings/public");
    return (await response.json()) as { enableSpecialEpisodes?: boolean };
  });
  const me = await attempt("Fetch signed-in Seerr user", async () => {
    if (!cookie) throw new FixtureError("Seerr login did not succeed");
    const response = await request(seerr, "/api/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    return (await response.json()) as { permissions: number };
  });
  const permissions = [Permission.REQUEST, Permission.REQUEST_TV];
  check(
    "Signed-in user may request TV, while zero permissions may not",
    !!me &&
      hasPermission(permissions, me.permissions, { type: "or" }) &&
      !hasPermission(permissions, 0, { type: "or" }),
  );

  const detailsById = new Map<string, TvDetails>();
  const detailResults = await Promise.all(
    shows.map(async (show) => ({
      show,
      outcome: await runAttempt(async () => {
        if (!cookie) throw new FixtureError("Seerr login did not succeed");
        const response = await request(seerr, `/api/v1/tv/${show.id}`, {
          headers: { Cookie: cookie },
        });
        const details = (await response.json()) as TvDetails;
        if (String(details.id) !== show.id) {
          throw new FixtureError(
            `Seerr returned TMDB id ${details.id} for requested show ${show.id}`,
          );
        }
        if (!Array.isArray(details.seasons)) {
          throw new FixtureError(
            `Seerr returned no seasons list for ${show.id}`,
          );
        }
        return details;
      }),
    })),
  );
  for (const { show, outcome } of detailResults) {
    const details = outcome.passed ? outcome.value : undefined;
    checks.push(
      outcome.passed
        ? { name: `${show.name}: fetch Seerr TV details`, passed: true }
        : {
            name: `${show.name}: fetch Seerr TV details`,
            passed: false,
            detail: outcome.detail,
          },
    );
    if (details) detailsById.set(show.id, details);
    check(
      `${show.name}: title, year, overview, ratings, poster and cast`,
      !!details &&
        !!titleOf(details) &&
        !!yearOf(details) &&
        !!details.overview &&
        (details.voteAverage ?? 0) > 0 &&
        (details.voteCount ?? 0) > 0 &&
        !!details.posterPath &&
        (details.credits?.cast?.length ?? 0) > 0,
    );
    check(
      `${show.name}: offers a series request`,
      !!details &&
        !!me &&
        !!settings &&
        requestOffer(details, MediaType.TV, me.permissions, {
          specials: settings.enableSpecialEpisodes,
        }).offersRequest,
    );
  }

  const annie = detailsById.get("13577");
  const annieSeasons = annie && unrequestedSeasons(annie, { specials: false });
  const annieRows = annie && seasonRows(annie, { specials: false });
  check(
    "Annie Oakley offers unlocked seasons 1, 2 and 3",
    !!annieSeasons &&
      !!annieRows &&
      [1, 2, 3].every(
        (number) =>
          annieSeasons.includes(number) &&
          annieRows.some((row) => row.seasonNumber === number && !row.locked),
      ),
  );
  const lights = detailsById.get("24684");
  const lightsSeasons =
    lights && unrequestedSeasons(lights, { specials: false });
  check(
    "Lights Out excludes specials but offers seasons 1, 2 and 3",
    !!lights &&
      lights.seasons.some((season) => season.seasonNumber === 0) &&
      !!lightsSeasons &&
      !lightsSeasons.includes(0) &&
      [1, 2, 3].every((number) => lightsSeasons.includes(number)),
  );
  check(
    "Seerr navigation accepts supported tab groups and falls back from TV settings",
    [
      "(home)",
      "(libraries)",
      "(search)",
      "(more)",
      "(pinned)",
      "(tv-favorites)",
      "(tv-watchlists)",
    ].every((group) => seerrTabGroup(["(auth)", "(tabs)", group]) === group) &&
      seerrTabGroup(["(auth)", "(tabs)", "(tv-settings)"]) === undefined &&
      seerrTabGroupOrHome(["(auth)", "(tabs)", "(tv-settings)"]) === "(home)",
  );
}

try {
  await run();
} catch {
  checks.push({ name: "Complete integration run", passed: false });
}
await mkdir(join(directory, "artifacts"), { recursive: true });
await writeFile(reportPath, `${JSON.stringify({ checks }, null, 2)}\n`);
const failures = checks.filter((entry) => !entry.passed);
console.log(
  `Seerr series integration: ${checks.length - failures.length}/${checks.length} checks passed; report: ${reportPath}`,
);
for (const failure of failures) {
  console.error(
    `FAIL ${failure.name}${failure.detail ? `: ${failure.detail}` : ""}`,
  );
}
if (failures.length) process.exitCode = 1;
