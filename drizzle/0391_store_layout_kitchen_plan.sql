-- 廚房改成甲案：放進油炸機、洗碗機和快速烤箱，排煙罩加大；前檯、吧台與座位不動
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
          item ->> 'label' IN ('sink', 'cleanShelf', 'prepTable', 'oven', 'stove', 'rangeHood', 'fridge', 'freezer', 'storageShelf', 'microwave', 'stickBlender')
          OR (item ->> 'label' = 'workCounter' AND (item ->> 'x')::numeric = 3.4)
        )
    ) || '[{"depth":2,"elevation":0,"floor":"ground","height":0.9,"kind":"wash","label":"soiledTable","width":0.7,"x":0.1,"z":0.8},{"depth":0.7,"elevation":0,"floor":"ground","height":0.9,"kind":"wash","label":"sink","width":2.4,"x":0.3,"z":0.1},{"depth":0.72,"elevation":0,"floor":"ground","height":1.46,"kind":"wash","label":"dishwasher","width":0.63,"x":2.7,"z":0.1},{"depth":0.7,"elevation":0,"floor":"ground","height":0.9,"kind":"wash","label":"cleanTable","width":0.8,"x":3.33,"z":0.1},{"depth":0.4,"elevation":1.5,"floor":"ground","height":0.8,"kind":"wash","label":"cleanShelf","width":0.8,"x":3.33,"z":0.1},{"depth":1,"elevation":0,"floor":"ground","height":2.8,"kind":"wash","label":"partition","width":0.09,"x":4.14,"z":0},{"depth":0.8,"elevation":0,"floor":"ground","height":0.9,"kind":"prep","label":"prepTable","width":1.27,"x":4.33,"z":0.1},{"depth":0.12,"elevation":1,"floor":"ground","height":0.66,"kind":"equipment","label":"stickBlender","width":0.22,"x":4.9,"z":0},{"depth":0.842,"elevation":0.75,"floor":"ground","height":0.754,"kind":"heat","label":"oven","width":0.85,"x":5.75,"z":0.1},{"depth":0.7,"elevation":0,"floor":"ground","height":0.9,"kind":"heat","label":"stove","width":1.2,"x":6.65,"z":0.1},{"depth":0.87,"elevation":0,"floor":"ground","height":0.9,"kind":"heat","label":"drainTable","width":0.4,"x":7.86,"z":0.1},{"depth":0.819,"elevation":0,"floor":"ground","height":1.162,"kind":"heat","label":"fryer","width":0.813,"x":8.28,"z":0.15},{"depth":1.25,"elevation":2,"floor":"ground","height":0.5,"kind":"heat","label":"rangeHood","width":3.7,"x":5.57,"z":0},{"depth":0.8,"elevation":0,"floor":"ground","height":0.9,"kind":"prep","label":"rawPrepTable","width":1.6,"x":9.35,"z":0.1},{"depth":0.45,"elevation":0,"floor":"ground","height":0.85,"kind":"wash","label":"handSink","width":0.45,"x":11,"z":0.1},{"depth":0.8,"elevation":0,"floor":"ground","height":2.05,"kind":"cold","label":"freezer","width":1.2,"x":11.55,"z":0.1},{"depth":0.8,"elevation":0,"floor":"ground","height":2.05,"kind":"cold","label":"fridge","width":1.2,"x":12.8,"z":0.1},{"depth":1,"elevation":0,"floor":"ground","height":2,"kind":"storage","label":"storageShelf","width":0.75,"x":14.9,"z":1.4},{"depth":0.8,"elevation":0,"floor":"ground","height":0.9,"kind":"bar","label":"workCounter","width":5.7,"x":3.4,"z":2.1},{"depth":0.546,"elevation":0.9,"floor":"ground","height":0.337,"kind":"equipment","label":"microwave","width":0.422,"x":8.03,"z":2.3},{"depth":0.595,"elevation":0.9,"floor":"ground","height":0.644,"kind":"equipment","label":"speedOven","width":0.356,"x":8.55,"z":2.3}]'::jsonb
  ),
  "updated_at" = now()
WHERE "organization_id" = (SELECT "id" FROM "organization" WHERE "slug" = 'biru')
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements("data" -> 'items') AS item
    WHERE item ->> 'label' = 'fryer'
  );
