// Reexport the native module. On web, it will be resolved to MpvPlayerModule.web.ts
// and on native platforms to MpvPlayerModule.ts

// The audio player: the same chrome over the app's audio session
export * from "./src/AudioPlayerPresentation";
export * from "./src/AudioPlayerPresentation.types";
// The audio engine (phones and tablets; unavailable on a TV): music and books on mpv with no picture
export * from "./src/audio";
// Cast support (phones and tablets; a stub elsewhere): session, devices, channel, hooks
export * from "./src/cast";
export * from "./src/MpvPlayer.types";
export { default } from "./src/MpvPlayerModule";
export { default as MpvPlayerView } from "./src/MpvPlayerView";
// Presented native player (iOS and Android; module-level, no React view)
export * from "./src/NativePlayerPresentation";
export * from "./src/NativePlayerPresentation.types";
// The remote player: the same chrome over the TV a Cast session drives
export * from "./src/RemotePlayerPresentation";
export * from "./src/RemotePlayerPresentation.types";
