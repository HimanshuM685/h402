#!/usr/bin/env bash
# Usage: sudo ./deploy/nginx.sh you@email.com
# Installs the h402 Nginx site for DOMAIN (read from .env) and gets TLS certs for all four hosts.
set -euo pipefail
cd "$(dirname "$0")/.."
EMAIL=${1:?usage: sudo ./deploy/nginx.sh you@email.com}
DOMAIN=$(grep -E '^DOMAIN=' .env | cut -d= -f2- | tr -d "\"' ")
[ -n "$DOMAIN" ] || { echo "set DOMAIN in .env"; exit 1; }

cat > /etc/nginx/h402-proxy.conf <<'CONF'
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $h402_connection_upgrade;
proxy_read_timeout 180s;
client_max_body_size 1m;
CONF
sed "s/__DOMAIN__/$DOMAIN/g" deploy/nginx.conf > /etc/nginx/sites-available/h402
ln -sf /etc/nginx/sites-available/h402 /etc/nginx/sites-enabled/h402
nginx -t && systemctl reload nginx
certbot --nginx --non-interactive --agree-tos --redirect -m "$EMAIL" \
  -d "$DOMAIN" -d "api.$DOMAIN" -d "supplier.$DOMAIN" -d "report.$DOMAIN"
echo "done: https://$DOMAIN  https://api.$DOMAIN/mcp  https://supplier.$DOMAIN  https://report.$DOMAIN"
