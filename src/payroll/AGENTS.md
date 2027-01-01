# 薪資（Payroll）

## 薪資規則集（Payroll Rule Sets）

保險費率、投保級距與最低工資**不是**程式碼裡的常數。`payroll_rule_set` 每個生效期間（`effective_from`，`YYYY-MM`）一列，存費率、級距表、來源 URL 與 `rates_carried_from`。`PayrollService.snapshot` 取薪資單月份當時有效的那一列，所以重新試算舊月份一律用該月的費率；完全沒有對應列的月份會拋出 `payrollRuleSetMissing`。

`PayrollRulesService.ingest()` 從 `src/payroll/rule-source.ts` 列出的七個官方開放資料集更新規則集：勞保分級表（`6258`）、勞就保費率（`6259`）、職災保險投保薪資分級表（`170557`）、勞退月提繳分級表（`6274`）、健保投保金額分級表（`20251`）、最低工資（`6281`）與職災保險費率（`6262`），每一個都透過 `data.gov.tw/api/v2/rest/dataset/{id}` 找到，所以新的年度不用改程式。職災的行業別與通勤費率來自 `6262`，勞保與就保費率來自 `6259`（只寫入它標示的生效期間）；其他費率沿用前一期，因為它們是法定的（健保 5.17%、薪資 5% 就源扣繳），只會由公告變更。匯入的級距表若下限或上限往下移，或增加超過一倍，或勞就保費率變動超過一倍，就視為來源異動而拒絕，保留前一期的值。最低工資調降或增加超過一倍也不採用，平台管理員人工確認時同樣拒絕；人工確認的來源帶 `confirms`，在官方資料集有該期數值前都可更正，後面沿用同一筆確認的期別一起改。第一級低於該期每月最低工資的級距表由回應的 `outdatedGrades` 推導列出，不寫進 `unconfirmed`。扣繳門檻是「各類所得扣繳率標準」§13：應扣繳稅額不超過 NT$2,000，**不是**薪資門檻。2026-01 與 2027-01 的資料由 `0129`、`0363` 預先寫入，薪資所得扣繳稅額表（`withholdingTable`）沒有可匯入的資料集，每年要依財政部公告以 migration 更新 `year` 與金額；其餘由 `TasksService` 每天更新，也可由 `POST /api/payroll/rule-sets/ingest`（平台管理員）隨時觸發。

同一個工作與端點也會跑 `ingestHolidays`，從政府行政機關辦公日曆表（`14718`）重寫今年與之後年度的 `statutory_holiday`，並以 `holidayYears` 回傳寫入的年份、`missingHolidayYears` 回傳必要年度（今年，11 月起含明年）中這次沒寫入的。過去的年份只回補前一年：在它沒有資料時寫入一次，之後不再重寫；更早的年份從不抓取。`0164` 沒有預先寫入假日，所以在某一年寫入前，該年的排班與試算都會以 `holidayCalendarMissing` 失敗。每一年在各自的 advisory lock 下重寫，所以 cron 與手動執行永遠不會交錯。

最低工資來自資料集 `6281`。當它沒有該期可用的數字時（連不上、因調降或增加超過一倍而被拒絕，或低於一般勞工級距表的第一級，而分級表把第一級綁定每月最低工資），月薪數字取第一級，時薪沿用前一期。若因此改變了月薪數字，該期會得到 `unconfirmed: ['minimumHourlyWageCents']`，時薪制的試算會帶 `minimumWageUnconfirmed`，直到之後的匯入在 `6281` 找到數字，或平台管理員透過 `PATCH /api/payroll/rule-sets/:effectiveFrom` 設定公告值。

抓到每個資料集且沒有任何拒絕的匯入，會在最新一期蓋上 `checked_at`；缺少的資料集編號會寫進警告。試算若用的是最新的規則集，而它沒有在薪資月份開始當天或之後被檢查過，就會帶 `payrollRuleSetStale`：一月抓取失敗時不能默默用去年的級距表計算。部署 `checked_at` 後要跑一次匯入，否則所有試算都會被卡住。`dataIssues` 把沒通過的核對、待確認的最低工資、缺少的假日年度，以及今年（11 月起為明年）還沒更新的年度項目列進全平台每日總覽。就保上限與健保費率、平均眷口數沒有可匯入的資料集：依官方公告確認後，即使數值不變，也要以 migration 把 `rules.confirmedYears` 對應的項目設成該年，提醒才會停止。健保分級表的資料集比公告晚上架，可在同一支 migration 照公告先寫入，只改第一級仍低於最低工資的舊表，不蓋掉已匯入的。

勞保有兩張級距表：`laborGrades`（一般勞工）與 `partTimeLaborGrades`（部分工時勞工，下限 NT$11,100），由 `insurance.laborLadder` 選擇，儲存薪資條件時推導出來（`deriveInsurance`）：除非已知員工在條件的 `effectiveFrom` 是全職（見 `src/attendance/AGENTS.md`「Weekly Hours」），否則為 `partTime`。條件帶 `partTime`、但員工在期初已知為全職的試算，會帶 `partTimeLadderRequiresPartTime`。就保從 2027-01 起上限另訂（`employmentInsuredWageCap`）：投保薪資由 `employmentBasis` 從勞保與職災級距推導，不另外儲存。就保的 65 歲上限也從 2027-01 起取消（`employmentInsurableAge`），之前的月份與勞保仍以 65 歲為限。健保沒有部分工時級距表，下限維持分級表第一級。

員工儲存的 `laborBasis`／`healthBasis` 若不是該月級距表中的級距（每年一月最低工資調整下限時都會發生），試算會帶 `insuranceBasisOutdated` 阻擋，而不是用過時的級距計算。
