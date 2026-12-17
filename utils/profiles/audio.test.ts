import { generateAudioProfile } from "./audio";

describe("the audio engine's device profile", () => {
  // mpv reads every audio format the server serves, Ogg on the iPhone included.
  it("plays every audio container and codec directly", () => {
    const [direct] = generateAudioProfile().DirectPlayProfiles ?? [];
    expect(direct.Type).toBe("Audio");
    expect(direct.Container).toBeUndefined();
    expect(direct.AudioCodec).toBeUndefined();
    expect(generateAudioProfile().CodecProfiles ?? []).toEqual([]);
  });

  it("transcodes only for a bitrate limit", () => {
    const profile = generateAudioProfile({ maxBitrate: 192_000 });
    expect(profile.MaxStreamingBitrate).toBe(192_000);
    expect(profile.TranscodingProfiles).toEqual([
      expect.objectContaining({ Type: "Audio", Protocol: "http" }),
    ]);
    expect(generateAudioProfile().MaxStreamingBitrate).toBeGreaterThan(
      100_000_000,
    );
  });
});
