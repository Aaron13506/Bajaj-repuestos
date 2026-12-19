-- Sistema de venta multicanal (Fase 1): galería multi-foto, ficha comercial universal,
-- registro de publicaciones por canal (MercadoLibre / Facebook), credenciales OAuth e historial.

CREATE TABLE "ProductImage" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "etiqueta" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProductImage_orden_no_negativo" CHECK ("orden" >= 0),
    CONSTRAINT "ProductImage_etiqueta_valida" CHECK ("etiqueta" IS NULL OR "etiqueta" IN ('portada', 'empaque', 'detalle', 'diagrama'))
);

CREATE INDEX "ProductImage_productId_orden_idx" ON "ProductImage"("productId", "orden");
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Migrar las fotos existentes de Product.imageUrl como foto portada (orden 0) en la galería.
INSERT INTO "ProductImage" ("productId", "url", "orden", "etiqueta")
SELECT "id", TRIM("imageUrl"), 0, 'portada'
FROM "Product"
WHERE "imageUrl" IS NOT NULL AND TRIM("imageUrl") <> '';

CREATE TABLE "FichaVenta" (
    "productId" INTEGER NOT NULL,
    "titulo" TEXT NOT NULL,
    "descripcion" TEXT NOT NULL,
    "marca" TEXT NOT NULL DEFAULT 'Bajaj Original',
    "condicion" TEXT NOT NULL DEFAULT 'nuevo',
    "listoParaPublicar" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FichaVenta_pkey" PRIMARY KEY ("productId"),
    CONSTRAINT "FichaVenta_titulo_largo" CHECK (char_length("titulo") <= 60),
    CONSTRAINT "FichaVenta_condicion_valida" CHECK ("condicion" IN ('nuevo', 'usado'))
);

ALTER TABLE "FichaVenta" ADD CONSTRAINT "FichaVenta_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PublicacionCanal" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "canal" TEXT NOT NULL,
    "habilitada" BOOLEAN NOT NULL DEFAULT true,
    "estadoExterno" TEXT NOT NULL DEFAULT 'no_publicada',
    "externalId" TEXT,
    "externalUrl" TEXT,
    "tipoPublicacion" TEXT,
    "categoriaExterna" TEXT,
    "comisionPctOverride" DECIMAL(5,2),
    "precioPublicado" DECIMAL(10,2),
    "escalonPublicado" DECIMAL(5,2),
    "stockPublicado" INTEGER,
    "contenidoHash" TEXT,
    "ultimoSyncAt" TIMESTAMP(3),
    "ultimoError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicacionCanal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PublicacionCanal_canal_valido" CHECK ("canal" IN ('mercadolibre', 'facebook')),
    CONSTRAINT "PublicacionCanal_estado_valido" CHECK ("estadoExterno" IN ('no_publicada', 'activa', 'pausada')),
    CONSTRAINT "PublicacionCanal_tipo_ml_valido" CHECK ("tipoPublicacion" IS NULL OR "tipoPublicacion" IN ('premium', 'clasica')),
    CONSTRAINT "PublicacionCanal_comision_valida" CHECK ("comisionPctOverride" IS NULL OR ("comisionPctOverride" >= 0 AND "comisionPctOverride" < 100)),
    CONSTRAINT "PublicacionCanal_stock_no_negativo" CHECK ("stockPublicado" IS NULL OR "stockPublicado" >= 0)
);

CREATE UNIQUE INDEX "PublicacionCanal_productId_canal_key" ON "PublicacionCanal"("productId", "canal");
CREATE INDEX "PublicacionCanal_canal_estadoExterno_idx" ON "PublicacionCanal"("canal", "estadoExterno");
ALTER TABLE "PublicacionCanal" ADD CONSTRAINT "PublicacionCanal_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CredencialCanal" (
    "canal" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "expiresAt" TIMESTAMP(3),
    "externalUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CredencialCanal_pkey" PRIMARY KEY ("canal"),
    CONSTRAINT "CredencialCanal_canal_valido" CHECK ("canal" IN ('mercadolibre', 'facebook'))
);

CREATE TABLE "PublicacionLog" (
    "id" SERIAL NOT NULL,
    "publicacionId" INTEGER NOT NULL,
    "accion" TEXT NOT NULL,
    "estado" TEXT NOT NULL,
    "precioAntes" DECIMAL(10,2),
    "precioDespues" DECIMAL(10,2),
    "stockAntes" INTEGER,
    "stockDespues" INTEGER,
    "detalle" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicacionLog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PublicacionLog_accion_valida" CHECK ("accion" IN ('publicar', 'precio', 'stock', 'contenido', 'pausar', 'reactivar', 'error')),
    CONSTRAINT "PublicacionLog_estado_valido" CHECK ("estado" IN ('ok', 'error'))
);

CREATE INDEX "PublicacionLog_publicacionId_createdAt_idx" ON "PublicacionLog"("publicacionId", "createdAt");
ALTER TABLE "PublicacionLog" ADD CONSTRAINT "PublicacionLog_publicacionId_fkey"
    FOREIGN KEY ("publicacionId") REFERENCES "PublicacionCanal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
