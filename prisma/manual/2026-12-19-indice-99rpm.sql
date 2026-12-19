-- Índice maestro aislado de repuestos Bajaj vendidos en 99rpm.com (consolidado por SKU único).
-- NO toca Product, Ensamble, EnsambleComponente ni el enum MotoModel.

CREATE TABLE "Indice99rpm" (
    "sku" TEXT NOT NULL,
    "altSkus" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "nameEn" TEXT NOT NULL,
    "priceInrMin" INTEGER,
    "priceInrMax" INTEGER,
    "discontinued" BOOLEAN NOT NULL DEFAULT false,
    "modelos99rpm" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Indice99rpm_pkey" PRIMARY KEY ("sku")
);

CREATE INDEX "Indice99rpm_discontinued_idx" ON "Indice99rpm"("discontinued");
