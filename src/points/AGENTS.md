# 點數（Points）

## 點數到期（Points Expiry）

點數在取得一年後到期：訂單的 `paymentDate`（或調整時間）一個日曆年後那天台灣時間的結束，2/29 退回 2/28，由 `src/points/point-expiry.ts` 的 `toExpiresAt` 計算。期限是刻意固定的，不是設定值：可設定的期限會讓同一位會員的各批點數期限不同，也很難解釋，所以不要再加回有效年數欄位。`expiresAt` 在記錄該批點數時蓋上，之後不得縮短；取得的點數若為 `null`，代表是在這條規則存在前記錄的，永不到期。點數在付款入帳的 transaction 內寫入並蓋 `points_settled_at`；現金退回待付款與未付款單取消或轉異常由 `OrderTransitionRule` 的旗標在轉換時收回，退款在退款 settle 的 transaction 內收回。讀取路徑不補入，`syncEarned` 只由每日 cron 補漏，不要把它加回讀取路徑。
