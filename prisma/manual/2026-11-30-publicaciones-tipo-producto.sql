-- Clasificación comercial en FichaVenta para distinguir repuestos originales Bajaj
-- de accesorios y repuestos alternativos/genéricos (evita etiquetar todo como "Bajaj Original").

ALTER TABLE "FichaVenta"
    ADD COLUMN "tipoProducto" TEXT NOT NULL DEFAULT 'original_bajaj';

ALTER TABLE "FichaVenta"
    ADD CONSTRAINT "FichaVenta_tipo_producto_valido"
    CHECK ("tipoProducto" IN ('original_bajaj', 'accesorio', 'alternativo'));
