#!/usr/bin/env bash
# Packages public/g2/ as an Even Hub .ehpk that talks to your dashboard.
#
#   tools/g2-plugin/build.sh http://192.168.1.10:3000
#
# Writes tools/g2-plugin/dist/ and tools/g2-plugin/homelab-g2.ehpk.
# The dashboard must allow cross-origin reads of /api/g2/pages:
# set `g2: { corsOrigin: '*' }` in config.js (see config.example.js).
set -euo pipefail

url="${1:-}"
if [[ ! "$url" =~ ^https?://[^/]+$ ]]; then
  echo "usage: $0 http://<dashboard-host>:<port>   (no trailing slash or path)" >&2
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dist="$here/dist"
sdk="$root/node_modules/@evenrealities/even_hub_sdk"

[[ -f "$sdk/dist/index.js" ]] || { echo "run 'npm install' in $root first" >&2; exit 1; }

rm -rf "$dist" && mkdir -p "$dist"
cp "$root/public/g2/index.html" "$root/public/g2/app.js" "$dist/"
cp "$sdk/dist/index.js" "$dist/even_hub_sdk.js"
printf "export const API_BASE = %s;\n" "$(node -p 'JSON.stringify(process.argv[1])' "$url")" > "$dist/api-base.js"

# Dashboard widget: static layout plus a manifest pointing at this dashboard.
mkdir -p "$dist/widget"
cp "$root/public/g2/widget/layout.json" "$dist/widget/"
node -e 'const { widgetManifest } = require(process.argv[1]); process.stdout.write(JSON.stringify(widgetManifest(process.argv[2] + "/api/g2/widget"), null, 2) + "\n")' \
  "$root/lib/g2_widget.js" "$url" > "$dist/widget/manifest.json"

sdk_ver="$(node -p "require('$sdk/package.json').version")"
node - "$here/app.template.json" "$here/app.json" "$url" "$sdk_ver" <<'JS'
const fs = require('node:fs');
const [tpl, out, url, sdkVer] = process.argv.slice(2);
const app = JSON.parse(fs.readFileSync(tpl, 'utf8'));
app.min_sdk_version = sdkVer;
app.permissions.find((p) => p.name === 'network').whitelist = [url];
fs.writeFileSync(out, JSON.stringify(app, null, 2) + '\n');
JS

npx --yes @evenrealities/evenhub-cli pack "$here/app.json" "$dist" -o "$here/homelab-g2.ehpk" --sdk-ver "$sdk_ver"
echo "built $here/homelab-g2.ehpk"
