#!/usr/bin/env bash
# The projector images' entrypoint: flash-entrypoint <tool> [args...]
#
#   release [args...]  the image's Flash Player projector (flashplayer.exe)
#                      under Wine, on a display of its own; its arguments,
#                      a SWF's path or URL among them, as the projector takes
#                      them
#   debug [args...]    the debug projector (flashplayer_debug.exe): the same,
#                      and what it traces (flashlog.txt, through mm.cfg) on
#                      stdout as it writes it
#   wine [args...]     Wine itself, on a display of its own
#   shell [args...]    bash, on a display of its own
#
# A run ends when the projector does (its window closed, fscommand("quit"))
# or at SWF2ES_FLASH_TIMEOUT, with status 124. Besides common/
# entrypoint.sh's, it takes:
#
# SWF2ES_FLASH_CAPTURE="<seconds>:<file.png>[,...]": the projector's
# window as a PNG that many seconds after it appears, the file relative to
# the working directory (the launcher's current directory).
# SWF2ES_FLASH_VNC=<port>: a VNC server on the display, on that port of
# the host's loopback (the container has the host's network), to watch.
# SWF2ES_FLASH_DIALOGS=1: the debug projector's dialogs for uncaught
# errors, which are off (SuppressDebuggerExceptionDialogs) by default.
set -euo pipefail

# shellcheck source=entrypoint.sh
. /usr/local/lib/swf2es-flash/entrypoint.sh

tool="${1:-shell}"
if (($#)); then
  shift
fi

fc_setup "$tool" "$@"

player_dir=/opt/flashplayer

# The window the projector opens, by its title, or nothing after `wait`
# seconds.
find_window() {
  local wait="$1" i id
  for ((i = 0; i < wait * 10; i++)); do
    id=$(xdotool search --name "Flash Player" 2>/dev/null | head -n 1 || true)
    if [[ -n $id ]]; then
      echo "$id"
      return 0
    fi

    sleep 0.1
  done

  return 1
}

# Captures SWF2ES_FLASH_CAPTURE asks for, in the background.
schedule_captures() {
  [[ -n ${SWF2ES_FLASH_CAPTURE:-} ]] || return 0
  (
    local window
    if ! window=$(find_window 60); then
      echo "swf2es-flash: no projector window to capture" >&2
      exit 0
    fi

    local start=$SECONDS item at file
    IFS=, read -r -a items <<<"$SWF2ES_FLASH_CAPTURE"
    for item in "${items[@]}"; do
      at="${item%%:*}"
      file="${item#*:}"
      # Fractions of a second count: sleep takes them.
      local elapsed=$((SECONDS - start))
      sleep "$(awk -v a="$at" -v e="$elapsed" 'BEGIN { d = a - e; print (d > 0 ? d : 0) }')"
      # Never `import -window ""`: an empty id captures the whole screen.
      if [[ -n $window ]] && import -display "$DISPLAY" -window "$window" "$file" 2>/dev/null; then
        echo "swf2es-flash: captured $file" >&2
      else
        echo "swf2es-flash: could not capture $file" >&2
      fi
    done
  ) &
}

start_vnc() {
  [[ -n ${SWF2ES_FLASH_VNC:-} ]] || return 0
  x11vnc -display "$DISPLAY" -rfbport "$SWF2ES_FLASH_VNC" -localhost -forever -shared \
    -nopw -quiet >/tmp/x11vnc.log 2>&1 &
  echo "swf2es-flash: VNC on 127.0.0.1:$SWF2ES_FLASH_VNC" >&2
}

# The debug player reads mm.cfg from the user's profile and writes its
# traces under Application Data; the profile's name is Wine's for the user.
stream_flashlog() {
  local profile
  for profile in "$WINEPREFIX"/drive_c/users/*/; do
    [[ $profile == */Public/ ]] && continue
    {
      echo "ErrorReportingEnable=1"
      echo "TraceOutputFileEnable=1"
      if [[ ${SWF2ES_FLASH_DIALOGS:-} != 1 ]]; then
        echo "SuppressDebuggerExceptionDialogs=1"
      fi
    } >"$profile/mm.cfg"
  done

  (
    local log=""
    while [[ -z $log ]]; do
      log=$(find "$WINEPREFIX/drive_c/users" -name flashlog.txt 2>/dev/null | head -n 1 || true)
      [[ -n $log ]] || sleep 0.1
    done
    exec tail -n +1 -F "$log" 2>/dev/null
  ) &
  FLASHLOG_PID=$!
}

run_projector() {
  local exe="$1"
  shift

  local args=() arg
  for arg in "$@"; do
    args+=("$(windows_path "$arg")")
  done

  start_xvfb
  start_audio
  start_vnc
  if [[ $exe == flashplayer_debug.exe ]]; then
    stream_flashlog
  fi
  schedule_captures

  wine "$player_dir/$exe" "${args[@]}" &
  local child=$! status=0
  wait "$child" || status=$?

  if [[ -n ${FLASHLOG_PID:-} ]]; then
    # The log's last lines, written as the player quit.
    sleep 0.3
    kill "$FLASHLOG_PID" 2>/dev/null || true
  fi

  exit "$status"
}

case "$tool" in
  release)
    run_projector flashplayer.exe "$@"
    ;;

  debug)
    run_projector flashplayer_debug.exe "$@"
    ;;

  wine)
    start_xvfb
    start_audio
    start_vnc
    run wine "$@"
    ;;

  shell | bash)
    start_xvfb
    start_audio
    start_vnc
    exec bash "$@"
    ;;

  *)
    echo "flash-entrypoint: unknown tool: $tool" >&2
    exit 2
    ;;
esac
