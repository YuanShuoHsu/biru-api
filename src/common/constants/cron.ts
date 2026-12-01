import 'dotenv/config';

// 未設 CRON_ENABLED 時只在正式環境跑：本機與 stage 共用同一個資料庫，兩邊都跑會重複執行
export const CRON_ENABLED = process.env.CRON_ENABLED
  ? process.env.CRON_ENABLED === 'true'
  : process.env.ECPAY_OPERATION_MODE === 'Production';
