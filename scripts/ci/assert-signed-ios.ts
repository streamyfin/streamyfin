/**
 * Checks the IPA that repack-signed-ios.ts signs with zsign-wasm before
 * either signed phone job uploads it in .github/workflows/build-apps.yml.
 *
 * zsign can exit zero with entitlements but an empty CMS slot if signing
 * fails. This can happen when Apple rotates to a WWDR intermediate missing
 * from zsign's embedded certificates. Without this check CI would upload an
 * invalid signature. The Linux runner has no codesign, so we read each
 * Mach-O code signature superblob directly and require a nonempty CMS slot.
 *
 * The app and download activity extension must each embed their own EAS
 * provisioning profile byte for byte, sign application-identifier as the
 * profile's team ID plus the bundle ID, and use the source IPA's build number
 * on repacks or the remote EAS number on fallback builds. Every bundle must
 * sign only the downloads app group, and its profile must authorize it.
 * Only the app must omit keychain-access-groups. A change to the app's
 * keychain group hides stored credentials and silently logs users out.
 * That must never ship.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import plist from "simple-plist";
import {
  APP_GROUPS,
  assertAppGroupsAuthorized,
  readProvisioningProfile,
  readSigningProfiles,
} from "./fetch-ios-credentials";

const MACH_O_64 = 0xfeedfacf;
const LC_CODE_SIGNATURE = 0x1d;
const EMBEDDED_SIGNATURE = 0xfade0cc0;
const XML_ENTITLEMENTS_SLOT = 5;
const XML_ENTITLEMENTS = 0xfade7171;
const CMS_SIGNATURE_SLOT = 0x10000;
const BLOB_WRAPPER = 0xfade0b01;

export function readSignedEntitlements(binary: Buffer) {
  if (binary.readUInt32LE(0) !== MACH_O_64) {
    throw new Error("Expected a thin 64-bit Mach-O executable.");
  }
  const commandCount = binary.readUInt32LE(16);
  let offset = 32;
  for (let i = 0; i < commandCount; i++) {
    const command = binary.readUInt32LE(offset);
    const size = binary.readUInt32LE(offset + 4);
    if (command === LC_CODE_SIGNATURE) {
      const start = binary.readUInt32LE(offset + 8);
      const end = start + binary.readUInt32LE(offset + 12);
      const signature = binary.subarray(start, end);
      if (signature.readUInt32BE(0) !== EMBEDDED_SIGNATURE) break;
      const count = signature.readUInt32BE(8);
      let xml: Buffer | undefined;
      let hasCmsSignature = false;
      for (let slot = 0; slot < count; slot++) {
        const index = 12 + slot * 8;
        const type = signature.readUInt32BE(index);
        const blob = signature.readUInt32BE(index + 4);
        const magic = signature.readUInt32BE(blob);
        const length = signature.readUInt32BE(blob + 4);
        if (length < 8 || blob + length > signature.length) {
          throw new Error("Invalid Mach-O signature blob length.");
        }
        if (type === XML_ENTITLEMENTS_SLOT && magic === XML_ENTITLEMENTS) {
          xml = signature.subarray(blob + 8, blob + length);
        }
        if (
          type === CMS_SIGNATURE_SLOT &&
          magic === BLOB_WRAPPER &&
          length > 8
        ) {
          hasCmsSignature = true;
        }
      }
      if (!xml) break;
      // zsign can emit entitlements and an empty CMS slot after a signing error.
      if (!hasCmsSignature)
        throw new Error("No CMS signature in the Mach-O executable.");
      return plist.parse<Record<string, unknown>>(xml);
    }
    offset += size;
  }
  throw new Error("No XML entitlements in the Mach-O code signature.");
}

export function assertBundleGroups(
  id: string,
  isApp: boolean,
  entitlements: Record<string, unknown>,
  profileEntitlements: Record<string, unknown>,
) {
  const groups = entitlements[APP_GROUPS];
  assert.deepEqual(
    groups,
    ["group.com.fredrikburmester.streamyfin.downloads"],
    `${id} must have exactly the downloads app group.`,
  );
  assertAppGroupsAuthorized(profileEntitlements, groups);
  if (isApp) {
    assert(
      !Object.hasOwn(entitlements, "keychain-access-groups"),
      `${id} must have no keychain-access-groups.`,
    );
  }
}

// Usage: bun scripts/ci/assert-signed-ios.ts <signed ipa> <signing dir>
function main() {
  const [ipa, signingDir] = process.argv.slice(2);
  const profiles = readSigningProfiles(signingDir);
  const buildNumber = process.env.REPACK_IOS_BUILD_NUMBER;
  assert(buildNumber, "Expected REPACK_IOS_BUILD_NUMBER.");

  const entries = execFileSync("unzip", ["-Z1", ipa], {
    encoding: "utf8",
  }).split("\n");
  const apps = entries.filter((name) =>
    /^Payload\/[^/]+\.app\/Info\.plist$/.test(name),
  );
  assert.equal(apps.length, 1, "Expected one app in the IPA.");
  const app = apps[0];
  const extensions = entries.filter((name) =>
    /^Payload\/[^/]+\.app\/.+\.(?:appex|app)\/Info\.plist$/.test(name),
  );
  const read = (name: string) =>
    execFileSync("unzip", ["-p", ipa, name], { maxBuffer: Infinity });

  for (const infoPath of [app, ...extensions]) {
    const {
      CFBundleIdentifier: id,
      CFBundleExecutable,
      CFBundleVersion,
    } = plist.parse<Record<string, string>>(read(infoPath));
    const bundle = infoPath.slice(0, -"Info.plist".length);
    const profile = profiles[id];
    assert(
      profile &&
        read(`${bundle}embedded.mobileprovision`).equals(readFileSync(profile)),
      `${id} must embed its fetched provisioning profile.`,
    );
    delete profiles[id];
    const {
      Entitlements: profileEntitlements,
      TeamIdentifier: [team],
    } = readProvisioningProfile(profile);
    const entitlements = readSignedEntitlements(
      read(`${bundle}${CFBundleExecutable}`),
    );
    assert(
      team && entitlements["application-identifier"] === `${team}.${id}`,
      `${id} has the wrong signed application-identifier.`,
    );
    assert.equal(
      CFBundleVersion,
      buildNumber,
      `${id} must use build number ${buildNumber}.`,
    );
    assertBundleGroups(id, infoPath === app, entitlements, profileEntitlements);
  }
  assert.deepEqual(
    Object.keys(profiles),
    [],
    "The IPA must contain every provisioned bundle.",
  );
  console.log(
    `Verified the app and ${extensions.length} extension(s) at iOS build ${buildNumber}.`,
  );
}

if (require.main === module) main();
