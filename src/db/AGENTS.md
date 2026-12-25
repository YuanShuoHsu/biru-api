# 資料庫 Schema（Database Schema）

Schema 檔在 `src/db/schema/`，由 `index.ts` 重新 export：

- `users.ts` — `user`、`session`、`account`、`verification`、`twoFactor`、`passkey`（由 better-auth 管理）
- `organizations.ts` — `organization`、`organizationSlugHistory`、`organizationQrSecret`、`organizationOperatingType`、`organizationSpecialHours`、`team`、`teamMember`、`member`、`invitation`
  — 不能公開的門市資料要放在以 `organization_id` 為 key 的獨立資料表，絕不放在 `organization` 上：匿名的門市列表與查詢（`GET /api/organizations`、`/api/organizations/:slug`）會回傳整列。`organizationOperatingType` 存直營／加盟分類，只有平台管理員能透過 API 讀取與設定（其變更仍會記進該門市自己的異動紀錄）；沒有這列資料的門市為 `unclassified`
- `menus.ts` — 門市層級的 `menu`、`menuSection`、`menuItem`、`offer`、`modifier`；內容在 `catalog.ts`
- `catalog.ts` — `catalogSection`、`catalogItem`、`catalogItemAddOn`、`catalogItemComboGroup`、`catalogItemComboChoice`（套餐）、`catalogModifierGroup`、`catalogModifier`、`catalogItemModifierGroup`、`catalogItemExcludedModifier`、`catalogModifierRule`、`catalogMedia`（封面 `image` 之後的輪播內容，屬於一個品項或一個客製選項；有它時封面必填，由 `replaceMedia` 檢查。`type` 為 `video`／`model` 時檔案在 `url`，`image` 是預覽圖，`src/images/AGENTS.md`）（品牌目錄，`docs/menu-catalog.md`）
- `orders.ts` — `order`（`own_cup_discount`：用付費預購券時自備杯折的 5 元，已含在 `discount` 內；`coupon_id`：訂單使用的優惠券，不論之後它的代碼改成什麼；比對優惠券用它，不要用 `discount_code`；`tablet_device_id`：從哪台店內平板下單，平板撤銷後仍保留；`staff_employee_id`：員工在自己門市有排班當天的訂單，折 85 折（含在 `discount` 內），不累積點數也不進排行榜，免費額度的份數見 `staff-meals.ts`；`unattended_notified_at`：沒人看單已推播，從 `fired_at` 起算；`fire_at`：付款時排定、之後不變的開始製作時間，預約單為取餐時間減去含排隊的預估製作分鐘數且至少提前自取前置時間，付款時已過就立即開火；`fired_at`：實際開始製作，由 `OrderFiringService` 每 30 秒與製作畫面讀取時寫入，`fire_at` 為 null 的製作中訂單視為已到時間，製作畫面與公開取餐看板只列已開始製作的製作中訂單）、`orderItem`
- `coupons.ts` — `coupon`（`menu_item_ids`、`menu_section_ids`、`required_menu_section_ids` 存的都是目錄 id，不是門市上架列 id；`new_customer_only`：新客優惠，資格一律用 `findNewCustomerRefusal`（`src/coupons/new-customers.ts`）判斷，不要另寫；`free_drink`：單點的任一飲品免費一份，有溫度選項的品項就算飲品，只抵品項本體的價格）、`userCoupon`（`order_id`：使用它的訂單；`source_order_id`：滿額券是哪筆達標訂單換來的，每筆每券限一張。訂單退款後實付低於門檻、或現金單退回待付款時，由 `CouponsService.revokeUnearnedSpendCoupons` 在同一個 transaction 刪掉沒用過的，已用掉的不追回；`source_prepaid_ticket_id`：用付費預購券時自備杯、當單折不掉的 5 元，每杯一張，券退回時刪掉沒用過的；`source` 為 `customerReward` 的是排行榜或里程碑獎勵；`member_tier`：升到這一級送的升級禮，由 `src/member-tiers/member-tier-gifts.ts` 在評定的 transaction 內發放與收回；`revoked_at`：發它的條件已不成立但券已用掉，用它的訂單取消時不還給會員。獎勵券一律用 `revokeRewardCoupons`（`src/coupons/reward-coupons.ts`）收回，不要另寫）。`issue_trigger` 為 `ownCup`、`memberTier` 的券由系統以 `ensureSystemCoupon` 建立，後台不能建立或修改
- `customer-serials.ts` — `customerSerial`（第幾位顧客，`organization_id` 為 null 是全品牌；`user_id` 為 null 是空出來的號碼，由下一位新顧客補上，所以不要刪列。發號與收回一律用 `syncCustomerSerials`（`src/customer-serials/customer-serials.ts`），在會改變「已取餐」的 transaction 最後呼叫）、`customerMilestone`（第 1、10、100…位的得主與得獎訂單；`revoked_at` 有值是全額退款後收回，號碼已讓給下一位）
- `leaderboards.ts` — `leaderboardSettlement`（每月 1 日結算上個月的一個榜，`organization_id` 為 null 是全品牌）、`leaderboardSnapshot`（結算當下的名次與數字，之後的退款不改；`user_id` 為 null 是會員已刪除帳號，名次保留）。已結算的月份由 `LeaderboardsService` 讀快照，其他期間即時計算；`game` 榜從 `gameRun` 算，不發獎勵（`REWARD_BOARDS`）
- `game-runs.ts` — `gameRun`（會員每玩一局一列；`submitted_at` 為 null 是還沒送出成績，開局 1 小時後失效、每天清除）
- `customer-rewards.ts` — `customerRewardSetting`（一間門市一列，全品牌那列的 id 是 `brand`；沒有列就是預設值）、`customerReward`（月榜前 `max_rank` 名或某個里程碑給什麼：點數或優惠券）、`customerRewardGrant`（得獎當下在結算或發號的 transaction 內照設定記下，之後改設定不影響；真正發放由 `CustomerRewardsService` 在另一個 transaction 做，`issued_at` 為 null 是還沒發，優惠券停用、過期或發完時先留著，之後再試。里程碑因全額退款收回時，由同一個 service 收回點數與沒用過的優惠券並填 `revoked_at`）
- `prepaid-plans.ts` — `prepaidPlan`（賣出後只能停售不能刪除；`catalog_item_id` 建立後不能改）、`prepaidPurchase`（購買預購券的訂單，`order.prepaid_plan_id` 有值就是這種訂單：付款後直接 `OrderDelivered`，不進製作與看板、不動庫存、不算賣出餐點，也不能走一般退款，只有綠界發行不出券時例外：`refund_id` 記那筆退刷，有值就不再送出發行；`gift_quantity` 是下單當下的贈送張數；`issued_at` 為 null 表示綠界還沒發行完，由 `PrepaidTicketIssueService` 送出與查詢）、`prepaidTicket`（`paid` 有綠界的 `ticket_no` 與核銷代碼 `write_off_no`，後者絕不回傳；`gift` 與 `replacement` 只存在這張表。`redemption_item_id`：下單時就保留給這筆用券的品項（`order_item.prepaid_unit_price` 有值，`unit_price` 只剩加價），`status` 仍為 `unused`；餐點可取後由 `PrepaidTicketRedemptionService` 向綠界核銷並填 `redeemed_at`，失敗每 5 分鐘重試，不擋出餐。訂單取消或退款時由 `releasePrepaidTickets` 在同一個 transaction 歸還：送出過核銷（`redeem_requested_at`）的付費券只記 `reversal_requested_at`，再由同一個 service 向綠界取消，綠界只收當天的取消，隔天起改補一張 `replacement`；只退部分份數時先還贈送的券。`refund_id`：退券由 `PrepaidTicketRefundService` 處理，一次退掉這筆購買所有沒用、沒被保留的付費券，有值就不能再兌換，沒退成而刪除退款時自動恢復。先逐張送綠界退券（`refund_requested_at`；結果不明的每 5 分鐘重試），全部有結果才算出 `refund.amount`、把沒用的贈送券改成 `invalid`，再接一般退款的發票、點數與通知。`refund.channel` 為 `manual` 表示款項已在店家手上（保管期已過或補發的券），要由店家自行退。直接在綠界後台退的券也會補登退款）
- `promotions.ts` — `promotion`（自動套用、不用領取的品項折扣；`catalog_item_ids`、`catalog_section_ids` 存目錄 id，分類含下層；`available_hours` 與 `offer.available_hours` 同格式。套用時的快照寫在 `order_item.promotions`，所以用過的促銷仍可刪除）
- `points.ts` — `pointTransaction`、`pointSetting`（全品牌唯一一列，只有每點會計價值可設定；比例固定為 `AMOUNT_PER_POINT`（每 50 元 1 點），在付款時快照到 `order.amount_per_point`，它的 `amount_per_point`／`points_enabled_at` 只用於沒有快照的舊訂單判斷是否入點與比例）、`pointAllocation`（每次扣減某批點數的 `remainingPoints` 就一列：該批點數、發放門市與消耗它的交易）
- `member-tiers.ts` — `memberTierStatus`（沒有列即 `starter`；`retention_reminded_at`：這個資格期間已寄保級提醒，換級與續期時清回 null）、`memberTierHistory`（`notified_at`：已寄升降級通知；評定在付款與退款的 transaction 內，所以寄信一律由 `MemberTierNotificationsService` 在 commit 後讀這個欄位補寄，24 小時內寄不出就放棄）；等級與門檻寫死在 `src/member-tiers/member-tiers.ts`，以最近 12 個月賺到的點數（`earn` 加 `revoke`）評定
- `attendance.ts` — `attendanceEmployee`、`attendanceShift`、`attendanceShiftDraft`（尚未發布的班：不算工時、薪資與人力，員工看不到；發布時走 `createShifts` 的完整檢查並刪掉草稿，缺人的草稿改成空班）、`attendanceOpenShift`（開放認領的空班：`shift_id` 為 null 是發布時缺人的時段，有值是員工讓出的班；不刪除，`status` 改成 `filled` 或 `closed`）、`attendanceEvent`、`attendanceRequest`（`revocation_status`：主管提出撤銷已核准的加班；`pending` 時 `status` 仍是 `approved`，員工同意才變 `cancelled`，沒回覆就照原本的加班；`counterpart_*`：換班的對象與對方要換過來的班，時段是申請當下的快照，主管改過班就不能再核准；`open_shift_id`：讓班核准後開出的空班，或認領的空班）、`attendanceLeaveType`、`attendanceLeaveCase`、`attendanceAudit`、`attendanceAvailability`、`attendanceAvailabilityException`、`attendanceHealthCheck`、`attendanceHygieneTraining`、設定與模板
- `payroll.ts` — `payrollRuleSet`、`payrollTerms`、`payrollStatement`、`payrollEarningType`、`payrollEarning`、`payrollWithholdingUnit`、`payrollTaxIdentity`、`payrollCertificateRequest`
- `banners.ts` — `banner`
- `invoices.ts` — `invoice`（`merchant_id`：開立這張發票的門市特店，null 是綠界測試特店；查詢、作廢、折讓、列印與對帳都要用 `EcpayInvoiceMerchantService.get` 以它查回金鑰，不能用門市現在的設定；`deemed_sale_amount` 有值即員工免費餐點視為銷售、以門市自己為買受人的發票，和給客人的發票各自最多一張有效；查訂單的發票一律用 `toActiveInvoice`，直接查表時要排除它；退掉或取消時由 `EcpayStaffMealInvoiceService` 作廢或照剩下的份數重開）、`invoiceAllowance`、`invoicePrintJob`、`invoiceFilingReminder`（每間門市、每個 owner、每期一列＝已寄申報提醒；單數月 1～15 日每天補寄還沒有這列的人，寄信失敗會連同這列一起 rollback）、`invoiceReconciliation`（每間門市每期一列：和綠界發票清單核對的張數、金額與差異，每天重算本期與前一期並覆蓋；綠界查詢失敗時保留上一次的結果）
- `staff-meals.ts` — `staffMealSignature`（員工用免費額度點餐即對就食名單的電子簽章，每張訂單一列；內容雜湊的格式見 `recordStaffMeals`，改格式會讓舊簽章無法核對）。免費的份數在 `order_item` 自成一列：`staff_benefit` 有值，`staff_benefit_unit_price` 是每份時價，`unit_price` 只剩加價
- `refunds.ts` — `refund`（`reason_code` 為 `customerSelfCancelled`：下單者在開始製作前自行取消預約自取，只由取消端點寫入；結果不明而對帳確認沒退成時會再退一次，不會刪掉紀錄讓訂單恢復製作）
- `order-detail-prints.ts` — `orderDetailPrintJob`（客人要才印的消費明細，和發票共用發票印表機；排隊 5 分鐘沒印就取消）
- `qr-card-prints.ts` — `qrCardPrintJob`（內用桌卡、現場外帶、貓速通與候位的 58×90 mm QR 小單，一張一列，和發票共用發票印表機；`lang` 是按下列印時的語系，內容在印表機來拉時才產生；排隊 30 分鐘沒印就取消）
- `manual-prints.ts` — `manualPrintJob`（店員手動輸入的純文字便條，和發票共用發票印表機；一張工作印 `copies` 份，排隊 5 分鐘沒印就取消）
- `ecpay-merchants.ts` — `organizationInvoiceSetting`（統編、稅籍日期與現在用哪個發票特店）、`organizationPaymentMerchant`（門市現在用哪個金流特店）、`ecpayPaymentMerchant` 與 `ecpayInvoiceMerchant`（每個金流、發票特店編號一份金鑰，多間門市可以共用；門市換掉或移除特店時不刪，之前收的款要靠它驗通知與退款，開過的發票要靠它作廢與折讓；金流的 `encrypted_credit_check_code` 選填，沒填就不查信用卡關帳狀態）：`HashKey`／`HashIV` 與商家檢查碼以 `encryptField(…, 'ecpayMerchant')` 加密，只有平台管理員能寫入，API 絕不回傳
- `ecpay-payment-attempts.ts`、`ecpay-callback-logs.ts` — `ecpayPaymentAttempt`（付款後帶有 ECPay 的 `charge_fee`；`merchant_id`：收這筆款的門市特店，null 是環境變數的品牌特店。通知驗簽、查詢與退款都要用 `EcpayPaymentMerchantService` 以它查回金鑰，不能用門市現在的設定）、`ecpayCallbackLog`
- `inventory.ts` — `supplier`（`uniform_invoice`：會開統一發票給門市，見 `src/reports/AGENTS.md`）、`ingredient`（`piece_weight`、`piece_unit_text`：每個約重（g）與個數單位，只用來在食譜顯示約略個數，不參與庫存與成本）、`ingredientPriceHistory`（報價的每基本單位價格或供應商改變時才記一筆，由 `IngredientPriceHistoryService.record` 判斷）、`inventoryReceipt`、`inventoryTransaction`（有 `receipt_id`：在那張進貨單收到的貨）、`inventoryLot`、`inventoryLotAllocation`（見 `src/inventory/AGENTS.md`）、`recipe`、`recipeIngredient`、`takeawayPackaging`（非內用飲品依供應溫度、`cup_size` 與 `cup_seal` 消耗的杯子與杯蓋或封膜配方；見 `src/inventory/AGENTS.md`）
- `waitlist.ts` — `waitlistTicket`；自取與候位的時間、人數分組規則是全品牌常數（`src/common/constants/pickup.ts`、`src/waitlist/waitlist-rules.ts`），不要加回門市欄位（#842）；過號報到會改變排隊位置（#745），排隊順序一律用 `queueOrder`（`src/waitlist/waitlist.service.ts`），不要直接比 `createdAt`
- `dining-tables.ts` — `diningTable`（哪些桌號存在、各坐幾人的唯一來源，桌號不一定連續，一律用 `findTableNumbers`（`src/dining-tables/table-numbers.ts`）讀；`organization.dine_in_table_count` 只剩給舊畫面看的最大桌號，由 `DiningTablesService` 同步，不要再讀它，兩個前端上線後刪除，見 #66）、`diningTableCombination`（`table_numbers` 由小到大存，可以併在一起坐的桌號）
- `reservations.ts` — `reservation`（`user_id` 必填；`ended_at` 是取消或標記未到的時間）、`reservationTable`（訂位占用的桌與時段，併桌有多列；`status` 由複合外鍵的 `ON UPDATE CASCADE` 跟著 `reservation` 走，不要自己更新；migration 裡手寫的 `reservation_table_no_overlap` 只擋 `booked`／`seated` 的重疊）、`reservationPrintJob`（預約小單，和發票共用發票印表機）
- `printers.ts` — `printer`（`purpose` 目前只有發票，`name`、`is_default`、`kitchen_station_id` 留給 #696 的標籤印表機；`offline_notified_at`：這次離線已推播，之後有輪詢就清回 null）
- `kitchen-stations.ts` — `kitchenStation`（`menu_section`／`menu_item` 的 `kitchen_station_id` 指向它，刪除時設為 null，還原時由 `src/deleted-records/set-null-references.ts` 接回仍為 null 的列，`supplier` 與 `menuItem` 亦同）：製作畫面依品項的工作站分流，品項沒設就沿分類往上找，都沒有則每個工作站都列；訂單不印工作單，製作只看螢幕（#695）
- `push.ts` — `pushSubscription`（以 endpoint 唯一）、`pushSubscriptionTarget`（一個訂閱可綁多個訂單與候位號碼牌）
- `cash-devices.ts` — `cashDevice`、`cashDeviceEvent`（`(device_id, idempotency_key)` unique；重試的寫入必須沿用它的 key）
- `equipment.ts` — `equipment`、`equipmentMaintenanceTask`（`interval_days`：保養週期天數）、`equipmentMaintenanceLog`（`performed_by`：完成保養的人）
- `operating-costs.ts` — `operatingCost`（`(organization_id, category, effective_from)` unique，`input_tax_deductible`；見 `src/reports/AGENTS.md`）
- `checklists.ts` — `checklistTemplate`、`checklistTemplateItem`、`checklistRun`（`started_at` 為 null 即沒有人填過：由 `ChecklistRemindersService` 在提醒時或營業日結束後建立，當天第一次填寫時才寫入並換成範本現況；`reminded_at`：這份已提醒過）、`checklistRunItem`、`checklistSetting`
- `store-layout.ts` — `storeLayout`
- `tablets.ts` — `tabletDevice`（`credential_hash`：裝置憑證的 SHA-256，撤銷後為 null）、`tabletPairing`（綁定代碼與輪詢密鑰的 SHA-256，10 分鐘到期，不留存到 `deleted_record`）
  — 自己發出的高熵隨機憑證只存 SHA-256，以雜湊直接查 unique 欄位（同 better-auth `one-time-token` 的 `storeToken: "hashed"`）；`isSameToken`（`src/orders/order-qr-token.ts`）只用於 HMAC 簽章與已取出那一列的密鑰。低熵代碼（綁定代碼、OTP）另需到期與限流
- `member-barcodes.ts` — `memberBarcode`（`code`：條碼內的隨機代碼，重設時換掉，舊條碼就失效）、`memberBarcodeRedemption`（以條碼的 `nonce` 為主鍵，同一組只能核銷一次；保存 12 個月）、`tabletMemberGrant`（平板代會員下單的授權：`cart_hash` 綁住核銷時的購物車，10 分鐘到期、`used_at` 有值即用過，到期後刪除）、`tabletMemberApproval`（平板等會員在手機上核准的購物車：QR code 內容只存 SHA-256，5 分鐘到期，核准後 `member_grant_id` 指向發出的授權）
- `audit.ts` — `auditLog`；`deleted-records.ts` — `deletedRecord`；`donate-codes.ts` — `donateCode`（最後一次成功抓到的捐贈碼清單，開機時先載入）
  — 回應中標示操作者（建立、填寫、作廢、退款的人）時，姓名與 email 一起給，命名照 `actorName`／`actorEmail`（例如 `operatorName`／`operatorEmail`）：姓名不唯一，email 才分得出是誰
- `quant.ts` — `quantBot` 與其他 `quant*` 資料表
- `enums.ts` — 共用的 pgEnum（`genders`、`languages`、`restrictedDiet`、供應溫度、甜度、辣度、`cupSize`、`cupSeal` 與 `staffBenefit`），以及 `LocalizedText`、`DEFAULT_LANGUAGE`
- `columns.helpers.ts` — 共用的欄位 builder。其 `timestamps` 是**不帶**時區的 `timestamp`；出勤與薪資資料表改用 `withTimezone: true`，所以不要把它們換成這個 helper。

Postgres `integer` 欄位的 DTO 上限，必須替會累加到儲存值上的程式碼留空間：新列會以最大 `sortOrder` + 1 附加在後，或以 0 插在最前並讓既有每一列 +1，而 `reorderSortOrders`（`src/common/utils/sort-order.ts`）會往上重新編號，所以這類欄位的上限要設在合理的範圍（例如 `@Max(9999)`），絕不設成 2147483647，否則溢位的 500 只會延到下一次新增。

每個業務資料表都有 `record_deleted_row` BEFORE DELETE trigger，把該列複製到 `deleted_record`（連帶刪除的子列會落在同一個 `batch_id`，也就是同一個 transaction）。這個 trigger 是在 `0190` 掛到當時已存在的資料表上，所以**新資料表需要在建立它的 migration 裡自己寫 `CREATE TRIGGER`**，除非它屬於 `UNTRACKED_TABLES`（`src/deleted-records/deleted-record-tables.ts`，與 migration 保持一致）。`two_factor` 只有隨帳號一起刪除時才留存：停用或重設兩步驟驗證時不多留一份金鑰與備用碼。app 啟動時會對缺少 trigger 的資料表記錄警告。這些列 30 天後清除；根資料表在 `RESTORABLE_TABLES` 中的 batch，可由平台管理員還原，或由角色擁有該資料表 `RESTORE_PERMISSIONS` 動作的門市成員還原（還原 owner 成員或邀請需要 `owner`）。排程的保存期限清除必須在其 transaction 內執行 `set_config('app.skip_deleted_record', 'on', true)`，讓過期不被當成刪除擷取（見 `TasksService.purge`）；絕不在連線池上用 session 層級的 `SET`。

每張資料表都以 `pgTable(...).enableRLS()` 定義且不加 policy（#996）：後端以資料表擁有者直連，不受 RLS 限制；Supabase 的 `anon`、`authenticated`、`service_role` 在 `0356` 收回 `public` 的權限，之後建立的物件預設也不給。新資料表一律加 `.enableRLS()`，app 啟動時會對 `public` 中沒開 RLS 的資料表記錄警告（`RowLevelSecurityCheckService`）。不要用 `FORCE ROW LEVEL SECURITY`，也不要再 grant 給這三個角色。`public` 的函式要 `SET search_path = ''`，函式內的物件寫完整的 schema 名稱（`0357`）。

## Migration 撞號（Renumbering Migrations）

兩支 PR 都帶 migration 時，先 merge 的不用動，另一支在自己的分支執行：

```bash
git fetch origin develop && git merge --no-commit origin/develop
node scripts/renumber-migrations.ts
```

腳本把本分支的 migration 接到 develop 最後一個之後（檔名、`_journal.json`、snapshot，以及本分支檔案引用的檔名），SQL 與 develop 既有的 migration 都不動。接著解掉它列出的其他衝突、跑檢查後 commit，並更新 PR 描述裡的編號。兩邊改到同一個欄位或索引時，它會停下來而不改檔案：這時 `drizzle/` 採 develop 的版本，重新 `drizzle-kit generate`，再補回手寫的 SQL。不要只改檔名：`when` 不比前一個大的 migration，會被 `drizzle-kit migrate` 跳過而沒有任何訊息。
