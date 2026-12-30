-- 樓梯加寬後會壓到自助取用區，往左移 0.7m；吧台檯面留出的位置放水槽與沖杯器；現金機台嵌在點餐檯右側；貓速通對講機改成 QR code 立牌；補回點餐檯與甜點櫃旁的吧台前緣
UPDATE "store_layout"
SET
  "data" = jsonb_set(
    "data",
    '{items}',
    (
      SELECT coalesce(jsonb_agg(item ORDER BY position), '[]'::jsonb)
      FROM jsonb_array_elements("data" -> 'items') WITH ORDINALITY AS kept(item, position)
      WHERE item ->> 'floor' <> 'ground'
        OR NOT (
          item ->> 'label' IN ('selfService', 'driveThruSpeaker')
          OR (item ->> 'label' = 'workCounter' AND (item ->> 'x')::numeric = 11.3)
        )
    ) || '[{"floor":"ground","x":11.3,"z":2.1,"width":0.3,"depth":0.8,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":11.6,"z":2.1,"width":0.6,"depth":0.8,"height":0.8,"elevation":0,"label":"barSink","kind":"wash"},{"floor":"ground","x":12.2,"z":2.1,"width":0.5,"depth":0.8,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":1,"z":4.1,"width":1.6,"depth":0.7,"height":1.1,"elevation":0,"label":"frontCounter","kind":"bar"},{"floor":"ground","x":6.4,"z":4.1,"width":0.55,"depth":0.7,"height":1.3,"elevation":0,"label":"cashMachine","kind":"equipment"},{"floor":"ground","x":6.95,"z":4.1,"width":2.85,"depth":0.7,"height":1.1,"elevation":0,"label":"frontCounter","kind":"bar"},{"floor":"ground","x":12.6,"z":7.4,"width":0.6,"depth":2,"height":0.9,"elevation":0,"label":"selfService","kind":"front"},{"floor":"ground","x":15.8,"z":14.8,"width":0.1,"depth":0.4,"height":1.3,"elevation":0.15,"label":"driveThruQrStand","kind":"front"}]'::jsonb
  ),
  "updated_at" = now()
WHERE "organization_id" = (SELECT "id" FROM "organization" WHERE "slug" = 'biru')
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements("data" -> 'items') AS item
    WHERE item ->> 'label' = 'barSink'
  );
