# pi-roam-alerts

[Pi Roam](https://pi.dev) 的通知外掛程式：Agent 需要您、執行失敗或完成工作時，用 Web Push 通知您的手機和電腦，關閉 Pi 的頁面也收得到。介面和通知內容都有正體中文（zh-TW）與英文。

[English](plugin/README.md) · [更新記錄](CHANGELOG.md) · [授權](LICENSE)

> 本專案由 [jan-bures/pi-roam-plugins](https://github.com/jan-bures/pi-roam-plugins) 的 `alerts` 拆出並修改，與原作者及 Pi Roam 的開發公司 Earendil 沒有從屬或合作關係。

## 功能

- **三種時機，各有開關**：Agent 需要您（問題、機密或登入）、執行失敗、完成 30 秒以上的工作。
- **每部裝置用自己的語言**：通知會用該裝置上次開啟 Pi 時的介面語言。
- **不重複打擾**：您在任一裝置上正開著的工作階段不會通知；同一工作階段的新通知會取代舊的。
- **可隱藏詳細內容**：不顯示工作階段名稱，以及回答或問題的第一行。
- **Agent 也能主動通知您**：例如「建置通過時通知我」。

## 安裝

需要 Pi Roam 1.10 以上。先啟動 Pi，再選擇一種安裝方式。

**從 GitHub 安裝（目前可用）：**

```sh
pi-roam plugin install git:github.com/tboydar/pi-roam-alerts
```

**從 npm 安裝（套件發佈到 npm 後才可用；目前尚未發佈）：**

```sh
pi-roam plugin install npm:pi-roam-alerts
```

如果原本是從 GitHub 安裝，要改用 npm 來源，請先移除舊來源，再安裝 npm 版本：

```sh
pi-roam plugin remove git:github.com/tboydar/pi-roam-alerts
pi-roam plugin install npm:pi-roam-alerts
```

兩種來源的外掛識別名稱都是 `tboydar.alerts`，已儲存的裝置和設定會保留。

接著在 Pi 開啟「您的設定」→「通知」→「開啟」。每個瀏覽器都要各自開啟一次。

- 必須使用 https，或在執行 Pi 的這部電腦上開啟。
- iPhone 和 iPad 要先將 Pi 加入主畫面。
- 如果已安裝原版 `local.alerts`，請先停用，否則同一件事會通知兩次。兩者的裝置和設定各自獨立。

移除指令：`pi-roam plugin remove git:github.com/tboydar/pi-roam-alerts`（GitHub 來源）或 `pi-roam plugin remove npm:pi-roam-alerts`（npm 來源）。已儲存的資料會保留。

## 對外接口

### 1. 會連到哪裡

只有一種對外連線：把通知交給**瀏覽器自己指定的推播服務**。沒有任何連線會送到本專案的作者。

| 瀏覽器 | 推播服務 |
| --- | --- |
| Chrome、Android | Google |
| Edge | Microsoft |
| Firefox | Mozilla |
| Safari、iPhone、iPad | Apple |

| 項目 | 說明 |
| --- | --- |
| 何時連線 | 有通知要送，或您按下「傳送測試」時 |
| 送出什麼 | 加密後的通知內容（RFC 8291）、伺服器的公開金鑰與簽章（RFC 8292） |
| 推播服務看得到 | 傳送時間、大小，以及此 Pi 的網址（RFC 8292 要求的聯絡方式）；看不到通知文字 |
| 如何關閉 | 在「您的裝置」移除裝置，或在該瀏覽器按「關閉」 |

推播網址來自瀏覽器，因此伺服器只接受 https、預設連接埠和公開網域。每次連線都會確認解析出的 IP 全是公開位址，也不跟隨重新導向。

### 2. Agent 工具

名稱：`tboydar__alerts__tools__send`

| 參數 | 型別 | 說明 |
| --- | --- | --- |
| `text` | 字串，1 到 300 字，必填 | 通知內容 |
| `title` | 字串，1 到 80 字，選填 | 標題；省略時使用工作階段名稱 |

回傳：

```json
{
  "devices": [{ "name": "Safari · Mac", "problem": "" }],
  "note": "…"
}
```

`problem` 是空字串，代表推播服務已收下，不代表您已看到。每個工作階段每 10 分鐘最多 10 則。要停用此工具，請到 Pi 的「設定」→「Alert messages」。

### 3. 瀏覽器端

| 項目 | 位置 |
| --- | --- |
| Service worker 範圍 | `/x/tboydar.alerts/push/`，不會動到 Pi 自己的 `/sw.js` |

### 4. 給其他外掛程式

其他外掛程式可以透過 `pi-roam-alerts/contract.server` 註冊自己的通知來源，並代為發送通知。`pi-roam-alerts/contract` 則匯出頁面與伺服器共用的型別。套件已準備好發佈到 npm，但目前尚未發佈；其他外掛程式可先用 git 相依安裝。

**註冊來源。** 在伺服器端 facet 貢獻一個 `AlertSource`：

```ts
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { AlertSources } from "pi-roam-alerts/contract.server";

export default defineFacet((_host, self) => {
	self.contribute(AlertSources, { id: "my.plugin", name: { en: "My plugin", "zh-Hant": "我的外掛程式" } });
});
```

- `id` 是全域唯一的字串（1 到 64 字元），`name` 的英文與正體中文各 1 到 80 字元；裝置收到通知時會用該裝置的介面語言顯示來源名稱。
- 同一個 id 只有第一個註冊有效；重複的 id 會被略過。無效的來源也會被略過，兩者都不會出現在設定頁。
- 同一個 facet 對 `AlertSources` 只能貢獻一次。

**發送通知。** 在伺服器端以 `ctx.get(PluginAlerts, {})` 取得介面，呼叫 `send(alert, ctx)`：

```ts
const alerts = await ctx.get(PluginAlerts, {});
const delivery = await alerts.send(
	{ source: "my.plugin", person: personId, title: "建置完成", text: "建置通過了。", path: "/sessions/abc" },
	ctx,
);
```

| 欄位 | 說明 |
| --- | --- |
| `source` | 已註冊的來源 id，必填 |
| `person` | 收件人的 `PersonId`，必填；呼叫端負責只挑選有權看到通知內容的人 |
| `title` | 標題，1 到 80 字元，選填；省略時使用來源在裝置語言的名稱 |
| `text` | 內容，1 到 300 字元，必填 |
| `path` | 點擊通知後開啟的位置，必填；必須是本站的絕對路徑（`/` 開頭，非 `//`，不能有反斜線或控制字元） |

- 收件人開啟「隱藏詳細內容」時，通知改為標題「Pi」與本地化的一般提示文字，不顯示 `title` 與 `text`。
- 每次有效呼叫只送給 `person` 本人已開啟通知、且仍登入的裝置；每部裝置用自己的語言。

回傳值：

```json
{ "kind": "attempted", "devices": [{ "name": "Chrome · Android", "problem": "" }], "note": "…" }
```

- `{ "kind": "disabled" }`：收件人關閉了這個來源的通知。不傳送，也不計入額度。
- `{ "kind": "attempted", "devices": [...], "note": "…" }`：已嘗試傳送。`problem` 為空字串代表推播服務已收下，不代表您已看到；裝置已失效會被移除並記在 `problem`；沒有可通知的裝置時 `devices` 為空，`note` 會說明。

**每個人的開關。** 收件人會在「您的設定」→「通知」最下方看到「其他外掛程式的通知」，每個來源各有一個開關，預設開啟。關閉後，該來源的通知就不會傳到這個人的任何裝置。選擇會保留到下次啟動；來源暫時移除再回來時，先前的選擇仍在；刪除帳號時會一併清除。

**限制。** 每個來源每 10 分鐘最多送 10 則，同名額度由所有收件人共用；輸入無效、來源被這個人關閉的呼叫不計入，但有效呼叫即使收件人沒有任何裝置也算一則。重新啟動 Pi 後額度重新計算。Agent 工具（見上一節）與外掛程式來源使用不同的額度，互不影響。

### 5. 資料存在哪裡

| 資料 | 位置 |
| --- | --- |
| 裝置（推播網址、金鑰、名稱、語言）與通知設定 | 此 Pi 的資料庫；頁面拿不到推播網址 |
| 伺服器私密金鑰 | Pi 的金鑰保存庫；頁面、記錄檔和 Agent 都拿不到 |

## 請留意

- **鎖定畫面會顯示通知文字。** 完成通知的內容是 Agent 回答的第一行；如果不希望別人看到，請開啟「隱藏詳細內容」。
- 從備份還原時若遺失私密金鑰，所有裝置都要重新開啟一次。
- 「Alert messages」是整部 Pi 共用的項目名稱，Pi 不支援翻譯，因此維持英文。

## 開發

需要 Node.js 26.15.1 以上。

```sh
npm install
npm run check
npm test
```

安裝了 Chrome 或 Chromium 時，測試也會在真實瀏覽器中執行。測試使用本機的假推播服務，不會連到外部。

## 來源與授權

[MIT](LICENSE)。原始程式 © 2026 Jan Bureš，取自 [`b8b2aee`](https://github.com/jan-bures/pi-roam-plugins/commit/b8b2aee)，並保留原作者的提交記錄；後續修改 © 2026 tboydar。Pi Roam 是相依套件，本專案不包含它的檔案。
