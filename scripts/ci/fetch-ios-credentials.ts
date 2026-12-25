/**
 * Downloads the App Store signing files for a CI IPA from EAS, the way
 * `eas build --local` does, so no copy of them lives in GitHub secrets.
 *
 * CI fetches existing credentials and fails if they expire. Renew both phone
 * profiles and the distribution certificate before 2027-04-12 via the EAS
 * build in release.yml or a manual `eas credentials -p ios` run.
 *
 * This uses the GraphQL queries of eas-cli itself
 * (`credentials/ios/api/graphql/queries/` in the `eas-cli` package). They are
 * not a documented API: when EAS changes them, this script fails, and the
 * signed job fails with it instead of shipping an unsigned IPA.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import plist from "simple-plist";

const GRAPHQL_URL = "https://api.expo.dev/graphql";
const DISTRIBUTION = "APP_STORE";
const RENEW_CREDENTIALS =
  "Renew it with the EAS build in release.yml or run `eas credentials -p ios`.";

const APP_IDENTIFIER_QUERY = `
  query AppleAppIdentifier($accountName: String!, $bundleIdentifier: String!) {
    account {
      byName(accountName: $accountName) {
        appleAppIdentifiers(bundleIdentifier: $bundleIdentifier) { id }
      }
    }
  }
`;

const BUILD_CREDENTIALS_QUERY = `
  query IosBuildCredentials(
    $projectFullName: String!
    $appleAppIdentifierId: String!
    $iosDistributionType: IosDistributionType!
  ) {
    app {
      byFullName(fullName: $projectFullName) {
        iosAppCredentials(filter: { appleAppIdentifierId: $appleAppIdentifierId }) {
          iosAppBuildCredentialsList(filter: { iosDistributionType: $iosDistributionType }) {
            distributionCertificate { id certificateP12 certificatePassword validityNotAfter }
            provisioningProfile { provisioningProfile }
          }
        }
      }
    }
  }
`;

// The read-only query behind `eas build:version:get`. CI uses the remote build
// number for the phone bundle identifier without incrementing it.
const BUILD_VERSION_QUERY = `
  query LatestAppVersion($appId: String!, $applicationIdentifier: String!) {
    app {
      byId(appId: $appId) {
        latestAppVersionByPlatformAndApplicationIdentifier(
          platform: IOS
          applicationIdentifier: $applicationIdentifier
        ) { buildVersion }
      }
    }
  }
`;

export const readSigningProfiles = (dir: string) =>
  JSON.parse(readFileSync(path.join(dir, "profiles.json"), "utf8")) as Record<
    string,
    string
  >;

export const readProvisioningProfile = (profilePath: string) =>
  plist.parse<{
    Entitlements: Record<string, unknown>;
    TeamIdentifier: string[];
  }>(
    execFileSync(
      "openssl",
      ["cms", "-verify", "-noverify", "-inform", "DER", "-in", profilePath],
      { stdio: ["ignore", "pipe", "pipe"] },
    ),
  );

export const APP_GROUPS = "com.apple.security.application-groups";

export function assertAppGroupsAuthorized(
  profileEntitlements: Record<string, unknown>,
  requested: readonly string[],
) {
  const groups = profileEntitlements[APP_GROUPS];
  const authorized =
    Array.isArray(groups) &&
    groups.every(
      (group) => typeof group === "string" && group.trim().length > 0,
    )
      ? groups
      : [];
  const missing = requested.filter((group) => !authorized.includes(group));
  if (missing.length) {
    throw new Error(
      `The provisioning profile does not authorize app groups: ${missing.join(", ")}.`,
    );
  }
}

interface BuildCredentialsResponse {
  app: {
    byFullName: {
      iosAppCredentials: {
        iosAppBuildCredentialsList: {
          distributionCertificate: {
            id: string;
            certificateP12: string | null;
            certificatePassword: string | null;
            validityNotAfter: string | null;
          } | null;
          provisioningProfile: { provisioningProfile: string | null } | null;
        }[];
      }[];
    };
  };
}

export interface TargetCredentials {
  bundleIdentifier: string;
  certificateId: string;
  certificateP12: string;
  certificatePassword: string;
  certificateValidUntil: string | null;
  provisioningProfile: string;
}

/** Reads one target's App Store credentials out of the GraphQL answer. */
export const parseBuildCredentials = (
  bundleIdentifier: string,
  data: BuildCredentialsResponse,
): TargetCredentials => {
  const build =
    data.app.byFullName.iosAppCredentials[0]?.iosAppBuildCredentialsList[0];
  const certificate = build?.distributionCertificate;
  const profile = build?.provisioningProfile?.provisioningProfile;
  if (!certificate?.certificateP12 || !profile) {
    throw new Error(
      `EAS has no complete ${DISTRIBUTION} credentials for ${bundleIdentifier}. Run \`eas credentials -p ios\` to set them up.`,
    );
  }
  return {
    bundleIdentifier,
    certificateId: certificate.id,
    certificateP12: certificate.certificateP12,
    certificatePassword: certificate.certificatePassword ?? "",
    certificateValidUntil: certificate.validityNotAfter ?? null,
    provisioningProfile: profile,
  };
};

/**
 * Fails on a provisioning profile that has expired, or whose date cannot be
 * read. zsign checks only the key and the team, so it would sign an IPA that
 * installs nowhere and the job would pass. Signing in CI only reads the profile.
 */
export const assertProfileValid = (
  bundleIdentifier: string,
  profileBase64: string,
  now = new Date(),
) => {
  // The profile is a signed message whose plist is plain text.
  const text = Buffer.from(profileBase64, "base64").toString("latin1");
  const match = /<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/.exec(text);
  const expires = match ? new Date(match[1]) : undefined;
  if (!expires || Number.isNaN(expires.getTime())) {
    throw new Error(
      `The ${DISTRIBUTION} profile for ${bundleIdentifier} has no readable expiration date.`,
    );
  }
  if (expires <= now) {
    throw new Error(
      `The ${DISTRIBUTION} profile for ${bundleIdentifier} expired on ${expires.toISOString()}. ${RENEW_CREDENTIALS}`,
    );
  }
};

/**
 * Fails on a distribution certificate that has expired, or whose end date EAS
 * does not give. zsign checks that the key matches the certificate, not its
 * dates, so it would sign an IPA App Store Connect refuses and pass.
 */
export const assertCertificateValid = (
  bundleIdentifier: string,
  validUntil: string | null,
  now = new Date(),
) => {
  const expires = validUntil ? new Date(validUntil) : undefined;
  if (!expires || Number.isNaN(expires.getTime())) {
    throw new Error(
      `EAS gives no validity date for the certificate of ${bundleIdentifier}.`,
    );
  }
  if (expires <= now) {
    throw new Error(
      `The distribution certificate of ${bundleIdentifier} expired on ${expires.toISOString()}. ${RENEW_CREDENTIALS}`,
    );
  }
};

/**
 * Checks that every target is signed by one certificate, because zsign signs
 * the app and its extensions with a single identity.
 */
export const assertOneCertificate = (targets: TargetCredentials[]) => {
  const ids = new Set(targets.map((t) => t.certificateId));
  if (ids.size !== 1) {
    throw new Error(
      `The targets use ${ids.size} distribution certificates; repack signs them all with one.`,
    );
  }
};

const query = async <T>(
  token: string,
  document: string,
  variables: Record<string, string>,
): Promise<T> => {
  const response = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query: document, variables }),
  });
  const body = (await response.json()) as {
    data?: T;
    errors?: { message: string }[];
  };
  if (!response.ok || body.errors?.length || !body.data) {
    const messages = body.errors?.map((e) => e.message).join("; ");
    throw new Error(
      `EAS answered ${response.status}: ${messages ?? "no data"}`,
    );
  }
  return body.data;
};

/**
 * Usage: `bun scripts/ci/fetch-ios-credentials.ts <dir> [--build-number] <bundle id> ...`
 *
 * Writes `identity.p12`, its password as `password`, one profile per bundle
 * identifier, and `profiles.json` (bundle identifier to profile path) to
 * `<dir>`, readable by the runner's user only. Reads `EXPO_TOKEN`, and the
 * account and project from `app.json`. `--build-number` also writes the app's
 * remote iOS version to `build-number`.
 *
 * The password must never reach the log or `$GITHUB_OUTPUT`: masking it means
 * printing it as a workflow command, and a newline in it would inject outputs.
 */
const main = async () => {
  const [dir, ...args] = process.argv.slice(2);
  const fetchBuildNumber = args[0] === "--build-number";
  const bundleIdentifiers = fetchBuildNumber ? args.slice(1) : args;
  const token = process.env.EXPO_TOKEN ?? "";
  if (!token)
    throw new Error("Fetching iOS signing credentials needs EXPO_TOKEN.");
  const { expo } = JSON.parse(readFileSync("app.json", "utf8"));
  const projectFullName = `@${expo.owner}/${expo.slug}`;

  const targets: TargetCredentials[] = [];
  for (const bundleIdentifier of bundleIdentifiers) {
    const identifiers = await query<{
      account: { byName: { appleAppIdentifiers: { id: string }[] } };
    }>(token, APP_IDENTIFIER_QUERY, {
      accountName: expo.owner,
      bundleIdentifier,
    });
    const appleAppIdentifierId =
      identifiers.account.byName.appleAppIdentifiers[0]?.id;
    if (!appleAppIdentifierId) {
      throw new Error(`EAS knows no Apple app identifier ${bundleIdentifier}`);
    }
    const data = await query<BuildCredentialsResponse>(
      token,
      BUILD_CREDENTIALS_QUERY,
      {
        projectFullName,
        appleAppIdentifierId,
        iosDistributionType: DISTRIBUTION,
      },
    );
    const credentials = parseBuildCredentials(bundleIdentifier, data);
    assertProfileValid(bundleIdentifier, credentials.provisioningProfile);
    assertCertificateValid(bundleIdentifier, credentials.certificateValidUntil);
    targets.push(credentials);
  }
  assertOneCertificate(targets);

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dir, "identity.p12"),
    Buffer.from(targets[0].certificateP12, "base64"),
    { mode: 0o600 },
  );
  writeFileSync(path.join(dir, "password"), targets[0].certificatePassword, {
    mode: 0o600,
  });
  const profiles: Record<string, string> = {};
  for (const target of targets) {
    const file = path.join(dir, `${target.bundleIdentifier}.mobileprovision`);
    writeFileSync(file, Buffer.from(target.provisioningProfile, "base64"), {
      mode: 0o600,
    });
    profiles[target.bundleIdentifier] = file;
  }
  writeFileSync(path.join(dir, "profiles.json"), JSON.stringify(profiles));

  if (fetchBuildNumber) {
    const data = await query<{
      app: {
        byId: {
          latestAppVersionByPlatformAndApplicationIdentifier: {
            buildVersion: string;
          } | null;
        };
      };
    }>(token, BUILD_VERSION_QUERY, {
      appId: expo.extra.eas.projectId,
      applicationIdentifier: expo.ios.bundleIdentifier,
    });
    const version =
      data.app.byId.latestAppVersionByPlatformAndApplicationIdentifier
        ?.buildVersion;
    if (!version || !/^\d+(?:\.\d+){0,2}$/.test(version)) {
      throw new Error("EAS returned no valid remote iOS build number.");
    }
    writeFileSync(path.join(dir, "build-number"), version);
  }
  console.log(
    `Fetched ${DISTRIBUTION} credentials for ${bundleIdentifiers.join(", ")}`,
  );
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
