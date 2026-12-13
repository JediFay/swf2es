# Sourced: start_xvfb starts a virtual X display of the container's own and
# exports DISPLAY.
#
# Containers run with the host's network, so that a runtime reaches a
# server on the host's loopback. Abstract Unix sockets belong to the network
# namespace, so an X server's abstract socket would be seen by, and collide
# with, the host's and other containers' displays. Xvfb listens only on its
# socket file under the container's own /tmp, on a display number no
# abstract socket in the namespace has, which X clients, trying the abstract
# socket first, then find no server on.
#
# With SWF2ES_FLASH_GPU (a render node passed in), the display is
# Xwayland on a headless Weston drawing with that GPU in place of Xvfb, so
# that GL, and AIR's Direct3D through Wine, run on the GPU's driver.

start_xvfb() {
  local screen="${SWF2ES_FLASH_SCREEN:-1920x1080x24}"
  local n tries=0

  mkdir -p /tmp/.X11-unix
  chmod 1777 /tmp/.X11-unix 2>/dev/null || true

  while :; do
    n=$((100 + RANDOM % 9000))
    if ! grep -q "@/tmp/.X11-unix/X$n\$" /proc/net/unix 2>/dev/null && [[ ! -e /tmp/.X11-unix/X$n ]]; then
      break
    fi

    tries=$((tries + 1))
    if ((tries > 50)); then
      echo "swf2es-flash: no free X display number" >&2
      return 1
    fi
  done

  if [[ -n ${SWF2ES_FLASH_GPU:-} ]]; then
    start_weston "$screen" || return 1
    WAYLAND_DISPLAY=swf2es-flash Xwayland ":$n" -noreset -nolisten tcp -nolisten local \
      >/tmp/xvfb.log 2>&1 &
  else
    Xvfb ":$n" -screen 0 "$screen" -nolisten tcp -nolisten local -noreset -ac +extension GLX \
      >/tmp/xvfb.log 2>&1 &
  fi
  XVFB_PID=$!

  local i
  for ((i = 0; i < 500; i++)); do
    if [[ -S /tmp/.X11-unix/X$n ]]; then
      export DISPLAY=":$n"
      return 0
    fi

    if ! kill -0 "$XVFB_PID" 2>/dev/null; then
      break
    fi

    sleep 0.01
  done

  echo "swf2es-flash: the X server did not start:" >&2
  cat /tmp/xvfb.log >&2
  return 1
}

# A headless Weston on the GPU (the one render node the container has), its
# kiosk shell showing the rootful Xwayland's screen as its one window, the
# size of the output.
start_weston() {
  local size="${1%x*}"
  export XDG_RUNTIME_DIR=/tmp/runtime
  mkdir -p "$XDG_RUNTIME_DIR"
  chmod 700 "$XDG_RUNTIME_DIR"

  weston --backend=headless --renderer=gl --shell=kiosk-shell.so --idle-time=0 \
    --socket=swf2es-flash --width="${size%x*}" --height="${size#*x}" \
    >/tmp/weston.log 2>&1 &

  local i
  for ((i = 0; i < 500; i++)); do
    if [[ -S $XDG_RUNTIME_DIR/swf2es-flash ]]; then
      return 0
    fi

    sleep 0.01
  done

  echo "swf2es-flash: Weston did not start on $SWF2ES_FLASH_GPU:" >&2
  cat /tmp/weston.log >&2
  return 1
}
