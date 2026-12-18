# Supabase 設定步驟

## 目前狀態（2026-12-18）

- 專案：flipside（Organization: flipside，Tokyo，Free），Project URL：https://mfzgfvifrgayverpwzno.supabase.co
- 已完成：建立專案、執行 schema.sql、開啟匿名登入、Site URL 與 Redirect URLs、GitHub 變數、每日 keep-alive
- 已完成：Google 登入（第三步）。Google Cloud 專案 flipside-518108，OAuth 用戶端 flipside-supabase，已發布為正式版，只要求 email、profile、openid
- 尚未完成：把自己設成管理者（第四步，要等網站有登入按鈕、你第一次登入之後）
- 舊專案「mengyahh's Project」（Ireland）沒有使用

用途：存放使用者上傳的包裝照片、轉好的文字，以及三人確認的紀錄。網站本身仍放在 GitHub Pages。全程使用免費方案，不用綁信用卡。

## 一、建立專案（建議值）

| 欄位 | 建議填 | 說明 |
|---|---|---|
| Organization | `mengyahh`，類型 Personal，方案 Free | 和主站同名，之後有其他專案也放這裡 |
| Project name | `flipside` | 和 GitHub repo、GoatCounter 站點同名 |
| Database password | 按 Generate 產生，存進密碼管理器 | **不要貼給任何人，包括 Claude**。網站用不到它 |
| Region | Northeast Asia (Tokyo) | 離台灣最近 |
| Enable Data API | 開啟 | 網站要透過它存取資料 |
| Enable automatic RLS（有的話） | 開啟 | 新的資料表預設鎖住，要寫規則才開放 |

## 二、建立資料表

1. 左側選 **SQL Editor** → New query。
2. 把 `supabase/schema.sql` 的內容整份貼上，按 **Run**。
3. 完成後，在 **Table Editor** 應該看得到 `submissions`、`transcriptions`、`confirmations`、`roadmap_votes`、`admins`，在 **Storage** 看得到 `label-photos`（私人）。

## 三、開啟登入方式

### 匿名登入（給免登入慢速通道和確認的人用）
**Authentication → Sign In / Providers → Allow anonymous sign-ins** → 開啟。

### Google 登入
要先在 Google Cloud 申請一組「OAuth 用戶端」，免費。

1. 到 https://console.cloud.google.com/ ，用 mengyahh@gmail.com 建立新專案，名稱填 `flipside`。
2. **Google Auth Platform → Branding**（舊介面叫 OAuth consent screen）：
   - 應用程式名稱：`翻背面`
   - 使用者支援 email：你的 email
   - 使用者類型：External
   - 應用程式首頁：`https://mengyahh.com/flipside/`
   - 隱私權政策：`https://mengyahh.com/flipside/#/about`
   - **先不要上傳標誌**：上傳標誌就要送 Google 審核
3. **Data Access**：只加入 `openid`、`.../auth/userinfo.email`、`.../auth/userinfo.profile` 這三項基本權限。
4. **Audience**：按 **Publish app**（發布）。不發布的話，只有測試名單裡的人能登入。只用基本權限，不需要 Google 審核。
5. **Clients → Create client** → 類型選 Web application，名稱 `flipside-supabase`。
   - Authorized redirect URIs 填：`https://<你的專案代號>.supabase.co/auth/v1/callback`
     （專案代號就是 Supabase 網址中間那串，在 Supabase 的 Project Settings → General 也看得到）
6. 建好後會顯示 **Client ID** 和 **Client secret**。
7. 回到 Supabase：**Authentication → Sign In / Providers → Google** → 開啟，貼上 Client ID 和 Client secret → Save。
   - Client secret 只貼在這裡，不要貼給別人。

### 網址設定
**Authentication → URL Configuration**：
- Site URL：`https://mengyahh.com/flipside/`
- Redirect URLs 加兩筆：`https://mengyahh.com/flipside/**`、`http://127.0.0.1:8765/**`（後者是本機測試用）

## 四、把自己設成管理者

1. 等網站的登入功能做好後，先用你的 Google 帳號在網站上登入一次。
2. 到 **Authentication → Users** 找到你的帳號，複製 User UID。
3. 到 SQL Editor 執行：
   ```sql
   insert into admins (user_id) values ('貼上你的 User UID');
   ```

## 五、要交給 Claude 的資訊（只有這兩項）

在 **Project Settings → API Keys**（或 Data API）：
- **Project URL**：例如 `https://abcdefgh.supabase.co`
- **Publishable key**（舊介面叫 `anon` `public` key）

這兩個本來就會公開寫在網站程式裡，貼在對話中沒有關係。資料的安全靠的是第二步建立的存取規則，不是靠藏金鑰。

**絕對不要貼出來的**：`service_role` / Secret key、資料庫密碼、Google 的 Client secret。

## 六、GitHub 設定（每日保持連線用）

免費專案連續 7 天沒人使用就會暫停。`.github/workflows/keepalive.yml` 會每天自動連線一次。

GitHub repo → **Settings → Secrets and variables → Actions → Variables** 分頁 → New repository variable，新增兩筆：
- `SUPABASE_URL`：Project URL
- `SUPABASE_ANON_KEY`：Publishable key

之後要做「核准的資料每天自動更新到網站」，還需要在 **Secrets** 分頁（不是 Variables）加入 service_role key。這一步由你自己操作，不要經過對話。
