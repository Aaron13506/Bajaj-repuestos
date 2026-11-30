-- Etiquetas / nombres alternativos en español de cada pieza (el nombre universal/neutro va
-- primero, seguido de sinónimos comunes separados por comas).
-- En presupuestos y PDFs manda `nameEs` (venezolano); las búsquedas de toda la app miran
-- nameEn, nameEs y etiquetas.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "etiquetas" TEXT;
