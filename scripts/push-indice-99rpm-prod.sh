#!/usr/bin/env bash
# Sube SOLO la tabla aislada "Indice99rpm" desde la base Docker local a producción.
#
#   pnpm indice:99rpm:push-prod
#
# No toca Product, Ensamble, pedidos ni ninguna otra tabla: reemplaza únicamente el
# contenido de "Indice99rpm" dentro de una transacción atómica (BEGIN ... TRUNCATE ... COMMIT).
# Requiere Docker local sano, Tailscale conectado y que la migración 2026-12-19-indice-99rpm.sql
# ya esté desplegada en producción (`pnpm deploy:prod -- --migrar`).
set -euo pipefail

HOST=${DEPLOY_HOST:-ubuntu@motokira}
CONTENEDOR=bajaj-repuestos-db
DB=bajaj_repuestos

die() { echo "✗ $*" >&2; exit 1; }

if command -v docker.exe >/dev/null 2>&1 && ! docker info >/dev/null 2>&1; then
  DOCKER=docker.exe
else
  DOCKER=docker
fi

[[ "$("$DOCKER" inspect -f '{{.State.Health.Status}}' "$CONTENEDOR" 2>/dev/null | tr -d '\r\n ' || true)" == healthy ]] \
  || die "El contenedor $CONTENEDOR no está sano. Levantalo con: pnpm db:up"

local_count=$("$DOCKER" exec "$CONTENEDOR" psql -U bajaj -d "$DB" -At -c 'SELECT count(*) FROM "Indice99rpm"' 2>/dev/null | tr -d '\r\n ') \
  || die 'La tabla "Indice99rpm" no existe en local.'
[[ "$local_count" =~ ^[0-9]+$ && "$local_count" -gt 0 ]] \
  || die "La tabla local Indice99rpm está vacía ($local_count filas). Corre primero: pnpm scrape:99rpm:full"

echo "==> Local: $local_count SKUs en Indice99rpm"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

echo "==> Exportando solo Indice99rpm en transacción atómica (gzip)"
{
  echo 'BEGIN;'
  echo 'TRUNCATE TABLE "Indice99rpm";'
  "$DOCKER" exec "$CONTENEDOR" pg_dump -U bajaj -d "$DB" --data-only --no-owner --no-acl --table='"Indice99rpm"'
  echo 'COMMIT;'
} | gzip -c > "$tmp"
[[ -s "$tmp" ]] || die "El export quedó vacío."
echo "    $(du -h "$tmp" | cut -f1) comprimidos"

echo "==> Verificando tabla Indice99rpm en producción ($HOST)"
existe=$(ssh -o ConnectTimeout=10 "$HOST" "sudo -iu bajaj bash" <<'REMOTE' | tr -d '\r\n '
set -euo pipefail
set -a; . /etc/bajaj/app.env; set +a
psql "${DATABASE_URL%%\?*}" -At -c "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Indice99rpm')"
REMOTE
) || die "No pude conectar con $HOST (¿Tailscale prendido?)."
[[ "$existe" == "t" ]] || die 'La tabla "Indice99rpm" no existe aún en producción. Despliega primero con: pnpm deploy:prod -- --migrar'

echo "==> Cargando $local_count SKUs en producción"
ssh "$HOST" 'sudo -iu bajaj bash -c '\''set -euo pipefail; set -a; . /etc/bajaj/app.env; set +a; gunzip -c | psql "${DATABASE_URL%%\?*}" -v ON_ERROR_STOP=1 -q'\''' < "$tmp"

echo "==> Verificando conteo en producción"
ssh "$HOST" "sudo -iu bajaj bash" <<'REMOTE'
set -euo pipefail
set -a; . /etc/bajaj/app.env; set +a
psql "${DATABASE_URL%%\?*}" -c 'SELECT count(*) AS total_skus, count(*) FILTER (WHERE "priceInrMin" > 0) AS con_precio, count(*) FILTER (WHERE discontinued) AS descontinuados FROM "Indice99rpm";'
REMOTE
echo "✓ Indice99rpm sincronizado en producción."
