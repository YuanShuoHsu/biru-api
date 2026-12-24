# AGENTS.md

本檔是給 coding agent（Claude Code、Codex）在這個 repo 寫程式時的指引。

## 語言（Language）

- 與開發者的對話、PR 描述、issue 與留言用繁體中文。
- commit 與 PR 標題用英文 Conventional Commits、小寫開頭，用詞先對照 `git log --format=%s -20`。
- 程式碼註解用繁體中文；識別字、指令、路徑、套件與 API 名稱維持原文。
- 本檔的「Behavioral Guidelines」（照抄上游）維持英文原文，不要翻譯。

## 維護本檔（Maintaining This File）

修改本檔時以替換或刪減為主，不讓它變長：新規則先併入或取代既有段落；與程式碼、其他段落或官方文件重複的內容刪掉，改成指向出處；改動讓某條規則過時，就在同一個改動刪掉它。

本檔維持在 32 KiB 以內（Codex 的[預設上限](https://developers.openai.com/codex/guides/agents-md)，超過會被截斷），只跟單一範圍有關的規則寫進該資料夾的 `AGENTS.md`，並列在「Folder Rules」。每個這種 `AGENTS.md` 旁邊要有內容為 `@AGENTS.md` 的 `CLAUDE.md`：根目錄有 `CLAUDE.md` 時，Claude Code [預設不讀](https://code.claude.com/docs/en/memory#agents-md)子資料夾的 `AGENTS.md`。

## 指令（Commands）

```bash
# 開發
pnpm run start:dev       # 啟動並 hot reload
pnpm run build           # 編譯 TypeScript 到 ./dist（錯誤訊息帶 ANSI 顏色；成功與否看 exit code，不要 grep 輸出）
pnpm run start:prod      # 執行 production build

# 測試
pnpm run test            # 單元測試
pnpm run test:watch      # watch 模式
pnpm run test:cov        # 覆蓋率報告
pnpm run test:e2e        # 端對端測試：AppModule 跑在記憶體內的 PGlite（db module 被 mock）；spec 沒設定的變數仍會由本機 .env 補上

# 程式碼品質
pnpm run lint            # oxlint（type-aware）
pnpm exec tsc --noEmit -p tsconfig.json   # 連 spec 一起做型別檢查：build 用的 tsconfig.build.json 排除了 spec，lint 也抓不到型別錯誤
pnpm run format          # Prettier 格式化
pnpm run format:check    # 檢查格式但不寫入

# 資料庫（Drizzle Kit）
pnpm drizzle-kit generate   # 依 schema 變更產生 migration
pnpm drizzle-kit migrate    # 套用尚未執行的 migration
pnpm drizzle-kit studio     # 開啟 Drizzle Studio GUI
```

執行單一測試檔：

```bash
pnpm vitest run src/payroll/payroll.service.spec.ts
```

從 `develop` 開分支，所有 PR 都開向 `develop`（GitHub 的預設分支）。絕不開向 `master`：只 merge 進 `master` 的 PR 永遠不會進到 `develop`，之後從 `develop` 開的分支會漏掉它，`master` merge 回來時也會衝突。因為 `develop` 是預設分支，PR 裡的 `Closes #n` 會在 PR merge 進 `develop` 時關閉 issue；只完成 issue 一部分的 PR 用 `Part of #n`。

每個開向 `develop` 或 `master` 的 PR，以及每次 push 到 `develop`，都會在 GitHub Actions（`.github/workflows/ci.yml`）跑 `format:check`、`lint`、上面的 `tsc` 型別檢查、`build`、`test`、`test:e2e`，沒有 secret 也沒有資料庫；開 PR 前先在本機跑這幾個，並對改到的檔案跑 `pnpm exec prettier --write`（沒有 pre-commit hook）。新功能要附單元測試，修 bug 要附修正前會失敗的測試。

同時 `.github/workflows/e2e.yml` 用該版本的 biru-api 跑 biru 與 biru-admin 的 Playwright 測試（呼叫它們 `develop` 上的 `e2e.yml`，各只跑一種瀏覽器）；草稿不跑，兩項 e2e 會是紅的，標成可審才跑。會弄壞現有前端的改動，前端配套 PR 要用同一個分支名稱，測試才會改用配套 PR 的版本；先 merge biru-api，再重跑配套 PR 的 e2e。

## 架構（Architecture）

**Biru Coffee** 是多語系的咖啡廳管理 API（NestJS 12、TypeScript、PostgreSQL）。

### 主要技術棧（Key Stack）

- **框架**：NestJS 搭配 Drizzle ORM（PostgreSQL 透過 `pg` driver，託管在 Supabase）
- **模組**：原生 ESM（`"type": "module"`）；本地 import 是以 `.js` 結尾的相對路徑
- **Auth**：`better-auth` 套件包在 `AuthModule` 裡，處理 email／密碼註冊、驗證與 Google OAuth
- **i18n**：`nestjs-i18n`，支援 `en`、`ja`、`ko`、`zh-CN`、`zh-TW`；由 `LanguageResolver`（`src/common/resolvers/`）依序從 `lang` query 參數、`x-lang`、`Accept-Language` 解析，每一項都經 `pickLanguage`（`src/common/utils/language.ts`，依 q 值排序，`zh-HK`／`zh-Hant` → `zh-TW`）正規化；用它，不要用 nestjs-i18n 內建的 resolver
  — 信件與通知用收件者的 `user.lang`，不是 request 的語言：Google 註冊時從頁面語言設定它（`src/auth/sign-up-language.ts`），兩個前端在已登入使用者從語言選單選擇語言時儲存它（造訪其他語系的 URL 不會改變它）
  — nestjs-i18n 代入 args 後才展開結果裡的 `$t(...)`，所以 args 帶字串（名稱、留言、暱稱等他人輸入的文字）的翻譯，注入的 `I18nService` 要用 `withLiteralArgs` 包住，request 內的翻譯（錯誤訊息等）用 `currentI18n()` 取代 `I18nContext.current()?.t`（皆在 `src/common/utils/i18n-literal-args.ts`）
  — `src/generated/i18n.generated.ts` 由執行中的 app 重新產生（開機時，以及 `dist/i18n` 變動時），`build` 不會產生它；所以在 `src/i18n/*/*.json` 新增 key（只插入，不重新排序既有的 key）後，要先跑一次 app，才寫用到它的 `i18n.t()` 呼叫，否則 `build` 會因未知的 key 失敗。app 開不起來時（沒有資料庫），手動加上該 key 的 `"<key>": string;` 這一行，位置照 key 在 JSON 檔中的位置，也就是產生器寫入的順序，不是字母順序（刪掉的 key 也要刪掉那一行），並在下次 app 執行時確認它沒有變動
  — 同樣的原因，在同一個 checkout 跑 `build` 前要先停掉 app（包括 `start:dev`）：`build` 會刪掉 `dist/`，app 會把這個檔重寫成幾乎是空的，接著 `build` 就會在每個 `i18n.t()` 呼叫失敗。用 `git checkout -- src/generated/i18n.generated.ts` 復原；但如果對它有手動修改，要先 commit，否則 checkout 會把修改丟掉
- **金流**：ECPay 整合（`src/ecpay/`），含 AIO 結帳與發票服務
- **幣別**：門市的 `organization.currency` 只接受金流收得了的幣別（`SUPPORTED_CURRENCIES`，`src/common/utils/currency.ts`；綠界只收 TWD），優惠券的 `discountCurrency` 由後端依適用門市決定。品牌層級的金額（點數比例、目錄建議售價、補扣點上限）以 TWD 計；開海外分店的備案見 #689，在那之前不要讓這些金額依門市幣別換算
- **即時**：`src/events/` 裡的 Socket.io gateway
- **Email**：`src/mails/` 裡的 Nodemailer + Handlebars 模板

### 模組對照（Module Map）

| 模組                  | 路徑                    | 用途                                                                                           |
| --------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| DrizzleModule         | `src/drizzle/`          | **全域**：透過 `DRIZZLE` token 注入 DB 實例                                                    |
| AuthModule            | `src/auth/`             | better-auth 設定、access-control statement、email 驗證                                         |
| OrganizationsModule   | `src/organizations/`    | 組織（tenant）、團隊、成員                                                                     |
| UsersModule           | `src/users/`            | 管理員的使用者列表、統計、批次刪除、session（單一使用者的讀取／更新／移除：better-auth admin） |
| MenusModule           | `src/menus/`            | 菜單、分類、品項、offer、加購、客製選項                                                        |
| CatalogModule         | `src/catalog/`          | 品牌目錄（`docs/menu-catalog.md`）：平台管理員的分類、品項與客製選項 CRUD，門市的目錄檢視      |
| OrdersModule          | `src/orders/`           | 訂單生命週期、付款紀錄、品項銷售報表                                                           |
| ReservationsModule    | `src/reservations/`     | 線上訂位、報到入座與未到記點                                                                   |
| SharedCartsModule     | `src/shared-carts/`     | 前台多人共享點餐：發起、申請加入與核准、共同編輯與結帳                                         |
| CouponsModule         | `src/coupons/`          | 優惠券、使用者錢包（`userCoupon`）、領取／發放／兌換                                           |
| PointsModule          | `src/points/`           | 會員點數交易、兌換、全品牌點數規則                                                             |
| PrepaidPlansModule    | `src/prepaid-plans/`    | 預購券（寄杯、餐券）：方案、購買、發行、核銷、退券與綠界票券通知                               |
| MemberTiersModule     | `src/member-tiers/`     | 會員等級（四級，名稱在 i18n）：評定、到期評定、升降級與保級信、`users/me/member-tier`          |
| LeaderboardsModule    | `src/leaderboards/`     | 會員排行榜（消費金額、來店天數；品牌或門市、月份或歷來）與 `users/me/leaderboards`             |
| BannersModule         | `src/banners/`          | 行銷 banner（公開讀取 + 管理員 CRUD）                                                          |
| StorePhotosModule     | `src/store-photos/`     | 門市照片（公開讀取 + 管理員 CRUD）                                                             |
| ImagesModule          | `src/images/`           | 圖片端點、S3 相容儲存上傳與孤兒清理（見 `src/images/AGENTS.md`）                               |
| DiningTablesModule    | `src/dining-tables/`    | 內用桌位（桌號、人數範圍）與可併桌的組合                                                       |
| DonateCodesModule     | `src/donate-codes/`     | 發票捐贈碼查詢                                                                                 |
| GcisModule            | `src/gcis/`             | 經濟部商工登記查詢（統一編號查詢）                                                             |
| EcpayModule           | `src/ecpay/`            | 金流閘道（AIO 結帳 + 發票）                                                                    |
| EventsModule          | `src/events/`           | Socket.io gateway（訂單狀態／菜單更新）                                                        |
| MailsModule           | `src/mails/`            | 交易類信件寄送                                                                                 |
| AttendanceModule      | `src/attendance/`       | 員工、班表、打卡、請假申請與餘額                                                               |
| PayrollModule         | `src/payroll/`          | 薪資條件、薪資單，以及官方規則集的匯入                                                         |
| TasksModule           | `src/tasks/`            | 排程工作：保存期限清除、通知、資料匯入                                                         |
| InventoryModule       | `src/inventory/`        | 供應商、食材、配方、庫存異動、低庫存提醒                                                       |
| WaitlistModule        | `src/waitlist/`         | 候位狀態與號碼牌                                                                               |
| PrintersModule        | `src/printers/`         | 發票印表機：Epson Server Direct Print 的連線、帳密與在線狀態；一種用途可註冊多個列印來源       |
| StoreLayoutModule     | `src/store-layout/`     | 各門市的 3D 平面配置：設備、內用桌位與座位（平台管理員）                                       |
| AuditModule           | `src/audit/`            | 異動紀錄：`audit_log` 與 `attendance_audit` 的聯集                                             |
| DeletedRecordsModule  | `src/deleted-records/`  | `deleted_record` 的擷取、列表與還原                                                            |
| QuantModule           | `src/quant/`            | Pionex 交易機器人、市場資料與 AI 決策                                                          |
| ReportsModule         | `src/reports/`          | 銷售、庫存、人事成本、損益兩平與顧客排行報表，以及其 CSV 匯出                                  |
| PushModule            | `src/push/`             | Web Push 訂閱；`NotificationsService`（`NotificationsModule`，由各通知模組 import）            |
| HealthModule          | `src/health/`           | `GET /api/health`（Terminus）：用 `select 1` 檢查資料庫                                        |
| ChecklistsModule      | `src/checklists/`       | 例行檢查表：各門市的檢查表模板與執行紀錄                                                       |
| CashDevicesModule     | `src/cash-devices/`     | 現金自助繳費機台：各門市的現金機台與其事件帳                                                   |
| EquipmentModule       | `src/equipment/`        | 門市設備：各門市的設備、保養項目與完成保養的紀錄                                               |
| OperatingCostsModule  | `src/operating-costs/`  | 固定成本：各門市依生效月份的每月固定成本（租金、水電、人事估算…）                              |
| KitchenStationsModule | `src/kitchen-stations/` | 各門市的工作站（製作畫面依它分流）：列表、新增、改名與刪除                                     |
| TabletsModule         | `src/tablets/`          | 門市平板：以平板上的一次性代碼綁定（RFC 8628 式輪詢），憑證走 site cookie，平板不登入帳號      |
| MemberBarcodesModule  | `src/member-barcodes/`  | 會員條碼：會員取得、重設與查詢自己的條碼，點餐平板核銷後取得會員授權                           |

大多數以門市為範圍的路由都巢狀在 `organizations/:organizationSlug/...` 底下。個人的路由在 `users/me/...` 底下（訂單、優惠券、點數）。

### 資料夾規則（Folder Rules）

只跟單一範圍有關的規則放在該資料夾的 `AGENTS.md`。改動符合下表時，即使改的檔案不在那個資料夾，也要先讀對應的檔案：

| 改動涉及                                                                               | 先讀                       |
| -------------------------------------------------------------------------------------- | -------------------------- |
| 資料表、欄位、migration、刪除資料列、API 回應中的操作者                                | `src/db/AGENTS.md`         |
| 薪資規則集、保險級距、最低工資、國定假日                                               | `src/payroll/AGENTS.md`    |
| 班表、打卡、請假、薪資條件，或任何會影響已發布薪資單的操作                             | `src/attendance/AGENTS.md` |
| 任何圖片欄位的寫入、回傳或搬移                                                         | `src/images/AGENTS.md`     |
| 點數的發放、扣減與到期                                                                 | `src/points/AGENTS.md`     |
| 庫存異動、配方、包材、每日限量與限購                                                   | `src/inventory/AGENTS.md`  |
| 損益兩平、固定成本、金流手續費                                                         | `src/reports/AGENTS.md`    |
| 全域設定（Global Setup）：guard、限流、CORS、client IP、cookie、錯誤 filter、WebSocket | `src/common/AGENTS.md`     |
| 環境變數（Environment Variables）                                                      | `src/common/AGENTS.md`     |
| 備份與還原的 workflow、輪替金鑰                                                        | `.github/AGENTS.md`        |

### 資料庫 Schema（Database Schema）

Migration 在 `drizzle/`，用 Drizzle Kit 套用。根目錄的 `drizzle.config.ts` 從 `.env` 或環境變數讀取 `DATABASE_URL`。Render 每次部署都會跑 `pnpm drizzle-kit migrate`。local 與 stage（部署 `develop`）共用一個資料庫，production（部署 `master`）用獨立的資料庫，所以 migration 會先由 stage 的部署套用到共用資料庫，`develop` merge 進 `master` 後才由 production 的部署套用，不需要手動步驟。發佈時先 merge biru-api，等 `https://api.birucoffee.com/api/health` 回 200 再 merge 兩個前端：前台 build 時會呼叫正式 API，API 不正常時 build 會失敗。migration 執行前必須通過的唯讀檢查寫在它的 PR 描述裡，在 PR merge 或分支部署前執行。API 改動帶進 biru-admin AGENTS.md「API Types (Codegen)」要求補 case 或標籤的值（`AuditResource`，含 `ATTENDANCE_AUDIT_ACTIONS` 的資源、`DeletedRecordTable`，或 biru-admin 的 `utils/enumOptions.ts` 對應的 enum）時，同時開 biru-admin 的配套 PR（biru 的 `types/api.ts` 同步同一段），只同步這個 API 改動產生的 hunk 並依該段補齊，在 API merge 前維持 draft。

在全新的資料庫上 `drizzle-kit migrate` 會失敗（exit 1、沒有訊息）：它把所有待執行的 migration 放在同一個 transaction 套用，而 `0098`／`0105` 用到 `0084`／`0103` 新增的 enum 值，Postgres 在它們 commit 前會拒絕。改用 `pnpm tsx scripts/migrate-fresh-db.ts` 建立空資料庫：它讓每個 migration 各自在自己的 transaction 中套用，並像 `drizzle-kit migrate` 一樣記錄到 `drizzle.__drizzle_migrations`，所以之後的 migration 仍走 `drizzle-kit migrate`。它需要環境變數中的 `DATABASE_URL`，且會拒絕已經有資料表的資料庫。

接著用 `pnpm tsx scripts/seed-e2e.ts` 為端對端測試填入資料：一間門市（`e2e-store`，經營類型 `direct`，每天全天營業，允許門市自訂售價），含菜單、客製選項、一個加購、食材、一台啟用中的現金機台（沒有它，現金會改由店員收）與今明兩年的元旦（沒有該年的國定假日就不能排班），以及五個已驗證的帳號：平台管理員、門市 `owner`、`admin`、`member`，以及不屬於任何門市的顧客；前四個已啟用 TOTP，secret 由密碼推導，與 biru-admin `e2e/auth.ts` 一致。它需要環境變數中的 `DATABASE_URL`（絕不使用 `.env`）、與 API 相同的 `BETTER_AUTH_SECRET` 與 `E2E_{PLATFORM_ADMIN,OWNER,ADMIN,MEMBER,CUSTOMER}_{EMAIL,PASSWORD}`，且資料庫一有任何 organization 就拒絕執行，所以它永遠不會寫進共用資料庫。

### 多語系欄位（Localized Fields）

菜單相關實體（菜單、分類、品項、客製選項）把多語系文案存成 `jsonb`，型別為 `LocalizedText`，也就是 `Partial<Record<Language, string>>`，即 `{ en, ja, ko, "zh-CN", "zh-TW" }`，定義在 `src/db/schema/enums.ts`。輸入 DTO 把它們標為 `LocalizedText` 並加上 `@IsLocalizedText()`（`src/common/decorators/`，只接受五個語言 key 與字串值；見 `src/menus/dto/create-menu.dto.ts`），每個 DTO 都以 `type: LocalizedTextDto`（`src/common/dto/`）描述它們，讓 codegen 不會產生 `Record<string, never>`。

### Email 訂閱（Email Opt-in）

`user.emailSubscribed` 是會員的 email 訂閱意願：註冊時的勾選框，會員可在前台的個人資料設定中變更。關於會員自己帳號的通知（例如點數到期提醒、會員等級升降）不遵守它。行銷信（例如保級提醒）必須遵守它，一律走 `MailsService.sendMarketingMail`：它跳過 `emailSubscribed = false` 的會員，並附個人資料設定頁的取消訂閱連結（個資法 §20，[law.moj.gov.tw](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=I0050021&flno=20)）；絕不在呼叫端各自檢查。

### 依賴注入模式（Dependency Injection Pattern）

Service 用 `DRIZZLE` injection token 注入 Drizzle DB 實例：

```typescript
constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}
```

沒有 join 的 select 欄位裡，`sql` template 直接插入的欄位會拿掉表名（drizzle-orm `pg-core/dialect.js` 的 `buildSelection`），相關子查詢會對到子查詢自己表的同名欄位；關聯條件要包在 `eq(...)` 等 operator 裡（見 `EquipmentService.selectTasks`）。relational query 的 alias 由每層關聯名稱串成，超過 63 bytes 會被 Postgres 截斷，巢狀很深時內外層會撞名而以 `42703` 失敗：這時改用另一個 join 查詢。

### 角色與權限（Roles & Auth）

`better-auth` 實例在 `src/auth/index.ts` 設定（admin、twoFactor、multiSession、passkey 與 organization plugin，加上專案自己的 `exportUserData` 與 `authI18n.plugin`），掛載在 `/api/auth/*`。`twoFactor` 要放在 `multiSession` 前面：after hook 依 plugin 順序執行，所以因 2FA 暫停的登入會在 `multiSession` 看到它之前清掉新的 session；順序反過來的話，`multiSession` 會刪掉該使用者在瀏覽器中既有的 session。有**兩個獨立的授權層**，不要搞混：

**1. 平台管理員** — `user.role`（`user` 上的一般 `text` 欄位，註冊時設為 `'user'`）。由 `AdminGuard`（`src/common/guards/admin.guard.ts`）把關，只有 `role === 'admin'` 才通過。用於跨門市的端點：`UsersController`、`AdminBannersController`、`AdminCouponsController`、`AdminPayrollRulesController`、`AdminPointSettingsController`、`AdminPointReportsController`、ECPay 發票管理。

**2. 組織成員** — `member.role`，為 `owner | admin | member` 的 pgEnum（`src/db/schema/organizations.ts`）。這是以門市為範圍的主要機制：

- `src/auth/permissions.ts` 為每個資源宣告一個 access-control statement（例如 `menu`、`order`、`coupon`、`revenue`、`payslip`），每個只列出它支援的動作，並透過 better-auth 的 `createAccessControl` 建立 `owner`／`admin`／`member` 角色。`isAuthorized(role, action)` 是唯一的入口。
- `@Roles(action, organizationParam)`（`src/menus/decorators/roles.decorator.ts`）標註在 handler 上，例如 `@Roles({ order: ['update'] }, 'organizationSlug')`。
- `RolesGuard`（`src/menus/guards/roles.guard.ts`）在 `AppModule` 以 `APP_GUARD` **全域**註冊。它解析 session，從 decorator 指定的路由參數推導 `organizationId`（`organizationId`、`organizationSlug`，或從 `menuId`／`menuItemId`／`offerId`／`catalogSectionId`／`catalogItemId`／`catalogModifierGroupId`／`catalogModifierId` 往上找），查出呼叫者的 `member` 列，再呼叫 `isAuthorized`。它也會把解析出的 `organizationId` 存在 request 上。**沒有** `@Roles` 的 handler 會原封不動放行。
- `@OrganizationMember(organizationParam)`（同一個檔案）執行同一個 guard 但不帶動作：組織的任何 `member`（或平台管理員）都能通過。用在自助路由（打卡、自己的申請、自己的薪資單），並在 service 中把資料範圍限制在呼叫者自己的員工列。

新增以門市為範圍、但其參數尚未涵蓋的路由時，要同時擴充 `OrganizationParam` union 與 `resolveOrganizationId` 的 switch。

**角色層級** — 每個角色都擁有其下所有角色的功能與通知：平台管理員 ⊇ `owner` ⊇ `admin` ⊇ `member`。平台管理員在每個組織都算 `owner`，不論他自己的 `member` 列寫什麼。功能或通知限定某個角色時，也要給它以上的每個角色（通知見下方），絕不給較低的角色某個較高角色沒有的東西。`permissions.ts` 已經讓 `owner` 是 `admin` 的超集、`admin` 是 `member` 的超集；`RolesGuard` 與 `findOrganizationRoles`（events gateway 用它來加入門市 room 與推送）負責平台管理員這一層。

對通知來說，層級決定的是一個角色會得知什麼，而不是怎麼送。平台管理員的每日摘要可以併進平台每日摘要（`notifyPlatformDailyDigest`，`src/orders/order-notifications.service.ts`），所以各門市摘要（`notifyDailySalesDigest`、`notifyLowStockDigest`）只有在內容平台摘要也有時，才可以排除帶 `joined_as_platform_admin` 的成員。它目前涵蓋兩份摘要送出的所有內容，所以兩者都排除這些成員；某份門市摘要若新增了平台摘要沒有的內容，就必須再把他們加回來，直到平台摘要也涵蓋為止。關於單一事件的通知（例如待審核的出勤申請），只會送給平台管理員加入的門市，因為他在那裡的 `owner` 成員列已經讓他成為收件者；其他門市的事件不會送給他，因為他可以用 `owner` 身分打開任何門市。

平台管理員加入某間門市時，會得到 `owner` 並設定 `member.joined_as_platform_admin`；每間門市都必須保有一位沒有這個旗標的 owner，由 `assertKeepsOwner`（`src/auth/owner-guards.ts`）在移除成員、降級與離開時強制執行。

Controller 常在 class 層級加 `@AllowAnonymous()`（來自 `@thallesp/nestjs-better-auth`），個別 handler 再加 `@Roles(...)` 或 `@UseGuards(AdminGuard)`：這些 guard 獨立於 `@AllowAnonymous` 執行，所以這個組合是刻意的，不是漏洞。`@Session()` 要讀 `user` 的 additionalFields（例如 `lang`）時，型別寫 `UserSession<Auth>`（`Auth` 來自 `src/auth/index.ts`），不帶泛型的 `UserSession` 沒有這些欄位。

## 程式碼註解（Code Comments）

**預設：不寫註解。** 不為了解釋而加註解；新程式碼除非被要求，否則零註解。只有在少了它會導致改錯時才寫，內容是程式碼本身表達不出來的後果或前提：

- `// 店家角色不該取得全平台組織清單`（條件式看不出的安全理由）
- `// drizzle 會把 pg 錯誤包成 DrizzleQueryError，原始錯誤碼在 cause`（框架陷阱）

檢驗方式：把它刪掉，一個稱職的人會不會因此改錯？如果老實的答案只是「會比較難懂」，就刪掉。

**例外：官方文件連結是要的。** 程式碼照著官方文件某一頁寫時，不論是套件（Next.js、MUI、better-auth、Drizzle、NestJS…）、外部 API 規格（ECPay、data.gov.tw…）或法規（law.moj.gov.tw），在程式碼上方放該頁的 `// https://…` 連結；整個檔案都照它寫時放在檔案開頭。網站有分版本時指向已安裝的版本。既有連結要保留（除非開發者刪掉了）；程式碼不再照該頁寫時，在同一個改動修正或刪除連結。連結不計入下面「一兩個註解」的訊號。

絕不寫：

- 重述下一行，或重述欄位、常數名稱（在 `allowanceNo` 上寫 `// 綠界折讓單號`）
- 我們對話中的推理，或為自己的取捨辯護
- private helper 的 JSDoc
- 描述程式碼目前在做什麼：下次改動後就會變成謊言

**一個改動加了超過一兩個註解，本身就是訊號**，代表程式碼表達得不夠。改命名或結構，不要旁白。

**絕不加回被刪掉的註解。** 即使某個註解通過上面的檢驗，只要開發者說過那裡不要註解，或那個註解之前被刪過，之後的改動就不能把它加回來；開發者的決定優先於本規則。有話要說就寫在回覆裡，不要寫在程式碼裡。

改動讓既有註解變得不正確時，在同一個改動修正或刪除它；過時的註解比沒有更糟。不要把識別字寫死在註解裡，改名後就會變成錯誤資訊。

## 實作方式（Implementation Approach）

**預設：直接做，不要問（act, don't ask）。** 不明確之處（包括 issue 或文件裡指稱不明的東西），先用 `rg` 查 biru-api、biru-admin 的 `docs/` 與 biru-api、biru-admin、biru 的程式碼。查過之後，只有答案會改變資料模型、API 契約，或需要不可逆或對外的動作（共用資料庫的 migration、部署、push）時才問（從 issue 開始的工作在 issue 問），並照做不受影響的部分；其他的自己決定並繼續，然後在回覆列出所做的假設，讓開發者事後修正。這一條優先於下方引用準則的「If uncertain, ask」。

依以下順序決定：

1. **已安裝版本的官方文件**：先查 `package.json`／`node_modules` 的版本，絕不憑記憶。Next.js（`node_modules/next/dist/docs/`、next-devtools MCP）、MUI（mui-mcp）、better-auth、Drizzle、NestJS、next-intl、SWR、Zod 等。用文件示範的寫法，不用繞路；絕不用文件標為 deprecated 的 API。已安裝套件的 `.d.ts` 是最終依據；部落格、問答等二手資料不能當依據。
2. **本 repo 的既有模式**：文件沒定死時，先用 `rg` 找同 repo 解決同一類問題的既有機制（service、helper、DTO、decorator、guard），有就重用，照最相近實作的結構、命名與位置寫。照抄前先確認它沒有缺陷。遇到任何缺陷時，用 `rg` 找出同一種寫法的每個位置一起修，根本原因在共用層就修在共用層（優先於下方的 Surgical Changes）。
3. **最主流的選項**：前兩者都決定不了時。

**法規**：勞動、稅務、會計、食安、消保、個資等涉及法規的計算、規則或流程，依官方條文（law.moj.gov.tw）與主管機關的公告、函釋、問答（勞動部、財政部、衛福部食藥署、行政院消保處等）實作，PR 要附法條與出處；解釋有爭議時採較嚴格且合法的做法。不要把「請會計師／律師／衛生局確認」當成不實作或擋住上線的理由：開發者沒有顧問可問。只有完全找不到依據、且做錯無法挽回時，才不實作，在 issue 列給開發者決定。

## Behavioral Guidelines

Vendored from <https://github.com/multica-ai/andrej-karpathy-skills/blob/main/CLAUDE.md> (headings demoted one level). Don't add rules here — put project rules in the sections above, so this stays diffable against upstream.

Behavioral guidelines to reduce common LLM coding mistakes.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

### 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
