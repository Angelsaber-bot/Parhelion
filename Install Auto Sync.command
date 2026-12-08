#!/bin/bash
# Double-click once: this Mac syncs Parhelion from GitHub main every 2 minutes and rebuilds the local one-click website.
# Runs silently. It skips (never overwrites) when there are uncommitted local changes; untracked files such as _local/ are never touched.
# Log: ~/Library/Logs/Parhelion-sync.log    Uninstall: run this file again and enter u
set -u
REPO="$(cd "$(dirname "$0")" && pwd)"
LABEL=com.parhelion.sync
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
if [ "${1:-}" = u ] || { [ -t 0 ] && [ -f "$PLIST" ] && printf 'Already installed. Press Return to reinstall, or enter u to uninstall: ' && read -r a && [ "$a" = u ]; }; then
  rm -f "$PLIST"; echo "Auto sync uninstalled."; exit 0
fi
# macOS does not let background jobs run scripts stored on the Desktop, so the agent runs a copy from here.
SUPPORT="$HOME/Library/Application Support/Parhelion"
mkdir -p "$SUPPORT" && cp "$REPO/site/scripts/mac/sync.sh" "$SUPPORT/sync.sh" && chmod +x "$SUPPORT/sync.sh"
# launchd starts with a bare PATH; remember where this Mac's node/npm/git live.
NODE_DIR="$(dirname "$(command -v node || echo /opt/homebrew/bin/node)")"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SUPPORT/sync.sh</string><string>$REPO</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>120</integer>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/Parhelion-sync.log</string>
</dict></plist>
PL
LOG="$HOME/Library/Logs/Parhelion-sync.log"
BEFORE="$(wc -l < "$LOG" 2>/dev/null || echo 0)"
launchctl bootstrap "gui/$(id -u)" "$PLIST" && launchctl kickstart "gui/$(id -u)/$LABEL"
echo "Installed: syncs GitHub main → $REPO every 2 minutes"
echo "If macOS asks whether bash may access the Desktop folder, click Allow."
sleep 8
NEW="$(tail -n +"$((BEFORE + 1))" "$LOG" 2>/dev/null)"
echo; echo "Log from this run:"; printf '%s\n' "${NEW:-(No new log lines: already up to date.)}"
if printf '%s' "$NEW" | grep -q -e "Operation not permitted" -e "Cannot enter" -e "Cannot read the repository"; then
  echo
  echo "macOS has not yet allowed background jobs to access the Desktop. Full Disk Access settings are now open:"
  echo "  1. Click + at the bottom left, press Command+Shift+G, type /bin/bash, press Return, add bash and turn it on"
  echo "  2. Come back and double-click Install Auto Sync.command again"
  open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
fi
printf '\nPress Return to close.'; [ -t 0 ] && read -r _
