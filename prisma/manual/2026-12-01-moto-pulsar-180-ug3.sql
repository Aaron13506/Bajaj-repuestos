-- sin-transaccion
-- Moto nueva en el catálogo: Pulsar 180 DTS-i UG3 2006-09 (ver MOTO_MODELS en lib/modelo.ts).
-- Product.compatibleModels es texto y no la necesita; el valor va al enum porque
-- lib/modelo.ts exige que su tabla y MotoModel coincidan (ScrapedProduct.model lo usa).
ALTER TYPE "MotoModel" ADD VALUE IF NOT EXISTS 'PULSAR_180_UG3_2006_09';
