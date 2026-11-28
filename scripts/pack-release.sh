#!/usr/bin/env bash
# Builds the npm package of this checkout into OUT_DIR (default dist/), as the release workflow
# does: a clean install from package-lock.json, the build, then npm pack. Run it in a clean
# checkout of the release's tag; the tarball is what publish-npm.sh and the GitHub release get.
#
# Usage: scripts/pack-release.sh [OUT_DIR]
set -euo pipefail

out=${1:-dist}
npm ci --no-audit --no-fund
npm run build
mkdir -p "$out"
npm pack --pack-destination "$out"
