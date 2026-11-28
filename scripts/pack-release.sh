#!/usr/bin/env bash
# Builds the npm package of this checkout into OUT_DIR (default release/), as the release workflow
# does: a clean install from package-lock.json, the build, then npm pack. Run it in a clean
# checkout of the release's tag; the tarball is what publish-npm.sh and the GitHub release get.
# OUT_DIR is never the build's own output (dist/ for tsc): what is there goes into the package,
# an earlier tarball included.
#
# Usage: scripts/pack-release.sh [OUT_DIR]
set -euo pipefail

out=${1:-release}
npm ci --no-audit --no-fund
npm run build
mkdir -p "$out"
npm pack --pack-destination "$out"
