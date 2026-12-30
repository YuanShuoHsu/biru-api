# 量化程式

`src/quant/main.ts` 是和點餐 API 分開的行程：`AppModule` 絕不 import `QuantModule`，點餐的程式也不 import `src/quant/`。目前只在開發者的電腦執行，stage 與 production 都沒有部署，所以它的 `@Interval`、WebSocket 連線與錯誤不會影響點餐。

- 啟動：`pnpm run start:quant`（hot reload，編譯到 `dist-quant/`，不和 `start:dev` 搶 `dist/`），或 `build` 後 `pnpm run start:quant:prod`。後台要設 `NEXT_PUBLIC_QUANT_URL=http://localhost:3004` 才會顯示量化頁。
- 登入：`quant-auth.ts` 把 cookie 轉給 `BETTER_AUTH_URL` 的 `/api/auth/get-session`，所以 biru-api 要同時在執行；連不上時回 503，不放行。
- `BETTER_AUTH_URL` 也是 `quantEnvironment()` 的來源，要與 biru-api 相同：改成別的值，原本的機器人與金鑰就讀不到。
- 環境變數由 `quantEnvSchema`（`src/env.validation.ts`）驗證，與 biru-api 共用同一份 `.env`；只有它用的是 `QUANT_PORT`（預設 3004）與 `CLAUDE_BIN`（`claude` 指令的位置，預設 `claude`）。
- 資料表仍在 `src/db/schema/quant.ts`，migration 由 biru-api 套用；這個行程不跑 migration。
- 要放到線上時，用同一個 repo 另開一個服務執行 `start:quant:prod`，網域要在 `.birucoffee.com` 底下才收得到 session cookie；同一環境可以多台，由 `quant_engine_lease` 決定哪一台執行機器人。
