#!/bin/sh
# The interactive launcher requires only the Docker CLI and Compose plugin.
# Progress goes to this terminal and, on a desktop, to installer/index.html: a local page that reads
# installer/state/status.js, written here. No server, runtime or download is added to the computer.
set -eu
case "$0" in */*) CDPATH= cd -- "${0%/*}/.." ;; esac

ROOT=$(pwd)
STATE=$ROOT/installer/state
LOG=$STATE/launcher.log
OUT=$STATE/command.out
URL=http://127.0.0.1:8762/monday.html
PAGE=$ROOT/installer/index.html
STEP_COUNT=5
WRITER=
STATE_OK=0

# ---------------------------------------------------------------------------------------------------
# Status for the setup page. Only enums, integers and base64 reach status.js, so it never carries
# markup or code from Docker output. A single background writer renders it; this shell writes the
# small state file below with a rename, so the page never reads a half-written file.
# ---------------------------------------------------------------------------------------------------
write_state() { # result step phase error
    [ "$STATE_OK" = 1 ] || return 0
    {
        printf 'run=%s\nstarted=%s\nresult=%s\nstep=%s\nphase=%s\nerror=%s\n' \
            "$RUN" "$STARTED" "$1" "$2" "$3" "$4"
        printf 'interactive=%s\nopened=%s\nauto_advance=%s\n' "$INTERACTIVE" "${PANEL_OPENED:-0}" "$AUTO_ADVANCE"
    } > "$STATE/state.tmp" 2>/dev/null && mv -f "$STATE/state.tmp" "$STATE/state" 2>/dev/null || :
}

write_reason() {
    [ "$STATE_OK" = 1 ] || return 0
    printf '%s\n' "$1" > "$STATE/reason.tmp" 2>/dev/null && mv -f "$STATE/reason.tmp" "$STATE/reason" 2>/dev/null || :
}

b64() { base64 2>/dev/null | tr -d '\n\r' || :; }

# The home folder is shortened to ~ in everything the page shows. The log stays on this computer.
shorten_home() {
    awk -v home="${HOME:-}" '{
            if (length(home) > 1) {
                out = ""; line = $0
                while ((i = index(line, home)) > 0) { out = out substr(line, 1, i - 1) "~"; line = substr(line, i + length(home)) }
                $0 = out line
            }
            print
        }' 2>/dev/null || :
}

# Last 200 lines, 16 KB at most.
log_tail() {
    [ -f "$LOG" ] || return 0
    tail -n 200 "$LOG" 2>/dev/null | tail -c 16000 2>/dev/null | shorten_home
}

render_status() {
    run=0 started=0 result=running step=check phase='' error='' interactive=0 opened=0 auto_advance=0
    if [ -f "$STATE/state" ]; then
        while IFS='=' read -r key value; do
            case "$value" in *[!a-z0-9_]*) continue ;; esac
            case "$key" in
                run) run=$value ;; started) started=$value ;; result) result=$value ;; step) step=$value ;;
                phase) phase=$value ;; error) error=$value ;; interactive) interactive=$value ;; opened) opened=$value ;; auto_advance) auto_advance=$value ;;
            esac
        done < "$STATE/state"
    fi
    case "$run$started" in ''|*[!0-9]*) run=0 started=0 ;; esac
    now=$(date +%s 2>/dev/null) || now=0
    last=0
    if [ -f "$LOG" ]; then
        last=$(stat -c %Y "$LOG" 2>/dev/null || stat -f %m "$LOG" 2>/dev/null) || last=0
    fi
    case "$now$last" in *[!0-9]*) now=0 last=0 ;; esac
    lines=$(log_tail | wc -l | tr -d ' ') || lines=0
    case "$lines" in ''|*[!0-9]*) lines=0 ;; esac
    log=$(log_tail | b64)
    reason=
    if [ -f "$STATE/reason" ]; then reason=$(shorten_home < "$STATE/reason" | b64); fi
    case "$log$reason" in *[!A-Za-z0-9+/=]*) log='' reason='' ;; esac
    SEQ=$((SEQ + 1))
    printf 'window.rushproofInstall&&window.rushproofInstall({"v":1,"run":"%s","seq":%s,"now":%s,"started":%s,"result":"%s","step":"%s","phase":"%s","error":"%s","interactive":%s,"opened":%s,"auto_advance":%s,"last_output":%s,"log_lines":%s,"log":"%s","reason":"%s"});\n' \
        "$run" "$SEQ" "$now" "$started" "$result" "$step" "$phase" "$error" "$interactive" "$opened" "$auto_advance" "$last" "$lines" "$log" "$reason" \
        > "$STATE/status.tmp" 2>/dev/null && mv -f "$STATE/status.tmp" "$STATE/status.js" 2>/dev/null || :
}

status_writer() {
    SEQ=0
    while [ ! -f "$STATE/writer.stop" ] && kill -0 "$$" 2>/dev/null; do
        render_status
        sleep 1
    done
    render_status
}

start_writer() {
    [ "$STATE_OK" = 1 ] || return 0
    rm -f "$STATE/writer.stop"
    ( trap '' INT HUP; status_writer ) >/dev/null 2>&1 &
    WRITER=$!
}

stop_writer() {
    [ -n "$WRITER" ] || return 0
    : > "$STATE/writer.stop" 2>/dev/null || :
    wait "$WRITER" 2>/dev/null || :
    WRITER=
}

# Without a writable installer/state the launcher still works, with the terminal only.
without_state() {
    printf '%s\n' "$1"
    LOG=/dev/null
    OUT=$(mktemp 2>/dev/null) || OUT=/dev/null
}

prepare_state() {
    mkdir -p "$STATE" 2>/dev/null && [ -w "$STATE" ] || {
        without_state "The setup page is unavailable because installer/state is not writable. Progress continues here."
        return 0
    }
    if ! mkdir "$STATE/lock" 2>/dev/null; then
        other=$(cat "$STATE/lock/pid" 2>/dev/null || :)
        case "$other" in
            ''|*[!0-9]*) ;;
            *) if kill -0 "$other" 2>/dev/null; then
                   printf '%s\n' "Another Holiday Rush launcher is already running from this folder. Use that window, or close it and try again." >&2
                   exit 1
               fi ;;
        esac
        rm -rf "$STATE/lock" && mkdir "$STATE/lock" || {
            without_state "Could not take over the setup page from a previous launcher. Progress continues here."
            return 0
        }
    fi
    printf '%s\n' "$$" > "$STATE/lock/pid"
    [ -f "$LOG" ] && mv -f "$LOG" "$STATE/launcher.previous.log" 2>/dev/null || :
    : > "$LOG"
    rm -f "$STATE/reason" "$STATE/state" "$STATE/status.js"
    STATE_OK=1
}

release_state() {
    stop_writer
    [ "$STATE_OK" = 1 ] && rm -rf "$STATE/lock" "$STATE/writer.stop" "$STATE/state.tmp" "$STATE/status.tmp" 2>/dev/null || :
}

# A desktop session gets the page; SSH, root, CI and RUSHPROOF_INSTALLER_BROWSER=0 stay in the terminal.
can_open_browser() {
    [ "${RUSHPROOF_INSTALLER_BROWSER:-1}" != 0 ] || return 1
    [ "$(id -u 2>/dev/null || echo 0)" != 0 ] || return 1
    case "$(uname -s 2>/dev/null || :)" in
        Darwin) [ -z "${SSH_CONNECTION:-}" ] && command -v open >/dev/null 2>&1 ;;
        Linux) [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1 ;;
        *) return 1 ;;
    esac
}

open_in_browser() {
    case "$(uname -s)" in
        Darwin) open "$1" >/dev/null 2>&1 ;;
        *) xdg-open "$1" >/dev/null 2>&1 & ;;
    esac
}

# ---------------------------------------------------------------------------------------------------
# Terminal output
# ---------------------------------------------------------------------------------------------------
step_title() {
    case "$1" in
        check) echo "Check Docker, local port 8762 and free space" ;;
        image) echo "Download and prepare the SCO image" ;;
        sco) echo "Start SCO" ;;
        data) echo "Load the official data and run the checks" ;;
        panel) echo "Verify the Monday panel" ;;
    esac
}

step_number() {
    case "$1" in check) echo 1 ;; image) echo 2 ;; sco) echo 3 ;; data) echo 4 ;; panel) echo 5 ;; esac
}

CURRENT_STEP=
enter_step() { # step [phase]
    if [ "$1" != "$CURRENT_STEP" ]; then
        printf '[%s/%s] %s\n' "$(step_number "$1")" "$STEP_COUNT" "$(step_title "$1")"
        CURRENT_STEP=$1
    fi
    write_state running "$1" "${2:-}" ""
}

elapsed_text() {
    seconds=$(( $(date +%s) - STARTED ))
    if [ "$seconds" -ge 60 ]; then
        printf '%s min %s s' $((seconds / 60)) $((seconds % 60))
    else
        printf '%s s' "$seconds"
    fi
}

# Stop this attempt with a reason for the terminal (stderr) and a code for the setup page.
fail() { # code message
    printf '%s\n' "$2" >&2
    write_reason "$2"
    write_state failed "${CURRENT_STEP:-check}" "" "$1"
    exit 1
}

# Run a Docker command with its output in the terminal, the log and command.out (for the reason).
run_logged() {
    : > "$OUT"
    { "$@" 2>&1; echo $? > "$OUT.rc"; } | tee -a "$LOG" "$OUT" || :
    rc=$(cat "$OUT.rc" 2>/dev/null || echo 1)
    rm -f "$OUT.rc"
    return "$rc"
}

# The Docker lines that explain a failure: error lines when there are any, else the last two lines.
docker_said() {
    [ -s "$OUT" ] || return 0
    said=$(grep -E -i 'error|failed|denied|cannot|unable|no space|not found|refused|timeout|EOF|allocated|11 GiB' "$OUT" | tail -n 2)
    [ -n "$said" ] || said=$(grep -v '^[[:space:]]*$' "$OUT" | tail -n 2)
    printf 'Docker said: %s' "$(printf '%s\n' "$said" | tr '\n' ' ')"
}

# The step that was on screen, for an interruption caught outside the attempt's subshell.
step_on_record() {
    recorded=$(sed -n 's/^step=//p' "$STATE/state" 2>/dev/null || :)
    case "$recorded" in check|image|sco|data|panel) echo "$recorded" ;; *) echo check ;; esac
}

out_has() { grep -E -i -q "$1" "$OUT" 2>/dev/null; }

NETWORK_PATTERN='failed to resolve|no such host|i/o timeout|TLS handshake|connection refused|connection reset|network is unreachable|temporary failure in name resolution|unexpected EOF|failed to fetch|toomanyrequests|context deadline exceeded'

# ---------------------------------------------------------------------------------------------------
# One setup attempt. Every failure leaves through fail() with a specific code.
# ---------------------------------------------------------------------------------------------------
install_once() {
    CURRENT_STEP=
    enter_step check

    command -v docker >/dev/null 2>&1 ||
        fail docker_missing "Docker was not found. Install Docker, start it, then open this launcher again."
    docker compose version >/dev/null 2>&1 ||
        fail compose_missing "Docker Compose is unavailable. Install or enable the Docker Compose plugin and retry."

    endpoint=${DOCKER_HOST:-}
    case "$endpoint" in
        ''|unix:///*|npipe:////./pipe/*) ;;
        *) fail remote_engine "DOCKER_HOST points to a remote engine. Select the local Docker engine and retry." ;;
    esac
    if [ -n "${DOCKER_CONTEXT:-}" ] || [ -z "$endpoint" ]; then
        endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) ||
            fail context_unavailable "The selected Docker context is unavailable. Select the local Docker engine and retry."
    fi
    case "$endpoint" in
        unix:///*|npipe:////./pipe/*) ;;
        *) fail remote_engine "The selected Docker engine is remote. Select the local Docker engine and retry." ;;
    esac
    docker_type=$(docker info --format '{{.OSType}}' 2>/dev/null) ||
        fail engine_stopped "Docker is stopped or inaccessible. Start the local Docker engine and check your Docker permissions."
    [ "$docker_type" = linux ] ||
        fail not_linux "The Docker engine must run Linux containers. Switch engine mode and retry."

    running=$(docker compose ps --status running --quiet rushproof 2>>"$LOG") ||
        fail check_failed "Could not check the local RushProof container. Read the Docker message above."
    if [ -z "$running" ]; then
        echo "Checking Docker storage and availability of local port 8762..."
        if ! run_logged docker compose run --rm --no-deps --service-ports preflight; then
            said=$(docker_said)
            if out_has 'port is already allocated|address already in use|ports are not available|bind for'; then
                fail port_busy "Local port 8762 is already in use by another program or container. Stop it, then retry. $said"
            elif out_has '11 GiB|no space left'; then
                fail disk_low "Docker storage needs at least 11 GiB free before downloading SCO. Free space in Docker, then retry. $said"
            elif out_has "$NETWORK_PATTERN"; then
                fail network "Docker could not download the small preflight image. Check the internet connection, then retry. $said"
            fi
            fail preflight_failed "Preflight failed. Read the Docker message above for port, free storage, or download details. $said"
        fi
    fi

    enter_step image
    if ! run_logged docker compose build rushproof; then
        said=$(docker_said)
        if out_has 'no space left'; then
            fail disk_low "Docker ran out of storage while preparing SCO. Free at least 11 GiB in Docker, then retry. $said"
        elif out_has "$NETWORK_PATTERN"; then
            fail network "The SCO download stopped because of a network error. Check the internet connection, then retry. $said"
        fi
        fail download_failed "RushProof did not start. Read the Docker or RushProof message above for the failed download or setup step. $said"
    fi
    enter_step sco
    if ! run_logged docker compose up --detach rushproof; then
        docker compose logs --no-color --tail=40 rushproof >>"$LOG" 2>&1 || :
        said=$(docker_said)
        if out_has 'port is already allocated|address already in use|ports are not available|bind for'; then
            fail port_busy "Local port 8762 was taken before RushProof started. Stop the other program, then retry. $said"
        fi
        fail start_failed "RushProof did not start. Read the Docker or RushProof message above for the failed download or setup step. $said"
    fi

    attempt=0
    beat=0
    while [ "$attempt" -lt 180 ]; do
        if status=$(docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.compose_status --phase 2>/dev/null); then
            case "$status" in
                READY) break ;;
                FAILED*)
                    reason=${status#FAILED }
                    reason=${reason%.}
                    fail setup_failed "RushProof setup failed: $reason. Run docker compose down, then open the launcher again." ;;
                "STARTING data") enter_step data ;;
                "STARTING panel") enter_step panel ;;
                *) : ;;
            esac
        elif ! running=$(docker compose ps --status running --quiet rushproof 2>/dev/null) || [ -z "$running" ]; then
            docker compose logs --no-color --tail=40 rushproof 2>&1 | tee -a "$LOG" >&2 || :
            fail container_stopped "The local SCO container stopped during setup. Read the Docker message above."
        fi
        attempt=$((attempt + 1))
        beat=$((beat + 1))
        if [ "$beat" -ge 6 ]; then
            printf '      Still working (%s): %s\n' "$(elapsed_text)" "$(step_title "$CURRENT_STEP")" | tee -a "$LOG"
            beat=0
        fi
        sleep "${RUSHPROOF_POLL_SECONDS:-5}"
    done
    [ "$attempt" -lt 180 ] || fail timeout "The Monday panel was not ready within the setup window. Run docker compose logs rushproof."

    # Ready means this project's container answers and owns the loopback port the page links to.
    enter_step panel
    published=$(docker compose port rushproof 8762 2>/dev/null || :)
    [ "$published" = "127.0.0.1:8762" ] ||
        fail port_mismatch "The panel answered inside the container, but port 8762 is not published on 127.0.0.1 by this project. Run docker compose down, then retry."
    exit 0
}

# ---------------------------------------------------------------------------------------------------
# Main: page, attempts, retry on Enter when a person is at the terminal.
# ---------------------------------------------------------------------------------------------------
INTERACTIVE=0
AUTO_ADVANCE=0
if [ -t 0 ] && [ -t 1 ] && [ "${RUSHPROOF_NO_RETRY:-0}" != 1 ]; then INTERACTIVE=1; fi
RUN=0 STARTED=$(date +%s)

prepare_state
trap 'release_state' EXIT
trap 'write_state stopped "$(step_on_record)" "" interrupted; exit 130' INT HUP TERM
if [ "$STATE_OK" = 1 ]; then
    write_state running check "" ""
    start_writer
fi

if [ "$STATE_OK" = 1 ] && can_open_browser && open_in_browser "$PAGE"; then
    if [ "$(uname -s)" = Linux ]; then AUTO_ADVANCE=1; fi
    echo "Opening the setup page in your browser. This window shows the same steps and the Docker output."
else
    printf 'Follow the steps here. On a computer with a browser, you can also open %s\n' "installer/index.html"
fi

while :; do
    RUN=$(date +%s)$$ STARTED=$(date +%s)
    set +e
    ( set -e; install_once )
    rc=$?
    set -e
    if [ "$rc" -eq 0 ]; then
        break
    fi
    [ "$rc" -ne 130 ] || exit 130
    if [ "$INTERACTIVE" = 1 ]; then
        printf '\n%s' "Fix the problem above, then press Enter to try again. Close this window to stop. "
        read -r _ || exit 1
        echo
        continue
    fi
    exit 1
done

printf 'Monday panel: %s\nStop the demo with docker compose down.\n' "$URL"
PANEL_OPENED=0
case "$(uname -s)" in
    Darwin) open "$URL" && PANEL_OPENED=1 || : ;;
    Linux) if [ "$AUTO_ADVANCE" = 0 ] && can_open_browser; then
               xdg-open "$URL" >/dev/null 2>&1 && PANEL_OPENED=1 || :
           fi ;;
esac
write_state ready panel "" ""
