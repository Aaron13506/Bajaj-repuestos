#!/usr/bin/env bash
# Sube SOLO la tabla aislada "Indice99rpm" desde la base Docker local a producciÃ³n.
#
#   pnpm indice:99rpm:push-prod
#
# No toca Product, Ensamble, pedidos ni ninguna otra tabla: reemplaza Ãºnicamente el
# contenido de "Indice99rpm" dentro de una transacciÃ³n atÃ³mica (BEGIN ... TRUNCATE ... COMMIT).
# Requiere Docker local sano, Tailscale conectado y que la migraciÃ³n 2026-12-19-indice-99rpm.sql
# ya estÃ© desplegada en producciÃ³n (`pnpm deploy:prod -- --migrar`).
set -euo pipefail

HOST=${DEPLOY_HOST:-ubuntu@motokira}
CONTENEDOR=bajaj-repuestos-db
DB=bajaj_repuestos

die() { echo "âœ— $*" >&2; exit 1; }

[[ "$(docker inspect -f '{{.State.Health.Status}}' "$CONTENEDOR" 2>/dev/null || true)" == healthy ]] \
  || die "El contenedor $CONTENEDOR no estÃ¡ sano. Levantalo con: pnpm db:up"

local_count=$(docker exec "$CONTENEDOR" psql -U bajaj -d "$DB" -At -c 'SELECT count(*) FROM "Indice99rpm"' 2>/dev/null | tr -d '\r\n ') \
  || die 'La tabla "Indice99rpm" no existe en local.'
[[ "$local_count" =~ ^[0-9]+$ && "$local_count" -gt 0 ]] \
  || die "La tabla local Indice99rpm estÃ¡ vacÃ­a ($local_count filas). Corre primero: pnpm scrape:99rpm:full"

echo "==> Local: $local_count SKUs en Indice99rpm"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

echo "==> Exportando solo Indice99rpm (gzip)"
docker exec "$CONTENEDOR" pg_dump -U bajaj -d "$DB" --data-only --no-owner --no-acl --table='"Indice99rpm"' \
  | gzip -c > "$tmp"
[[ -s "$tmp" ]] || die "El export quedÃ³ vacÃ­o."
echo "    $(du -h "$tmp" | cut -f1) comprimidos"

echo "==> Verificando tabla Indice99rpm en producciÃ³n ($HOST)"
existe=$(ssh -o ConnectTimeout=10 "$HOST" 'sudo -iu bajaj bash -c '\''set -a; . /etc/bajaj/app.env; set +a; psql "${DATABASE_URL%%\?*}" -At -c "SELECT to_regclass('\''\"Indice99rpm\"'\'') IS NOT NULL"'\''' | tr -d '\r\n ') \
  || die "No pude conectar con $HOST (Â¿Tailscale prendido?)."
[[ "$existe" == "t" ]] || die 'La tabla "Indice99rpm" no existe aÃºn en producciÃ³n. Despliega primero con: pnpm deploy:prod -- --migrar'

echo "==> Cargando $local_count SKUs en producciÃ³n (transacciÃ³n atÃ³mica)"
ssh "$HOST" 'sudo -iu bajaj bash -c '\''set -euo pipefail; set -a; . /etc/bajaj/app.env; set +a; { echo "BEGIN;"; echo "TRUNCATE TABLE \"Indice99rpm\";"; gunzip -c; echo "COMMIT;"; } | psql "${DATABASE_URL%%\?*}" -v ON_ERROR_STOP=1 -q'\''' < "$tmp"

echo "==> Verificando conteo en producciÃ³n"
ssh "$HOST" 'sudo -iu bajaj bash -c '\''set -a; . /etc/bajaj/app.env; set +a; psql "${DATABASE_URL%%\?*}" -c "SELECT count(*) AS total_skus, count(*) FILTER (WHERE \"priceInrMin\" > 0) AS con_precio, count(*) FILTER (WHERE discontinued) AS descontinuados FROM \"Indice99rpm\";"'\'''
echo "âœ“ Indice99rpm sincronizado en producciÃ³n."
