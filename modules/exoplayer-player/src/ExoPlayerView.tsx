import { requireNativeView } from "expo";
import * as React from "react";
import { useImperativeHandle, useRef } from "react";

import type {
  MpvPlayerViewProps,
  MpvPlayerViewRef,
  SubtitleStyleConfig,
} from "@/modules/mpv-player";

const NativeView: React.ComponentType<MpvPlayerViewProps & { ref?: any }> =
  requireNativeView("ExoPlayer");

const mpvColorToRgba = (color: string) =>
  color.startsWith("#") && color.length === 9
    ? `#${color.slice(3)}${color.slice(1, 3)}`
    : color;

/**
 * ExoPlayer view wrapper. Exposes the same `MpvPlayerViewRef` interface as
 * `MpvPlayerView` so callers can swap between the two players without
 * changing code. PiP / ASS-override methods are forwarded to the native
 * module which implements them as no-ops.
 */
export default React.forwardRef<MpvPlayerViewRef, MpvPlayerViewProps>(
  function ExoPlayerView(props, ref) {
    const nativeRef = useRef<any>(null);

    useImperativeHandle(ref, () => ({
      play: async () => {
        await nativeRef.current?.play();
      },
      pause: async () => {
        await nativeRef.current?.pause();
      },
      destroy: async () => {
        await nativeRef.current?.destroy();
      },
      seekTo: async (position: number) => {
        await nativeRef.current?.seekTo(position);
      },
      seekBy: async (offset: number) => {
        await nativeRef.current?.seekBy(offset);
      },
      setSpeed: async (speed: number) => {
        await nativeRef.current?.setSpeed(speed);
      },
      getSpeed: async () => {
        return await nativeRef.current?.getSpeed();
      },
      setMute: async (muted: boolean) => {
        await nativeRef.current?.setMute(muted);
      },
      isPaused: async () => {
        return await nativeRef.current?.isPaused();
      },
      getCurrentPosition: async () => {
        return await nativeRef.current?.getCurrentPosition();
      },
      getDuration: async () => {
        return await nativeRef.current?.getDuration();
      },
      startPictureInPicture: async () => {
        await nativeRef.current?.startPictureInPicture();
      },
      stopPictureInPicture: async () => {
        await nativeRef.current?.stopPictureInPicture();
      },
      isPictureInPictureSupported: async () => {
        return await nativeRef.current?.isPictureInPictureSupported();
      },
      isPictureInPictureActive: async () => {
        return await nativeRef.current?.isPictureInPictureActive();
      },
      getSubtitleTracks: async () => {
        return (await nativeRef.current?.getSubtitleTracks()) ?? [];
      },
      setSubtitleTrack: async (trackId: number) => {
        await nativeRef.current?.setSubtitleTrack(trackId);
      },
      disableSubtitles: async () => {
        await nativeRef.current?.disableSubtitles();
      },
      getCurrentSubtitleTrack: async () => {
        return await nativeRef.current?.getCurrentSubtitleTrack();
      },
      addSubtitleFile: async (url: string, select = true) => {
        await nativeRef.current?.addSubtitleFile(url, select);
      },
      setSubtitlePosition: async (position: number) => {
        await nativeRef.current?.setSubtitlePosition(position);
      },
      setSubtitleScale: async (scale: number) => {
        await nativeRef.current?.setSubtitleScale(scale);
      },
      setSubtitleMarginY: async (margin: number) => {
        await nativeRef.current?.setSubtitleMarginY(margin);
      },
      setSubtitleAlignX: async (alignment: "left" | "center" | "right") => {
        await nativeRef.current?.setSubtitleAlignX(alignment);
      },
      setSubtitleAlignY: async (alignment: "top" | "center" | "bottom") => {
        await nativeRef.current?.setSubtitleAlignY(alignment);
      },
      setSubtitleStyle: async (style: SubtitleStyleConfig) => {
        if (style.fontSize !== undefined) {
          await nativeRef.current?.setSubtitleFontSize(style.fontSize);
        }
        if (style.color !== undefined) {
          await nativeRef.current?.setSubtitleColor(style.color);
        }
        if (style.font !== undefined) {
          await nativeRef.current?.setSubtitleFont(style.font);
        }
        if (style.background) {
          await nativeRef.current?.setSubtitleBackgroundColor(
            mpvColorToRgba(style.background),
          );
          await nativeRef.current?.setSubtitleBorderStyle("background-box");
        } else if (style.background !== undefined) {
          await nativeRef.current?.setSubtitleBorderStyle("outline-and-shadow");
          await nativeRef.current?.setSubtitleBackgroundColor("#00000000");
        }
      },
      setSubtitleFontSize: async (size: number) => {
        await nativeRef.current?.setSubtitleFontSize(size);
      },
      setSubtitleBackgroundColor: async (color: string) => {
        await nativeRef.current?.setSubtitleBackgroundColor(color);
      },
      setSubtitleBorderStyle: async (
        style: "outline-and-shadow" | "background-box",
      ) => {
        await nativeRef.current?.setSubtitleBorderStyle(style);
      },
      setSubtitleAssOverride: async (mode: "no" | "force" | "strip") => {
        await nativeRef.current?.setSubtitleAssOverride(mode);
      },
      getAudioTracks: async () => {
        return await nativeRef.current?.getAudioTracks();
      },
      setAudioTrack: async (trackId: number) => {
        await nativeRef.current?.setAudioTrack(trackId);
      },
      getCurrentAudioTrack: async () => {
        return await nativeRef.current?.getCurrentAudioTrack();
      },
      setZoomedToFill: async (zoomed: boolean) => {
        await nativeRef.current?.setZoomedToFill(zoomed);
      },
      isZoomedToFill: async () => {
        return await nativeRef.current?.isZoomedToFill();
      },
      getTechnicalInfo: async () => {
        return await nativeRef.current?.getTechnicalInfo();
      },
    }));

    return <NativeView ref={nativeRef} {...props} />;
  },
);
