# 外送平台（Delivery Platforms）

Uber Eats 與 foodpanda 的訂單直接成為 Biru 訂單（#709），預設關閉。

## 開關

- 平台金鑰：Uber Eats 與 foodpanda 各一組環境變數（`src/common/AGENTS.md`），整組沒設就是關閉：webhook 回 404、`GET /api/organizations/:organizationId/delivery-platforms` 不列出、不送任何請求。判斷一律用 `DeliveryPlatformsService.availablePlatforms()` 或 adapter 的 `isAvailable`
- 每間門市的 `delivery_platform_store`：平台管理員填平台的門市編號並開 `is_enabled` 才收單，預設關閉
- 客人的結帳不能出現平台的付款方式：客人端的 DTO 與列表用 `CHECKOUT_PAYMENT_METHODS`，不要用 `paymentMethodEnum.enumValues`

## 訂單

- 兩個 adapter（`uber-eats.service.ts`、`foodpanda.service.ts`）把平台的訂單轉成 `DeliveryPlatformOrder`，由 `DeliveryOrdersService.receive` 建立。只為這兩個平台設計
- 重送靠 `delivery_order` 的（平台、平台訂單編號）唯一鍵擋掉；Uber Eats 處理完才回 200，失敗回 5xx 讓它重送
- 以 `pickup` 建立並直接是已付款的 `OrderProcessing`；`order_number` 是 `UE-`／`FP-` 加平台單號，外送員只知道那個號碼
- 金額以平台為準（`applyPlatformPrices`），不套店內促銷、優惠券與點數。`discount` 只放門市自己出的折扣，所以 `total` 就是[要開給客人的發票金額](https://www.uber.com/zh-TW/blog/restaurant-partner-onshoring-gui-faq)
- 品項與選項用 `delivery-platform-codes.ts` 的代碼對應，同步到平台的菜單也必須用它
- Uber Eats 由 Biru 接單，售完或份數不足就婉拒；foodpanda 採 indirect flow，店員已在平板接單，所以售完也照收
- 平台取消時走整筆退款（作廢發票、退回庫存），款項由平台退給客人
- 可取餐時通知平台，沒送成功的每分鐘重送

## 還沒在平台測試環境確認

`funding_source` 的值、各品項金額是否含選項、foodpanda 的 `unitPrice` 是否含稅，以及品項層級的折扣是否已含在訂單層級的 `discounts`。
