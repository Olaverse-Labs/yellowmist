#!/bin/sh
# The crate ships the same manifest as the Python and JS packages (python/yellowmist/manifest.json is the source).
cp "$(dirname "$0")/../../python/yellowmist/manifest.json" "$(dirname "$0")/../manifest.json"
