#!/usr/bin/env bash
# Usage: sudo ./deploy/nginx.sh you@email.com
<<<<<<< Updated upstream
# Installs the h402 Nginx site for DOMAIN and the *_PORT values (read from .env) and gets TLS certs for all six hosts.
# Safe to re-run (e.g. after changing a port): certbot keeps the existing certificate and re-installs it.
=======
# Installs the h402 Nginx site for DOMAIN and the *_PORT values (read from .env) and gets TLS certs for all five hosts.
# Safe to re-run (e.g. after changing a port): certbot re-installs the existing certificate, or re-issues it (--expand)
# when a host was added, which counts toward Let's Encrypt rate limits.
>>>>>>> Stashed changes
set -euo pipefail
cd "$(dirname "$0")/.."
EMAIL=${1:?usage: sudo ./deploy/nginx.sh you@email.com}
val() { local v; v=$(grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed 's/[[:space:]]#.*//' | tr -d "\"' " || true); echo "${v:-${2-}}"; }
DOMAIN=$(val DOMAIN)
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "bad DOMAIN in .env: '$DOMAIN'"; exit 1; }
# Host ports; same defaults as docker-compose.yml. Override in .env if taken.
WEB_PORT=$(val WEB_PORT 4433); MARKET_PORT=$(val MARKET_PORT 4400); SUPPLIER_PORT=$(val SUPPLIER_PORT 4421); REPORT_PORT=$(val REPORT_PORT 4422); QUOTE_PORT=$(val QUOTE_PORT 4423); PACK_PORT=$(val PACK_PORT 4424)
for p in "$WEB_PORT" "$MARKET_PORT" "$SUPPLIER_PORT" "$REPORT_PORT" "$QUOTE_PORT" "$PACK_PORT"; do [[ "$p" =~ ^[0-9]+$ ]] || { echo "bad port in .env: '$p'"; exit 1; }; done

cat > /etc/nginx/h402-proxy.conf <<'CONF'
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $h402_connection_upgrade;
proxy_read_timeout 180s;
client_max_body_size 1m;
add_header Strict-Transport-Security "max-age=31536000" always;
CONF
SITE=/etc/nginx/sites-available/h402
BACKUP=/etc/nginx/h402-site.bak   # on a re-run, the certbot-edited site (with TLS) to restore if anything fails
if [[ -f "$SITE" ]]; then cp "$SITE" "$BACKUP"; else rm -f "$BACKUP"; fi
restore() {
  if [[ -f "$BACKUP" ]]; then cp "$BACKUP" "$SITE"; nginx -t && systemctl reload nginx; echo "$1; previous h402 site restored"
  else rm -f /etc/nginx/sites-enabled/h402; echo "$1; h402 site disabled"; fi
  exit 1
}
sed -e "s/__DOMAIN__/$DOMAIN/g" -e "s/__WEB_PORT__/$WEB_PORT/" -e "s/__MARKET_PORT__/$MARKET_PORT/" \
  -e "s/__SUPPLIER_PORT__/$SUPPLIER_PORT/" -e "s/__REPORT_PORT__/$REPORT_PORT/" -e "s/__QUOTE_PORT__/$QUOTE_PORT/" -e "s/__PACK_PORT__/$PACK_PORT/" deploy/nginx.conf > "$SITE"
ln -sf "$SITE" /etc/nginx/sites-enabled/h402
nginx -t || restore "nginx config invalid"
systemctl reload nginx
certbot --nginx --non-interactive --agree-tos --redirect --expand -m "$EMAIL" \
  -d "$DOMAIN" -d "api.$DOMAIN" -d "supplier.$DOMAIN" -d "report.$DOMAIN" -d "quote.$DOMAIN" -d "pack.$DOMAIN" || restore "certbot failed"
rm -f "$BACKUP"
echo "done: https://$DOMAIN  https://api.$DOMAIN/mcp  https://supplier.$DOMAIN  https://report.$DOMAIN  https://quote.$DOMAIN  https://pack.$DOMAIN"
