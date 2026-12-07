#!/bin/sh
# Starts the server with the version and revision that the image build wrote.
set -eu

SWARMLOOP_BUILD_VERSION="$(cat /app/build/version)"
SWARMLOOP_BUILD_REVISION="$(cat /app/build/revision)"
export SWARMLOOP_BUILD_VERSION SWARMLOOP_BUILD_REVISION
exec node dist/api-main.js
