#!/bin/sh
# Finder opens this file in Terminal. The review launcher owns setup and cleanup.
set -eu

CDPATH= cd -- "$(dirname -- "$0")"
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH

if [ "$#" -eq 0 ]; then
    if ! command -v docker >/dev/null 2>&1; then
        for docker_dir in "$HOME/.docker/bin" /Applications/Docker.app/Contents/Resources/bin; do
            if [ -x "$docker_dir/docker" ]; then
                PATH="$PATH:$docker_dir"
                export PATH
                break
            fi
        done
    fi
    exec /bin/sh scripts/compose_start.sh
fi

# Explicit arguments keep the advanced Python rehearsal interface available.
python=$(command -v python3 || true)
if [ "$python" = /usr/bin/python3 ] && [ "$(uname -s)" = Darwin ] &&
   ! xcode-select -p >/dev/null 2>&1; then
    # The system stub would prompt to install developer tools instead of running.
    python=
fi
for executable in "$python" /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if [ -x "$executable" ] &&
       "$executable" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
        if ! command -v docker >/dev/null 2>&1; then
            for docker_dir in "${HOME:+$HOME/.docker/bin}" /Applications/Docker.app/Contents/Resources/bin; do
                if [ -n "$docker_dir" ] && [ -f "$docker_dir/docker" ] && [ -x "$docker_dir/docker" ]; then
                    PATH="$PATH:$docker_dir"
                    export PATH
                    break
                fi
            done
        fi
        RUSHPROOF_REVIEW_SHORTCUT=1 exec "$executable" -m scripts.review_start "$@"
    fi
done

printf '%s\n' 'Holiday Rush needs Python 3.10 or newer. Install Python, then open this file again.' >&2
exit 1
