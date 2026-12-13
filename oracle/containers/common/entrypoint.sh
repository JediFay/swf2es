# Sourced by the images' entrypoints, after they take their tool name from
# their arguments: fc_setup "$tool" "$@" first, then the helpers below.
#
# SWF2ES_FLASH_STDIN_WATCH=1: end every process when standard input
# closes, which oracle/containers.ts holds open for as long as it lives, so
# that killing it, even with SIGKILL, ends its container.
# SWF2ES_FLASH_TIMEOUT=<seconds>: end the tool after that long, with
# status 124.
# HOST_UID and HOST_GID: run as that user (rootful Docker, where the
# container's root is the host's).

# shellcheck source=xvfb.sh
. /usr/local/lib/swf2es-flash/xvfb.sh

fc_setup() {
  if [[ $(id -u) == 0 && -n ${HOST_UID:-} && ${HOST_UID} != 0 ]]; then
    # Wine refuses a prefix its user does not own; it checks the directory
    # alone, and what it writes in it is writable by all (the Containerfiles).
    local group="${HOST_GID:-$HOST_UID}"
    chown "$HOST_UID:$group" "$WINEPREFIX" "$WINEPREFIX"/*.reg
    export HOME=/tmp/home USER=flash LOGNAME=flash
    mkdir -p "$HOME"
    chown "$HOST_UID:$group" "$HOME"
    exec setpriv --reuid="$HOST_UID" --regid="$group" --clear-groups -- "$0" "$@"
  fi

  if [[ ${SWF2ES_FLASH_STDIN_WATCH:-} == 1 ]]; then
    # A background job's standard input is /dev/null unless redirected.
    exec 3<&0
    (
      cat <&3 >/dev/null
      kill -KILL -1
    ) &
    exec 3<&- </dev/null
  fi

  if [[ -n ${SWF2ES_FLASH_TIMEOUT:-} ]]; then
    (
      sleep "$SWF2ES_FLASH_TIMEOUT"
      echo "swf2es-flash: timed out after ${SWF2ES_FLASH_TIMEOUT}s" >&2
      kill -USR1 $$
    ) &
    # kill -1 spares the caller: everything else goes, Wine's processes too.
    trap 'fc_on_timeout; kill -KILL -1; exit 124' USR1
  fi
}

# What an entrypoint does before a timeout ends everything (a capture, say).
fc_on_timeout() {
  :
}

# The tool in the background, waited for, so that the traps above run as
# their signals come rather than when it exits.
run() {
  "$@" &
  local child=$!
  local status=0
  wait "$child" || status=$?
  exit "$status"
}

# A Unix path as Wine's Z: drive has it. Programs under Wine take relative
# paths as they are, absolute ones only so.
windows_path() {
  local path="$1"
  if [[ $path == /* ]]; then
    path="Z:${path//\//\\}"
  fi

  printf '%s' "$path"
}

# PipeWire, with its PulseAudio server, which Wine plays to, and a null sink
# (wine/pipewire-null-sink.conf): the container has no sound card, and the
# sink keeps a sound's time as a card does, so that a sound completes when it
# would on a machine with one, as on a desktop's PipeWire. ALSA's null
# device, the fallback, takes samples as fast as they come, and PulseAudio's
# null sink played AIR's sounds at about 0.6 times their speed.
start_audio() {
  export XDG_RUNTIME_DIR=/tmp/runtime
  mkdir -p "$XDG_RUNTIME_DIR"
  chmod 700 "$XDG_RUNTIME_DIR"
  pipewire >/tmp/pipewire.log 2>&1 &
  wireplumber >/tmp/wireplumber.log 2>&1 &
  pipewire-pulse >/tmp/pipewire-pulse.log 2>&1 &

  local i
  for ((i = 0; i < 300; i++)); do
    if [[ -S $XDG_RUNTIME_DIR/pulse/native ]]; then
      export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
      return 0
    fi

    sleep 0.01
  done

  echo "swf2es-flash: PipeWire did not start; sounds play into ALSA's null device" >&2
}
