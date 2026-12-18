// PR 描述「唯讀檢查 2」的同一段 SQL：用工作站解析的印表機與用舊欄位解析的不同、沒掛工作站的工作單印表機、掛了多台印表機的工作站
export const KITCHEN_STATION_ROUTING_MISMATCHES = `
WITH RECURSIVE chain AS (
  SELECT i.id AS menu_item_id, m.organization_id, i.menu_id, 0 AS depth,
         i.order_ticket_printer_id AS printer_target, i.kitchen_station_id AS station_target,
         i.menu_section_id AS section_id
  FROM menu_item i JOIN menu m ON m.id = i.menu_id
  UNION ALL
  SELECT c.menu_item_id, c.organization_id, c.menu_id, c.depth + 1,
         s.order_ticket_printer_id, s.kitchen_station_id, s.parent_section_id
  FROM chain c JOIN menu_section s ON s.id = c.section_id AND s.menu_id = c.menu_id
  WHERE c.depth < 100
),
fallback AS (
  SELECT DISTINCT ON (organization_id) organization_id, id
  FROM printer WHERE purpose = 'orderTicket'
  ORDER BY organization_id, is_default DESC, created_at, id
),
routed AS (
  SELECT i.id AS menu_item_id,
    COALESCE((
      SELECT p.id FROM chain c
      JOIN printer p ON p.id = c.printer_target
        AND p.organization_id = c.organization_id AND p.purpose = 'orderTicket'
      WHERE c.menu_item_id = i.id
      ORDER BY c.depth LIMIT 1
    ), f.id) AS by_printer,
    COALESCE((
      SELECT p.id FROM chain c
      JOIN printer p ON p.kitchen_station_id = c.station_target
        AND p.organization_id = c.organization_id AND p.purpose = 'orderTicket'
      WHERE c.menu_item_id = i.id
      ORDER BY c.depth, p.is_default DESC, p.created_at, p.id LIMIT 1
    ), f.id) AS by_station
  FROM menu_item i
  JOIN menu m ON m.id = i.menu_id
  LEFT JOIN fallback f ON f.organization_id = m.organization_id
)
SELECT * FROM routed WHERE by_printer IS DISTINCT FROM by_station
UNION ALL
SELECT p.id, 'printer without station', NULL FROM printer p
LEFT JOIN kitchen_station s ON s.id = p.kitchen_station_id AND s.organization_id = p.organization_id
WHERE p.purpose = 'orderTicket' AND s.id IS NULL
UNION ALL
SELECT kitchen_station_id, 'station with ' || count(*) || ' printers', NULL FROM printer
WHERE kitchen_station_id IS NOT NULL GROUP BY kitchen_station_id HAVING count(*) > 1
`;
