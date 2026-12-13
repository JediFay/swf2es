#!/usr/bin/env bash
# The adl image's entrypoint: flash-entrypoint <tool> [args...]
#
#   adl [args...]      AIR's adl64.exe under Wine, on a display of its own
#   amxmlc, mxmlc, acompc, compc, asdoc, aasdoc, fontswf, swfdump [args...]
#                      the AIR SDK's compilers and tools, on Linux's Java
#   wine [args...]     Wine itself, on a display of its own
#   shell [args...]    bash, on a display of its own
#
# The environment it takes is common/entrypoint.sh's.
set -euo pipefail

# shellcheck source=../common/entrypoint.sh
. /usr/local/lib/swf2es-flash/entrypoint.sh

tool="${1:-shell}"
if (($#)); then
  shift
fi

fc_setup "$tool" "$@"

case "$tool" in
  adl)
    args=()
    while (($#)); do
      if [[ $1 == -- ]]; then
        args+=("$@")
        break
      fi

      args+=("$(windows_path "$1")")
      shift
    done

    start_xvfb
    start_audio
    run wine "$AIR_SDK_HOME/bin/adl64.exe" "${args[@]}"
    ;;

  amxmlc | mxmlc | acompc | compc | asdoc | aasdoc | fontswf | swfdump | optimizer | swfcompress)
    run "$AIR_SDK_HOME/bin/$tool" "$@"
    ;;

  wine)
    start_xvfb
    start_audio
    run wine "$@"
    ;;

  shell | bash)
    start_xvfb
    start_audio
    exec bash "$@"
    ;;

  *)
    echo "flash-entrypoint: unknown tool: $tool" >&2
    exit 2
    ;;
esac
