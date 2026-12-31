# 報表（Reports）

## 損益兩平（Break-Even）

`GET /api/organizations/:slug/reports/break-even?month=&targetProfit=`（`BreakEvenReportService`，`operatingCost: ['read']`，只限 owner）以台灣的日曆月為單位。

- 固定成本是 `operating_cost` 列：每個類別取 `effective_from` 不晚於該月的最新一列，所以成本輸入一次就會延續；之後的一列設為 `0` 即結束。不要加每月一列的資料或開關。
- 人事成本是該月已發布的薪資單（`PersonnelCostReportService.monthCosts`），再加上該月每位沒有薪資單的員工，依班表與薪資條件算出的薪資單（`PayrollService.estimateSnapshots`，一個不寫入薪資單的唯讀 transaction）；算不出薪資單的員工計入 `unestimatedEmployees`。只有在沒有任何員工能算出成本時，才用 `personnel` 列這個手動估算。
- 營收含稅（計入的訂單減去已確認的退款，與銷售報表相同）；營業稅以 `BUSINESS_TAX_RATE`（5%，營業稅法 §10，`src/common/constants/business-tax.ts`）拆出。
- 成本扣除可扣抵的進項稅額，也就是門市取得統一發票的支出中的 5%：有 `input_tax_deductible` 的固定成本列（人事成本絕不算）、來自有 `uniform_invoice` 供應商的食材（`netUnitPriceSql`，也包括自製食材的原料），以及 ECPay 手續費。一筆成本是否有發票，記錄為該列或供應商上的事實，不從類別推斷。報表的 `businessTaxPayable` 是銷項稅額減去這些進項稅額，是依該月成本的估算；申報以實際的進項發票為準。
- 銷貨成本是標準成本：售出份數（`orderItemMovements`）× 每個品項、加購與客製選項以目前食材價格計算的配方成本，加上外帶杯的包材配方成本（算在那杯飲品上；開店前用菜單估的成本率不含包材，因為還不知道外帶比例），所以無限庫存的食材也會計入。不要改用批次進價（`inventory_transaction.unit_cost`）：損益兩平是依目前價格預估之後的銷售，批次進價反映的是過去的進貨，也不涵蓋無限庫存的食材。沒有配方的品項，或配方含未定價食材的品項，成本未知，會同時從成本與決定成本率的營收中排除；沒有配方的客製選項成本為 0。預購券由品牌販售，購買與退券不算任何門市的營收與手續費；兌換時以付費券的售價計入兌換的門市（`redeemedValueMovements`，贈送的券為 0）。用券兌換的份數（`order_item.prepaid_unit_price` 有值，含該列的加購）只列入當月的營收與銷貨成本，成本率與品項獲利報表都排除（`pricedAtSale`）。
- 金流手續費是 ECPay 回報的 `PaymentTypeChargeFee`（交易手續費 + 交易處理費），由 `recordPaymentResult` 從 ReturnURL 通知與對帳查詢存到已付款的 `ecpay_payment_attempt.charge_fee`；現金訂單成本為 0。沒有記錄手續費的 ECPay 訂單計入 `unknownFeeOrders`，不用猜的。外送平台的訂單沒有綠界手續費，改用收單時記下的抽成（`delivery_order.commission_rate`，當時沒填就用門市後來填的）乘上扣掉退款後的金額，也算進 `paymentFees`、另列在 `platformFees`；沒填抽成的同樣計入 `unknownFeeOrders`。這是依合約抽成的估算，平台的帳單才是準的。站內付 2.0 的付款結果記錄 `OrderInfo.ChargeFee`：2025/04/01 起它已是交易手續費 + 交易處理費的總額（[9058](https://developers.ecpay.com.tw/9058/)），不再加 `ProcessFee`。
- 銷貨成本率與手續費率取至今或至月底的 `RATE_WINDOW_DAYS`（90）天銷售，而不是只看當月，讓月初的數字保持穩定；在還沒有可計算成本的銷售前，成本率是該門市菜單品項的配方成本除以售價的平均（`costRateSource: 'menu'`），手續費率維持 null。
- 損益兩平 = 固定成本 ÷ ((1 − 成本率 − 手續費率) ÷ 1.05)，再除以該月依營業時間與特殊營業時間算出的營業天數（`OpeningCalendar.isOpenOn`）；固定成本為 0 時是 null，不是 0，否則看起來像已達標。`targetProfit` 是營所稅後的數字：加進固定成本前先以 `monthlyPreTaxProfitFor` 換算成稅前，`incomeTax` 把該月年化計算（`src/reports/income-tax.ts`，所得稅法 §5：12 萬免稅、20%、以超過部分的一半為上限），所以兩者都是年度稅額的估算。

## 員工伙食（Staff Meals）

`GET /api/organizations/:slug/reports/staff-meals?month=`（`StaffMealReportService`，`payslip: ['read']`）列出每位員工當月的免費份數與成本；`/pdf` 是就食名單（查核準則 §88 的簽名名單），`/export.csv` 供申報使用。

- 來源是 `staff_meal_signature`（電子簽章）對應訂單中有 `staff_benefit` 的列，依簽章時間歸月，扣掉已確認退款的份數；取消、未付款與全額退款的訂單不列。
- 成本與損益兩平同樣是目前食材價格的食譜成本，含包材與不加價的客製；加購與加價客製由員工付費，不計入。成本未知的份數列在 `unpricedServings`，不用猜的。
- 每人每月 3,000 元（`MONTHLY_STAFF_MEAL_LIMIT`）只用來標示 `nonDeductible` 與寄信提醒 owner（`StaffMealNotificationsService`，每天檢查當月，月初 7 天內補查上個月），不轉成薪資，也不擋點餐。85 折的員工折扣不計入。

## 發票期別（Invoice Period）

`GET /api/organizations/:slug/reports/invoices?period=`（`InvoicePeriodReportService`，`operatingCost: ['read']`）以雙月期彙總開立、作廢與折讓。

- 營業稅以統一編號申報，所以彙總 `organization_invoice_setting.tax_id` 相同的門市。統編由 owner 自己填，沒有驗證，所以只併入這位使用者也是 owner 的門市（平台管理員不限），否則填別店的統編就能看到別店的發票。沒填統編的門市只算自己。
- 進項發票清單（`reports/input-invoices`，`InputInvoiceReportService`，`purchasing: ['read']`）用同一組門市，依 `supplier_bill.filing_period` 歸期而不是發票日期：進項憑證可延後申報，以十年為限（[施行細則 §29](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340081&flno=29)）。只有 `input_tax_deductible` 的計入可扣抵稅額：發票沒有載明門市的統一編號就不能扣抵（營業稅法 §19、§33），所以門市登記統編前預設為否。
- 單數月的申報提醒（`InvoiceNotificationsService`）同樣一位 owner、一個統編寄一封。要不要寄看稅籍日期，不看 `closed_at`：寄到核備停業日所在的那一期，從復業日所在的那一期恢復，註銷稅籍日所在期的下一期起不寄；期內仍有開立、折讓或異常時一律寄（#45）。

## 各店比較（Store Sales）

`GET /api/organizations/:slug/reports/store-sales`（`StoreSalesReportService`，`revenue: ['read']`）只列呼叫者自己可以看營收的門市（平台管理員為全部），不是路由上的那一間。金額口徑與銷售報表共用 `storeOrderRows`／`storeItemRows`；品項依品牌目錄品項合併，因為每間門市的 `menu_item` 不同。

## 促銷成效與離峰時段（Promotions, Off-Peak Hours）

- `GET /api/organizations/:slug/reports/promotions`（`PromotionReportService`，`revenue: ['read']`）讀 `order_item.promotions` 快照，不從現在的促銷設定回推；份數與折扣用 `orderItemMovements`，退款在退款當期扣回。員工免費的品項不計，因為省下的不是促銷折掉的錢。
- `GET /api/organizations/:slug/reports/off-peak-hours`（`OffPeakHoursService`）看最近 `SAMPLE_WEEKS` 週的下單時間，因為促銷時段也看下單時間。`suggestedHours` 只是參考，不自動建立促銷；門檻在 `src/reports/off-peak-hours.ts`。
