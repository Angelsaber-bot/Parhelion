#!/bin/bash
# Publish the built website (site/dist/public) to https://parhelion-game.pages.dev
# Deploys only the Cloudflare Pages project parhelion-game. Requires wrangler to be logged in on this Mac.
cd "$(dirname "$0")/site" || exit 1
if [ ! -f dist/public/index.html ]; then echo "Not built yet: run npm run build in the site folder first."; read -r _; exit 1; fi
npx --yes wrangler@4.153.0 pages deploy dist/public --project-name parhelion-game --branch main --commit-dirty=true
echo; echo "When it finishes, open https://parhelion-game.pages.dev to check. Press Return to close."; read -r _
