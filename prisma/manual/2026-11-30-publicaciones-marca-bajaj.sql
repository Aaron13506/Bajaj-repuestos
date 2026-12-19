-- Cambia el default de FichaVenta.marca de 'Bajaj Original' a 'Bajaj' para coincidir
-- con el valor oficial del atributo BRAND en MercadoLibre Venezuela (lo de "Original"
-- va en título, descripción y atributos OEM/PART_NUMBER, no en la marca).

ALTER TABLE "FichaVenta"
  ALTER COLUMN "marca" SET DEFAULT 'Bajaj';
