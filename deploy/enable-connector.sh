#!/usr/bin/env bash
# Turn on the connector so ChatGPT, Claude and the Gemini app can use Dodo (see docs/ai-apps.md).
# Gives the server a free HTTPS address (<your-ip>.sslip.io) using Caddy, and turns on sign-in:
# when an app connects, Dodo DMs you a code and an Allow button. No passwords, no secret links.
# Before running: in Google Cloud, edit the VM and tick "Allow HTTP traffic" and "Allow HTTPS traffic".
# Run from inside the repo:  bash deploy/enable-connector.sh
# (Optional: bash deploy/enable-connector.sh YOUR_DISCORD_USER_ID if you aren't the server's owner.)
set -euo pipefail
cd "$(dirname "$0")/.."
OWNER_ID="${1:-}"

IP="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || curl -fsS https://api.ipify.org)"
HOST="${IP//./-}.sslip.io"

echo "== Installing Caddy (adds HTTPS automatically)"
if ! command -v caddy >/dev/null; then
  sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y caddy
fi

sudo tee /etc/caddy/Caddyfile >/dev/null <<CADDY
$HOST {
  encode gzip
  header {
    Strict-Transport-Security "max-age=31536000"
    -Server
  }
  reverse_proxy 127.0.0.1:8787
}
CADDY
sudo systemctl reload caddy || sudo systemctl restart caddy

echo "== Saving connector settings"
touch .env
set_env() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
set_env CONNECTOR_PUBLIC_URL "https://$HOST"
set_env CONNECTOR_PORT 8787
if [ -n "$OWNER_ID" ]; then set_env CONNECTOR_OWNER_DISCORD_ID "$OWNER_ID"; fi
# The old secret link let in anyone who had it. Sign-in replaces it, so it's switched off.
if grep -q "^CONNECTOR_SECRET=" .env; then
  sed -i "/^CONNECTOR_SECRET=/d" .env
  echo "   (Your old secret connector link no longer works. Re-add Dodo in your AI apps with the address below.)"
fi
sudo systemctl restart dodo

echo "== Checking it's reachable"
ok=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "https://$HOST/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
if [ -z "$ok" ]; then
  echo "   Couldn't reach https://$HOST yet. Check the VM has 'Allow HTTP traffic' and 'Allow HTTPS traffic' ticked,"
  echo "   then run: sudo systemctl status caddy"
fi

echo
echo "Your Dodo connector address (safe to paste; every app still needs your OK in Discord):"
echo
echo "   https://$HOST/mcp"
echo
echo "Claude:  claude.ai -> Customize -> Connectors -> Add custom connector -> paste it -> Connect."
echo "ChatGPT: chatgpt.com -> Plugins -> + -> Add custom MCP server -> paste it, Authentication: OAuth."
echo "Gemini:  gemini.google.com -> Settings -> Connected apps -> Add a custom app -> paste it."
echo "Each one opens a page with a 4-digit code. Dodo DMs you the same code: tap Allow."
