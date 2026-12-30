-- 吧台工作檯降為 0.8m 並嵌入工作台冷藏與冷凍；吧台前緣內側改成操作檯，放封口機、均質機、刷茶器與果糖定量機；洗碗機改為 HOSHIZAKI HW-600B3，右側餐具檯與層架縮窄；座位與走道不動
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
          item ->> 'label' IN ('dishwasher', 'cleanTable', 'cleanShelf', 'tamper', 'grinder', 'espressoMachine', 'kettle', 'blender', 'juicer', 'iceMachine', 'frontCounter')
          OR (item ->> 'label' = 'workCounter' AND (item ->> 'x')::numeric = 10.1)
        )
    ) || '[{"floor":"ground","x":2.7,"z":0.1,"width":0.707,"depth":0.779,"height":1.485,"elevation":0,"label":"dishwasher","kind":"wash"},{"floor":"ground","x":3.41,"z":0.1,"width":0.72,"depth":0.7,"height":0.9,"elevation":0,"label":"cleanTable","kind":"wash"},{"floor":"ground","x":3.41,"z":0.1,"width":0.72,"depth":0.4,"height":0.8,"elevation":1.5,"label":"cleanShelf","kind":"wash"},{"floor":"ground","x":10.1,"z":2.3,"width":1.2,"depth":0.6,"height":0.8,"elevation":0,"label":"undercounterFridge","kind":"cold"},{"floor":"ground","x":12.7,"z":2.3,"width":1.2,"depth":0.6,"height":0.8,"elevation":0,"label":"undercounterFreezer","kind":"cold"},{"floor":"ground","x":10.1,"z":2.1,"width":1.2,"depth":0.2,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":11.3,"z":2.1,"width":1.4,"depth":0.8,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":12.7,"z":2.1,"width":1.2,"depth":0.2,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":10.12,"z":2.2,"width":0.233,"depth":0.3646,"height":0.14,"elevation":0.8,"label":"tamper","kind":"equipment"},{"floor":"ground","x":10.12,"z":2.2,"width":0.234,"depth":0.338,"height":0.636,"elevation":0.94,"label":"grinder","kind":"equipment"},{"floor":"ground","x":10.4,"z":2.3,"width":0.192,"depth":0.227,"height":0.23,"elevation":0.8,"label":"portafilterCleaner","kind":"equipment"},{"floor":"ground","x":10.68,"z":2.2,"width":0.758,"depth":0.576,"height":0.437,"elevation":0.8,"label":"espressoMachine","kind":"equipment"},{"floor":"ground","x":12.25,"z":2.4,"width":0.12,"depth":0.168,"height":0.286,"elevation":0.8,"label":"waterFont","kind":"equipment"},{"floor":"ground","x":12.42,"z":2.3,"width":0.28,"depth":0.17,"height":0.196,"elevation":0.8,"label":"kettle","kind":"equipment"},{"floor":"ground","x":12.74,"z":2.2,"width":0.216,"depth":0.272,"height":0.457,"elevation":0.8,"label":"blender","kind":"equipment"},{"floor":"ground","x":13,"z":2.2,"width":0.18,"depth":0.24,"height":0.52,"elevation":0.8,"label":"juicer","kind":"equipment"},{"floor":"ground","x":13.25,"z":2.15,"width":0.35,"depth":0.585,"height":0.815,"elevation":0.8,"label":"iceMachine","kind":"equipment"},{"floor":"ground","x":11.6,"z":4.1,"width":2.5,"depth":0.45,"height":0.8,"elevation":0,"label":"workCounter","kind":"bar"},{"floor":"ground","x":11.6,"z":4.55,"width":2.5,"depth":0.25,"height":1.1,"elevation":0,"label":"frontCounter","kind":"bar"},{"floor":"ground","x":14.1,"z":4.1,"width":1.65,"depth":0.7,"height":1.1,"elevation":0,"label":"frontCounter","kind":"bar"},{"floor":"ground","x":11.65,"z":4.15,"width":0.34,"depth":0.3,"height":0.61,"elevation":0.8,"label":"cupSealer","kind":"equipment","facing":"back"},{"floor":"ground","x":12.15,"z":4.15,"width":0.14,"depth":0.26,"height":0.52,"elevation":0.8,"label":"drinkMixer","kind":"equipment","facing":"back"},{"floor":"ground","x":12.45,"z":4.2,"width":0.157,"depth":0.132,"height":0.165,"elevation":0.8,"label":"matchaMaker","kind":"equipment","facing":"back"},{"floor":"ground","x":12.9,"z":4.13,"width":0.25,"depth":0.38,"height":0.41,"elevation":0.8,"label":"fructoseDispenser","kind":"equipment","facing":"back"},{"floor":"ground","x":11.35,"z":4.15,"width":0.127,"depth":0.129,"height":0.129,"elevation":0.9,"label":"receiptPrinter","kind":"equipment","facing":"back"}]'::jsonb
  ),
  "updated_at" = now()
WHERE "organization_id" = (SELECT "id" FROM "organization" WHERE "slug" = 'biru')
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements("data" -> 'items') AS item
    WHERE item ->> 'label' = 'undercounterFridge'
  );
