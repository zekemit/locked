#!/usr/bin/env bash
# Subset Geist and Geist Mono (variable, SIL OFL 1.1) to Latin and write identical copies to the
# extension and the web hub. Requires: pip install fonttools brotli. Run from the repo root.
set -euo pipefail
SRC="${GEIST_DIR:-e2e/node_modules/geist}"
UNICODES="U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+25B2,U+25BC,U+FEFF,U+FFFD"
FEATURES="kern,liga,calt,ccmp,locl,mark,mkmk,case,tnum,zero"
OUT_EXT="apps/extension/public/fonts"
OUT_WEB="apps/web/public/fonts"
mkdir -p "$OUT_EXT" "$OUT_WEB"
subset() { # input.ttf output.woff2
  pyftsubset "$1" --unicodes="$UNICODES" --layout-features="$FEATURES" --flavor=woff2 --no-hinting \
    --desubroutinize --output-file="$2"
}
subset "$SRC/dist/fonts/geist-sans/Geist-Variable.ttf"      "$OUT_EXT/Geist-Variable.latin.woff2"
subset "$SRC/dist/fonts/geist-mono/GeistMono-Variable.ttf"  "$OUT_EXT/GeistMono-Variable.latin.woff2"
cp "$SRC/LICENSE.txt" "$OUT_EXT/OFL.txt"
cp "$OUT_EXT/Geist-Variable.latin.woff2" "$OUT_EXT/GeistMono-Variable.latin.woff2" "$OUT_EXT/OFL.txt" "$OUT_WEB/"
ls -l "$OUT_EXT"
