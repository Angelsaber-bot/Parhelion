#!/bin/bash
# Deploy the Arena online server as the Cloudflare Worker "parhelion-arena" (touches only this Worker).
# Requires wrangler to be logged in on this Mac.
cd "$(dirname "$0")/arena-game" || exit 1
npm run worker:deploy 2>&1 | tee "$(dirname "$0")/.arena-worker-deploy.log"
echo; echo "Done. The deploy log is in Parhelion/.arena-worker-deploy.log. Press Return to close."; read -r _
