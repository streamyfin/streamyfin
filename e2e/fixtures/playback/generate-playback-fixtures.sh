#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: generate-playback-fixtures.sh [--clip hevc|av1|hdr10|all] <output-dir>

Generates deterministic 16-second, 23.976 fps motion-bar + frame-counter MKV
playback fixtures for testing cadence, HDR detection, and frame ordering.

Options:
  --clip <name>   Which fixture to generate: hevc, av1, hdr10, or all (default: all)
  -h, --help      Show this help message

Examples:
  ./e2e/fixtures/playback/generate-playback-fixtures.sh ./out
  ./e2e/fixtures/playback/generate-playback-fixtures.sh --clip hevc e2e/suites/syncplay/.state/media
EOF
}

CLIP="all"
OUT_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --clip)
      if [[ $# -lt 2 ]]; then
        echo "Error: --clip requires an argument (hevc|av1|hdr10|all)." >&2
        usage >&2
        exit 1
      fi
      CLIP="$2"
      shift 2
      ;;
    --clip=*)
      CLIP="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "$OUT_DIR" ]]; then
        echo "Error: Unexpected extra argument: $1" >&2
        usage >&2
        exit 1
      fi
      OUT_DIR="$1"
      shift
      ;;
  esac
done

if [[ -z "$OUT_DIR" ]]; then
  echo "Error: <output-dir> is required." >&2
  usage >&2
  exit 1
fi

case "$CLIP" in
  hevc|av1|hdr10|all) ;;
  *)
    echo "Error: Invalid --clip value '$CLIP'. Expected one of: hevc, av1, hdr10, all." >&2
    exit 1
    ;;
esac

for tool in ffmpeg ffprobe; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Error: '$tool' is required but was not found on PATH." >&2
    exit 1
  fi
done

mkdir -p "$OUT_DIR"

file_size_bytes() {
  wc -c < "$1" | tr -d '[:space:]'
}

make_clip() {
  local size="$1" texture="$2" out="$3"
  shift 3
  local rate="24000/1001"
  local height="${size#*x}"
  local graph="testsrc2=s=${size}:r=${rate}${texture}[bg];
    color=s=24x${height}:c=silver:r=${rate}[bar];
    [bg][bar]overlay=x='mod((n-1)*12,W)':y=0[m];
    testsrc=s=320x180:r=1,settb=1001/24000,setpts=N[counter];
    [m][counter]overlay=x=16:y=16,format=yuv420p10le"

  printf '1\n00:00:02,000 --> 00:00:06,000\nMotion test subtitle\n\n' |
    ffmpeg -nostdin -y -hide_banner -loglevel error \
      -f lavfi -i "$graph" \
      -f lavfi -i 'aevalsrc=0.02*sin(2*PI*330*t):s=48000:c=5.1' \
      -f srt -i pipe:0 -map 0:v -map 1:a -map 2:s -c:s srt -t 16 "$@" "$out"
}

GENERATED_FILES=()

if [[ "$CLIP" == "all" || "$CLIP" == "hevc" ]]; then
  out="$OUT_DIR/hevc-10bit-aac-srt.mkv"
  echo "Generating HEVC fixture: 1920x960 10-bit HEVC @ 23.976fps + AAC 5.1 + SRT..."
  make_clip 1920x960 '' "$out" \
    -c:v libx265 -preset fast -b:v 886k -x265-params 'bframes=4:b-adapt=0' \
    -c:a aac -b:a 384k
  GENERATED_FILES+=("$out")
fi

if [[ "$CLIP" == "all" || "$CLIP" == "av1" ]]; then
  out="$OUT_DIR/av1-4k-10bit-eac3.mkv"
  echo "Generating AV1 fixture: 3840x2160 10-bit AV1 @ 23.976fps + E-AC3 5.1..."
  make_clip 3840x2160 '' "$out" \
    -c:v libsvtav1 -preset 9 -b:v 1650k \
    -c:a eac3 -b:a 448k -sn
  GENERATED_FILES+=("$out")
fi

if [[ "$CLIP" == "all" || "$CLIP" == "hdr10" ]]; then
  out="$OUT_DIR/hdr10-4k-75mbps-ac3-srt.mkv"
  echo "Generating HDR10 fixture: 3840x2160 10-bit HEVC HDR10 ~75Mbps @ 23.976fps + AC3 5.1 + SRT..."
  hdr='level-idc=5.1:high-tier=1:vbv-maxrate=75000:vbv-bufsize=75000:strict-cbr=1'
  hdr+=':colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:hdr10=1'
  hdr+=':master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50):max-cll=1000,400'

  make_clip 3840x2160 ',noise=alls=16:allf=t+u' "$out" \
    -vf setparams=range=limited:color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc \
    -c:v libx265 -preset ultrafast -b:v 75000k -x265-params "$hdr" \
    -c:a ac3 -b:a 448k
  GENERATED_FILES+=("$out")
fi

echo "Verifying generated fixtures with ffprobe..."
for f in "${GENERATED_FILES[@]}"; do
  echo "=== $(basename "$f") ($(file_size_bytes "$f") bytes) ==="
  ffprobe -v error \
    -show_entries format=format_name,duration,bit_rate:stream=index,codec_type,codec_name,profile,level,pix_fmt,width,height,r_frame_rate,avg_frame_rate,channels,channel_layout,color_primaries,color_transfer,color_space \
    -of default=noprint_wrappers=1 "$f"
done
