#!/bin/bash
set -u
cd "$(dirname "$0")/site" || exit 1
NODE="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$candidate" ]; then NODE="$candidate"; break; fi
  done
fi
language="${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}"
message() {
  case "$language" in zh*) printf '%s' "$1" ;; *) printf '%s' "$2" ;; esac
}
pause_error() {
  if [ -t 0 ]; then
    message '按回车关闭此窗口…' 'Press Return to close this window…'
    read -r _
  fi
}
if [ -z "$NODE" ]; then
  message '请安装 22 或更高版本的运行环境：https://nodejs.org' 'Install Node.js 22 or newer from https://nodejs.org.'
  printf '\n'; pause_error; exit 1
fi
if [ ! -f dist/public/index.html ]; then
  message '尚未构建网站。请在网站目录运行构建命令：npm run build' 'The website build is missing. Run npm run build in the site directory.'
  printf '\n'; pause_error; exit 1
fi
"$NODE" scripts/launch.mjs &
CHILD_PID=$!
# Only forward termination to the Node process started by this exact window.
trap 'kill -TERM "$CHILD_PID" 2>/dev/null || true; wait "$CHILD_PID" 2>/dev/null || true; exit 0' INT TERM HUP
wait "$CHILD_PID"
STATUS=$?
trap - INT TERM HUP
if [ "$STATUS" -ne 0 ]; then pause_error; fi
exit "$STATUS"
