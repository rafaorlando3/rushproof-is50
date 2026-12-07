#!/bin/sh
set -eu
cd /opt/rushproof
python3 -u -m scripts.compose_run </dev/null &
