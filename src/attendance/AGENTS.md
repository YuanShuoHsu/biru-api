# 出勤（Attendance）

## 換班、讓班與認領（Shift Changes）

三種申請都存在 `attendance_request`（`kind` 為 `swap`、`release`、`claim`），由 `AttendanceShiftChangesService` 建立，核准走既有的 `review`，規則在 `shift-changes.ts`。

- 換班先等對方同意（`counterpartPending`），再由主管核准（`pending`）；讓班核准後開出一筆 `attendance_open_shift`，有人認領並核准前，那個班仍由原本的員工負責。
- 改人一律走 `reassignShiftsIn` 或 `createTakenShiftIn`，兩者都經過 `prepareShifts` 的法規檢查與 `assertPayrollUnlocked`，並擋下落在員工例假或休息日的班。
- 送出申請時只檢查申請人自己的部分（`checkReassignmentIn`），對方的部分等對方同意時才檢查：違規原因（例如妊娠期間不得夜間工作）可能透露對方的個資。
- 這三種申請不算班次的出勤紀錄（`assertShiftWithoutRecords` 會排除），但還沒處理完時主管不能修改或取消那個班（`assertNoPendingShiftChange`）。
- 駁回沒有審核說明，只有兩種情況：對方不同意換班，或空班已由別人接手、不再開放。

## 跨門市工時（Working Hours Across Stores）

同一雇主的門市要把同一個人的工時合併計算，並加計往來必要的交通時間（勞基法施行細則 §19，[law.moj.gov.tw](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=19)）。哪些門市算同一雇主只由 `sibling-stores.ts` 判斷：都是直營，或扣繳單位的統一編號相同；其他門市之間不合併，也不能揭露彼此的班次。

- 改動班表、申請或出勤的操作要在同一個 transaction 先呼叫 `lockSharedEmployees`，否則兩間門市同時排班會各自通過檢查。檢查上限用 `overtime-limit.ts` 與 `employee-plan.ts` 合併後的計畫，不要只查本店的班。
- 往來時間存在兩店共用的 `attendance_store_travel`，算進後到門市的工時；沒填時不能排同日跨店的班，薪資單也不能發布。
- 加班費（`src/payroll/other-store-work.ts`）：當天先排班的門市先計，後到的門市從已用掉的時數接著算級距。所以任一間門市發布薪資單後，那一天在另一間門市的出勤也不能改（`assertOtherStorePayrollUnlocked`）。
- 外國學生每週 20 小時的上限不限雇主，合計所有門市；錯誤訊息不透露是哪一間。

## 已發布的薪資單（Published Payslips）

有 `published` 薪資單的月份，對該員工來說就已關帳。任何會改變其 snapshot 讀取內容的操作，例如核准申請或取消請假、建立或取消班表、儲存薪資條件、提前恢復上班、調整 `hiredAt`／`terminatedAt`、重新試算該月，都必須先呼叫 `assertPayrollUnlocked`（`src/attendance/attendance-audit.ts`），並以 `payrollLocked` 失敗。請假核准會鎖住從請假開始起的每個月，因為病假與特休的帳會延續到之後的月份。建立、更新、取消或還原工作日班表，以及讓班表在工作日與假日間切換的原住民族歲時祭儀變更或國定假日補休，同樣會鎖住從該班開始起的每個月（更新會依各自的日別檢查新舊兩個班），因為每週工時是工作日班表的滾動平均，假別額度在期初讀取它。其他班表只鎖住自己的月份。

沒有重新開帳：`payroll_statement` 每位員工每月只有一張薪資單（`payroll_statement_month_uidx`，migration `0157`），所以已發布的月份會一直關帳。

## 出勤異動紀錄（Attendance Audit）

出勤與薪資的變更由 `writeAudit`（`src/attendance/attendance-audit.ts`）記錄到 `attendance_audit`，**不是**由 `@Audit`／`audit_log`。這一列和變更寫在同一個 transaction 裡，保存 60 個月：勞基法 §30 規定出勤紀錄要保存五年，而 `audit_log` 12 個月後就會清除。不要在出勤或薪資的 handler 加 `@Audit`，也不要把這些列移進 `audit_log`。

兩個資料表一起顯示在異動紀錄頁：`AuditService` 把它們做聯集，透過 `ATTENDANCE_AUDIT_ACTIONS` 把每個 `attendance_audit.action` 對應到資源與動詞。新的出勤動作必須加在那裡（`writeAudit` 的簽名會強制要求），新的資源需要在 `READ_PERMISSIONS`（`src/audit/attendance-audit-entries.ts`）加一筆，讓沒有該資料讀取權限的成員永遠看不到它的歷史。

出勤與薪資的紀錄資料表（員工、班表、事件、申請、請假案與餘額、育兒紀錄、薪資條件、薪資單、收入項目、稅籍資料、證明申請）以 `ON DELETE restrict` 參照 `organization`（和 `order` 一樣），所以持有這些資料的組織無法刪除；不要改回 cascade。各門市的設定與查找資料表（`attendance_settings`、`attendance_shift_type`、`attendance_leave_type`、`payroll_earning_type`、`payroll_withholding_unit`、`attendance_store_travel`）與 `attendance_audit` 會隨組織 cascade：只有在沒有任何 restrict 紀錄時才刪得掉，而 cascade 刪除的列也會像其他刪除一樣擷取到 `deleted_record`。

## 每週工時（Weekly Hours）

員工的每週工時不儲存（`0144` 刪除了 `weekly_minutes` 與 `weekly_minutes_history`），而是從班表推導。`averageWeeklyMinutes`（`src/attendance/employee-hours.ts`）取員工在該日期前 12 個月內結束、未取消的 `workday` 班表的平均（從 `hiredAt`，或從較晚的第一個這類班表起算），每班計 `scheduledWorkSeconds`、上限 480 分鐘；該區間內沒有這類班表結束時為 `null`。`weeklyMinutesAt`／`weeklyMinutesOf` 在 `null` 時退回 `FULL_TIME_WEEKLY_MINUTES`（2400）；`averageWeeklyMinutesSql`／`employmentTypeSql` 是給列表用的 SQL 版本，平均到 `now()`。低於 2400 就是部分工時。

工時要以決定該權益的日期來解析。特別休假與每年的事假／家庭照顧假／病假額度在期初給予（勞基法 §38：權利在期間屆至時發生），所以 `annualLeavePeriod` 與 `statutoryLeavePeriod` 以 `period.start` 解析工時，之後的班表不能縮減已給予的假。病假的天數換算與額度以該曆年開始解析（住院以前一年開始），事由假以該案開始解析。勞保的部分工時級距表則用 `knownFullTime`（`src/payroll/payroll.service.ts`），它讀 `averageWeeklyMinutes` 但不退回預設值，所以沒有班表歷史的員工不算已知全職。因為滾動平均會影響之後的月份，工作日班表的變更會鎖住從該班開始起的每個月（見「Published Payslips」）。

## 排定休息時間（Scheduled Breaks）

`attendance_shift.breaks`（自 `0155` 起為 jsonb 清單；班表模板在 `0176` 刪除）存排定的休息時間，由 `scheduledBreaks`（`src/attendance/shift-intervals.ts`）在儲存班表時產生：每連續工作 4 小時休息 30 分鐘，平均分布，4 小時以內的班不休息（勞基法 §35，[law.moj.gov.tw](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=35)），所以永遠不用手動輸入。除非 `paidBreak`（班表儲存時預設關閉），休息時間不算工作時間：請假分鐘數、請假扣薪、病假單位與時薪制的排定工時，一律走 `scheduledWorkIntervals`，絕不用原始的班表時段。沒有休息的班，整段都算工作時間。
