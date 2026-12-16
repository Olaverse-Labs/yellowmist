#!/bin/bash
# Prints the npm dist-tag option for publishing PACKAGE@VERSION: nothing (so "latest") unless a higher version is
# already out, then "--tag release-X.Y". This happens at every minor bump: the push to main publishes X.Y.N (N = the
# commit count) before the vX.Y.0 tag run publishes X.Y.0. npm refuses to publish a lower version as "latest", and
# must not move "latest" back.   bash .github/scripts/npm_tag.sh yellowmist 0.2.0
set -u
PKG=$1; V=$2
vs=$(npm view "$PKG" versions --json 2>/dev/null || echo "[]")
node -e '
const v = process.argv[1].split(".").map(Number);
let vs = []; try { vs = [].concat(JSON.parse(process.argv[2])); } catch {}
const gt = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
if (vs.some(x => gt(x.split(".").map(Number), v))) console.log(`--tag release-${v[0]}.${v[1]}`);
' "$V" "$vs"
