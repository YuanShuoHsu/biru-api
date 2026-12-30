# 外送平台（Delivery Platforms）

Uber Eats 與 foodpanda 的訂單直接成為 Biru 訂單，菜單、售完與營業時間由 Biru 送到平台（#709），預設關閉。

## 開關

- 平台金鑰：Uber Eats 與 foodpanda 各一組環境變數（`src/common/AGENTS.md`），整組沒設就是關閉：webhook 回 404、`GET /api/organizations/:organizationId/delivery-platforms` 不列出、不送任何請求。判斷一律用 `DeliveryPlatformsService.availablePlatforms()` 或 adapter 的 `isAvailable`
- 每間門市的 `delivery_platform_store`：平台管理員填平台的門市編號並開 `is_enabled` 才收單、同步菜單，預設關閉
- 客人的結帳不能出現平台的付款方式：客人端的 DTO 與列表用 `CHECKOUT_PAYMENT_METHODS`，不要用 `paymentMethodEnum.enumValues`

## 訂單

- 兩個 adapter（`uber-eats.service.ts`、`foodpanda.service.ts`）把平台的訂單轉成 `DeliveryPlatformOrder`，由 `DeliveryOrdersService.receive` 建立。只為這兩個平台設計
- 重送靠 `delivery_order` 的（平台、平台訂單編號）唯一鍵擋掉；Uber Eats 處理完才回 200，失敗回 5xx 讓它重送
- 以 `pickup` 建立並直接是已付款的 `OrderProcessing`；`order_number` 是 `UE-`／`FP-` 加平台單號，外送員只知道那個號碼
- 金額以平台為準（`applyPlatformPrices`），不套店內促銷、優惠券與點數。`discount` 只放門市自己出的折扣，所以 `total` 就是[要開給客人的發票金額](https://www.uber.com/zh-TW/blog/restaurant-partner-onshoring-gui-faq)
- 品項與選項用 `delivery-platform-codes.ts` 的代碼對應，同步到平台的菜單也必須用它
- Uber Eats 由 Biru 接單，售完或份數不足就婉拒；foodpanda 採 indirect flow，店員已在平板接單，所以售完也照收
- 平台取消時走整筆退款（作廢發票、退回庫存），款項由平台退給客人
- 抽成由平台管理員填在 `delivery_platform_store.commission_rate`（占訂單金額的百分比，含稅），收單時抄一份到 `delivery_order`，損益兩平報表用它估算平台費用
- 可取餐時通知平台，沒送成功的每分鐘重送

## 菜單同步

- `DeliveryMenuSyncService` 在菜單變動（`MENU_UPDATED_EVENT`）與每 5 分鐘各比對一次，和 `menu_hash` 不同才重送整份；只有售完不同時，依 `sold_out_codes` 只更新受影響的品項。失敗的原因存在 `menu_sync_error`，下一輪自動再送。改了送出的格式不會改變 `menu_hash`，要在後台重新儲存門市設定才會重送
- `delivery-menu.ts` 把前台菜單轉成兩個平台共用的樹，再由 `uber-eats-menu.ts`、`foodpanda-catalog.ts` 轉成各自的格式。只列可外帶（`pickup`）的品項，價格用店內售價，不含自動促銷
- 平台表達不了的選項不列：自備杯、要先選別的選項的，以及互斥的後者；必選的因此湊不齊時整個品項不列，並寫進 log。只有某個溫度能選的選項放在該溫度底下，訂單回來時由 `liftTemperatureOptions` 移回品項
- 不在供應時段、必選的選項全都售完的品項也當作售完
- 特殊營業日、開幕前與停業由 `delivery-hours.ts` 算出和平常不同的日子（往後 60 天）：Uber Eats 送 holiday hours，foodpanda 沒有這種寫法，改把每週時段切開

## 還沒在平台測試環境確認

`funding_source` 的值、各品項金額是否含選項、foodpanda 的 `unitPrice` 是否含稅，以及品項層級的折扣是否已含在訂單層級的 `discounts`。

菜單的部分：Uber Eats 應用程式要有 `eats.store` 權限（少了它連訂單的 token 都拿不到）；取消特殊營業日後，再送一次沒有那天的 holiday hours 會不會恢復平常時段；選項巢狀三層、溫度與甜度當成必選選項能不能正常顯示；foodpanda 目錄匯入是非同步的，匯入失敗目前看不到，匯入會不會把售完重設也不確定；foodpanda 只送外送菜單，沒有送自取菜單。
