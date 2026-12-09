-- Permite servir una línea de conjunto (ensamble) con lo del depósito:
-- las piezas que salen del stock son las de bundleItems (ver lib/stock-piezas.ts).
-- PedidoItem_pieza_xor_conjunto y PedidoItem_conjunto_lleva_piezas ya garantizan
-- que toda línea es pieza suelta o conjunto con snapshot.
ALTER TABLE "PedidoItem" DROP CONSTRAINT "PedidoItem_desde_stock_coherente";
ALTER TABLE "PedidoItem" ADD CONSTRAINT "PedidoItem_desde_stock_coherente"
CHECK (NOT "desdeStock" OR ("envioId" IS NULL AND "costRealUsd" IS NOT NULL));
