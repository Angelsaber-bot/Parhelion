#!/bin/bash
# Stop the website started by "Start Parhelion.command" (only processes from this folder).
D="$(cd "$(dirname "$0")" && pwd)"
pkill -TERM -f "$D/Start Parhelion.command" 2>/dev/null
sleep 2
pkill -TERM -f "$D/site/dist/server.cjs" 2>/dev/null
echo "Parhelion has stopped."
