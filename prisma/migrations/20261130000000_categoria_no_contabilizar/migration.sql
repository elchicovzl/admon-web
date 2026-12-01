-- Category for outflows that must not count as real expenses in Control.
-- The app looks it up by this exact name. Insert only; never touches existing rows.
INSERT INTO "categorias_movimiento" ("id", "nombre", "grupo", "isActive", "esNomina", "createdAt", "updatedAt")
VALUES ('cat_no_contabilizar', 'No contabilizar', 'OTRO', true, false, NOW(), NOW())
ON CONFLICT ("nombre") DO NOTHING;
