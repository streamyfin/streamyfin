import {
  assertBundleGroups,
  readSignedEntitlements,
} from "./assert-signed-ios";
import { APP_GROUPS } from "./fetch-ios-credentials";

describe("signed bundle groups", () => {
  const extension = "com.example.app.downloadactivity";
  const downloads = "group.com.fredrikburmester.streamyfin.downloads";
  const signed = {
    [APP_GROUPS]: [downloads],
    "keychain-access-groups": ["ABCDE12345.*", "com.apple.token"],
  };

  it("rejects an extension whose renewed profile and signature both omit downloads", () => {
    expect(() => assertBundleGroups(extension, false, {}, {})).toThrow(
      "exactly the downloads app group",
    );
  });

  it("rejects extra groups even when the extension profile authorizes them", () => {
    const extra = { [APP_GROUPS]: [downloads, "group.com.example.other"] };
    expect(() => assertBundleGroups(extension, false, extra, extra)).toThrow(
      "exactly the downloads app group",
    );
  });

  it("rejects a signed downloads group missing from the extension profile", () => {
    expect(() => assertBundleGroups(extension, false, signed, {})).toThrow(
      downloads,
    );
  });

  it("allows the profile's wildcard keychain group only on the extension", () => {
    expect(() =>
      assertBundleGroups(extension, false, signed, signed),
    ).not.toThrow();
    expect(() =>
      assertBundleGroups("com.example.app", true, signed, signed),
    ).toThrow("must have no keychain-access-groups");
  });
});

function executableWithEntitlements(cmsPayload: Buffer) {
  const xml = Buffer.from(`<?xml version="1.0"?>
<plist version="1.0"><dict>
  <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
</dict></plist>`);
  const entitlementsBlob = Buffer.alloc(8);
  entitlementsBlob.writeUInt32BE(0xfade7171, 0);
  entitlementsBlob.writeUInt32BE(entitlementsBlob.length + xml.length, 4);

  const cmsBlob = Buffer.alloc(8);
  cmsBlob.writeUInt32BE(0xfade0b01, 0);
  cmsBlob.writeUInt32BE(cmsBlob.length + cmsPayload.length, 4);

  const superblob = Buffer.alloc(28);
  const cmsOffset = superblob.length + entitlementsBlob.length + xml.length;
  const signatureSize = cmsOffset + cmsBlob.length + cmsPayload.length;
  superblob.writeUInt32BE(0xfade0cc0, 0);
  superblob.writeUInt32BE(signatureSize, 4);
  superblob.writeUInt32BE(2, 8);
  superblob.writeUInt32BE(5, 12);
  superblob.writeUInt32BE(superblob.length, 16);
  superblob.writeUInt32BE(0x10000, 20);
  superblob.writeUInt32BE(cmsOffset, 24);

  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(0x0100000c, 4);
  header.writeUInt32LE(1, 16);
  header.writeUInt32LE(16, 20);

  const loadCommand = Buffer.alloc(16);
  loadCommand.writeUInt32LE(0x1d, 0);
  loadCommand.writeUInt32LE(loadCommand.length, 4);
  loadCommand.writeUInt32LE(header.length + loadCommand.length, 8);
  loadCommand.writeUInt32LE(signatureSize, 12);

  return Buffer.concat([
    header,
    loadCommand,
    superblob,
    entitlementsBlob,
    xml,
    cmsBlob,
    cmsPayload,
  ]);
}

it("reads the XML entitlements slot from an arm64 executable signature", () => {
  const binary = executableWithEntitlements(Buffer.from([0x30]));
  expect(readSignedEntitlements(binary)).toEqual({
    "application-identifier": "ABCDE12345.com.example.app",
  });
});

it("rejects entitlements emitted by zsign without a CMS signature payload", () => {
  const binary = executableWithEntitlements(Buffer.alloc(0));
  expect(() => readSignedEntitlements(binary)).toThrow("No CMS signature");
});

it("rejects an unsigned arm64 executable", () => {
  const binary = Buffer.alloc(32);
  binary.writeUInt32LE(0xfeedfacf, 0);
  binary.writeUInt32LE(0x0100000c, 4);
  expect(() => readSignedEntitlements(binary)).toThrow("No XML entitlements");
});
