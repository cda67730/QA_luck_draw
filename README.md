# 內部活動即時問答抽獎系統

Google Apps Script + Google Sheets 做的活動問答抽獎系統。版本 v1.4。

- **後台**：Google 試算表本身，加上自訂選單「🎯 問答抽獎」
- **主持人頁**：出題、對答案（答對名單依作答時間排序）、依搶答順序或依答對者抽獎、倒退
- **回答者頁**：每人一個專屬連結 / QR Code，掃了就進入，不用輸入；題目跟著主持人走，答過就鎖定

- 活動負責人與主持人請看 **[操作說明](docs/操作說明.md)**（活動前準備、當天主持流程、給參加者的說明、常見問題）
- 完整規格見 [SPEC.md](SPEC.md)

## 畫面

### 主持人頁（投影）

| 出題 | 對答案：正確答案＋答對名單（依作答時間） |
|---|---|
| ![出題](docs/images/host-question.png) | ![對答案](docs/images/host-reveal.png) |
| **抽獎結果** | **後台 QR Code 產生器** |
| ![得獎者](docs/images/host-winner.png) | ![QR 產生器](docs/images/qr-generator.png) |

### 回答者頁（手機）

| 選答案 → 送出 | 對答案後顯示結果 | 主持人出下一題後「下一題」亮起 |
|---|---|---|
| <img src="docs/images/phone-answer.png" width="240"> | <img src="docs/images/phone-result.png" width="240"> | <img src="docs/images/phone-next.png" width="240"> |

> 截圖由 `test/screenshots.py` 以本機模擬環境與範例資料產生。

## 檔案

| 路徑 | 說明 |
|---|---|
| `src/Code.gs` | 伺服器端程式 |
| `src/play.html` | 回答者頁（手機） |
| `src/host.html` | 主持人頁（投影） |
| `src/qr.html` | QR Code 產生器（ZIP 下載、列印版） |
| `test/` | 本機測試：模擬 Apps Script 環境的單元測試與瀏覽器端到端測試 |
| `SPEC.md` | 規格書 |

## 部署

1. 建立一份 Google 試算表 →「擴充功能」→「Apps Script」。
2. 把 `src/Code.gs` 貼進 Code.gs；新增 HTML 檔 `play`、`host`、`qr`（名稱不加 .html），貼上對應內容並儲存。
3. 「專案設定 → 指令碼屬性」新增 `HOST_KEY`，值是自己取的主持人金鑰。
4. 「部署 → 新增部署作業 → 網頁應用程式」：執行身分「我」、存取權「所有人」，部署後複製 `/exec` 網址。
5. 指令碼屬性新增 `WEBAPP_URL`，值貼上 `/exec` 網址。
6. 回到試算表並重新整理，依序執行「🎯 問答抽獎」選單：
   1. **初始化工作表**：建立工作表；題目和名單沒有資料時，會填入範例 5 題、20 人。
   2. **產生 token 與連結**
   3. **開啟 QR Code 產生器**
7. 主持人頁：`/exec?page=host&key=你的HOST_KEY`

### 修改程式後
「部署 → 管理部署作業 → 鉛筆圖示 → 版本選『新版本』→ 部署」。用「新增部署作業」的話網址會變，已經印好的 QR 會全部失效。主持人頁右上角會顯示 `APP_VERSION`，可以用來確認新版有沒有生效。

### 快速試玩
選單「**建立示範資料**」：第 1 題直接進入作答中，名單第 4～18 位已自動作答，第 1～3 位留給你用手機實際作答。

### 疑難排解
- 執行選單「**診斷**」，會顯示程式版本、試算表、各工作表列數，以及兩個指令碼屬性有沒有設定。
- 出現「很抱歉，目前無法開啟這個檔案」：瀏覽器同時登入多個 Google 帳號造成的，改用無痕視窗打開。

## 本機測試

在本機模擬 Apps Script 環境（SpreadsheetApp、CacheService 等），不需要 Google 帳號。

### 需要先安裝
- Node.js 18 以上
- 瀏覽器測試另外需要 Python 3 與 Playwright：
  ```bash
  pip install playwright
  python -m playwright install chromium
  ```

### 指令（Windows / Mac / Linux 通用）

```bash
npm install
npm test                       # 伺服器邏輯單元測試
```

瀏覽器端到端測試要開兩個終端機：

```bash
# 終端機 1
npm run serve                  # 本機模擬伺服器 http://localhost:8765

# 終端機 2
python test/e2e.py             # 主持人 + 3 支手機完整流程，截圖存到 test/output/
```

重新產生 README 截圖：

```bash
# 終端機 1
npm run serve:demo             # 示範模式：範例題目與名單，第 1 題已有 15 人作答

# 終端機 2
python test/screenshots.py     # 覆寫 docs/images/
```

- 測試開始前會自動重置伺服器狀態，可以重複執行，不必重開伺服器。
- Mac / Linux 若沒有 `python` 指令，請改用 `python3`。
- 想手動操作：伺服器啟動後，主持人頁是 `http://localhost:8765/host?key=testkey`；回答者連結的代號在 `test/tokens.json`，網址格式為 `http://localhost:8765/play?t=代號`。
