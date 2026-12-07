#!/bin/sh
# Ubuntu Files opens this shortcut in a terminal via Run as a Program.
set -eu

CDPATH= cd -- "$(dirname -- "$0")"
exec /bin/sh scripts/compose_start.sh
