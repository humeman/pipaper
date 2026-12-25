#!/bin/bash
#
# Syncs the project to the Pi so it can be built there.
#
#   PI_HOST=pi@pipaper.local ./copy.sh
#
set -euo pipefail

: "${PI_HOST:?set PI_HOST to the ssh target of the Pi, e.g. PI_HOST=pi@pipaper.local}"

cd "$(dirname "$0")"

rsync -a --delete \
    --exclude build --exclude build-host \
    --exclude .venv --exclude __pycache__ --exclude .git \
    ./ "${PI_HOST}:~/pipaper/"
