#!/usr/bin/env bash
# Publishes a tarball made by pack-release.sh to npm, under the dist-tag latest, unless npm has its
# version already (so a release run again, or one whose version went up by hand, passes).
# In the release workflow npm signs in by trusted publishing (OIDC) and adds provenance; by hand
# it uses the account `npm login` signed in to. Pre-releases are never published: release.yml
# attaches them to a GitHub pre-release alone.
#
# Usage: scripts/publish-npm.sh TARBALL
set -euo pipefail

tarball=${1:?usage: scripts/publish-npm.sh TARBALL}
# npm reads a/b.tgz as the GitHub repository a/b.tgz (npm 11.11.0): give it a path it reads as a file.
case $tarball in /* | ./* | ../*) ;; *) tarball=./$tarball ;; esac
manifest=$(tar -xOzf "$tarball" package/package.json)
name=$(node -e 'console.log(JSON.parse(process.argv[1]).name)' "$manifest")
version=$(node -e 'console.log(JSON.parse(process.argv[1]).version)' "$manifest")

if [ "$(npm view "$name@$version" version 2> /dev/null || true)" = "$version" ]; then
  echo "$name@$version is on npm already; nothing to publish."
  exit 0
fi
# A version with a "-" (2.1.3-mod.1.1) is a pre-release to npm, which then wants the tag named.
npm publish "$tarball" --access public --tag latest
