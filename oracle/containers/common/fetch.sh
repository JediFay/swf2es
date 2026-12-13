#!/bin/sh
# fetch.sh <file> <sha256> <url> [fallback url...]: downloads a file from the
# first of the URLs that gives it with that sha256, or fails.
set -eu
file="$1"
sha="$2"
shift 2
for url in "$@"; do
  [ -n "$url" ] || continue
  if curl -fsSL --retry 3 -o "$file" "$url" && echo "$sha  $file" | sha256sum -c -; then
    exit 0
  fi
  echo "fetch.sh: $url did not give $sha" >&2
  rm -f "$file"
done
echo "fetch.sh: no URL gave $file" >&2
exit 1
