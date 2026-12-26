import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import plist from "simple-plist";
import { signingOptions, unsignedAppEntitlements } from "./repack-signed-ios";

describe("signingOptions", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "signing-"));
  writeFileSync(path.join(dir, "password"), "secret");
  writeFileSync(
    path.join(dir, "profiles.json"),
    JSON.stringify({ "com.app": path.join(dir, "com.app.mobileprovision") }),
  );

  // The profile's entitlements list every group it allows, a wildcard
  // keychain group among them; the app was built with a narrower set.
  it("keeps the entitlements the app was built with", () => {
    expect(signingOptions(dir)).toHaveProperty("useAppEntitlements", true);
  });

  it("signs in process with the files fetch-ios-credentials.ts wrote", () => {
    expect(signingOptions(dir)).toEqual({
      backend: "zsign",
      certificatePath: path.join(dir, "identity.p12"),
      keyPassword: "secret",
      provisioningProfile: {
        "com.app": path.join(dir, "com.app.mobileprovision"),
      },
      useAppEntitlements: true,
    });
  });

  it("uses the generated entitlements file for an unsigned source", () => {
    const entitlementsPath = path.join(dir, "entitlements.plist");
    expect(signingOptions(dir, entitlementsPath)).toEqual({
      backend: "zsign",
      certificatePath: path.join(dir, "identity.p12"),
      keyPassword: "secret",
      provisioningProfile: {
        "com.app": path.join(dir, "com.app.mobileprovision"),
      },
      entitlementsPath,
    });
  });
});

const EAS_APP_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>application-identifier</key><string>ABCDE12345.com.fredrikburmester.streamyfin</string>
  <key>aps-environment</key><string>production</string>
  <key>beta-reports-active</key><true/>
  <key>com.apple.developer.networking.wifi-info</key><true/>
  <key>com.apple.developer.team-identifier</key><string>ABCDE12345</string>
  <key>com.apple.security.application-groups</key>
  <array><string>group.com.fredrikburmester.streamyfin.downloads</string></array>
  <key>get-task-allow</key><false/>
</dict></plist>`;

describe("unsigned app entitlements", () => {
  const expected = plist.parse<Record<string, unknown>>(EAS_APP_ENTITLEMENTS);
  const groups = "com.apple.security.application-groups";
  const profile = {
    ...expected,
    [groups]: [
      "group.com.fredrikburmester.streamyfin.downloads",
      "group.com.fredrikburmester.streamyfin.tvtopshelf",
    ],
    "keychain-access-groups": ["ABCDE12345.*", "com.apple.token"],
  };
  const config = {
    "aps-environment": "development",
    "com.apple.developer.networking.wifi-info": true,
    [groups]: expected[groups],
  };

  it("matches the entitlements of the EAS-built app", () => {
    expect(unsignedAppEntitlements(profile, config)).toEqual(expected);
  });

  it("rejects a renewed profile missing the configured downloads group before signing", () => {
    const renewed = {
      ...profile,
      [groups]: ["group.com.fredrikburmester.streamyfin.tvtopshelf"],
    };
    expect(() => unsignedAppEntitlements(renewed, config)).toThrow(
      "group.com.fredrikburmester.streamyfin.downloads",
    );
  });

  it("fails when Expo config adds a capability that signing does not handle", () => {
    expect(() =>
      unsignedAppEntitlements(profile, {
        ...config,
        "com.apple.developer.associated-domains": ["applinks:example.com"],
      }),
    ).toThrow("com.apple.developer.associated-domains");
  });
});
