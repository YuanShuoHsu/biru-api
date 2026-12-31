import 'dotenv/config';

// 未設 CRON_ENABLED 時只在正式環境跑：本機與 stage 共用同一個資料庫，兩邊都跑會重複執行
export const CRON_ENABLED = process.env.CRON_ENABLED
  ? process.env.CRON_ENABLED === 'true'
  : process.env.ECPAY_OPERATION_MODE === 'Production';

// 票券金鑰只設在 stage 與正式環境；三個排程都先以條件更新領取，同時跑也不會重複送出
export const TICKET_CRON_ENABLED =
  CRON_ENABLED ||
  (!process.env.CRON_ENABLED && !!process.env.ECPAY_TICKET_HASH_KEY);

// 測試環境用綠界給所有開發者共用的特店，發票清單大多是別人的：核對沒有意義，全部翻完還會用光記憶體
export const INVOICE_RECONCILIATION_CRON_ENABLED =
  CRON_ENABLED && process.env.ECPAY_OPERATION_MODE === 'Production';
