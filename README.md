# SOP 錄製器

操作一遍,自動截圖,整理成一份圖文步驟。

純瀏覽器的 PWA:不需要安裝程式、不需要打包工具、沒有後端。AI 撰寫是選用功能,不接模型也能錄製、標註、匯出。

## 功能

- **螢幕擷取**:畫面有明顯變化並停下來時自動截圖,也能手動擷取。
- **浮動控制窗**:操作別的程式時,「擷取這一步」仍在最上層,可順手打備註。
- **標註與遮蔽**:紅框標重點、塗黑敏感資訊。
- **現成截圖**:拖放或貼上圖片即可成為步驟。
- **AI 初稿**:支援圖片輸入的模型為每張截圖寫標題與說明。
- **匯出**:單一 HTML,或存到資料夾(`sop.md`、`sop.html`、`images/`),不覆蓋既有檔案。

## 快速開始

需要最新版 Edge / Chrome 與任一靜態伺服器。以下用 [uv](https://docs.astral.sh/uv/):

```powershell
uv run --python 3.12 python serve.py
```

開 <http://localhost:8080>,按「開始錄製」選要示範的視窗。

更新程式後重新整理即可;安裝成 PWA 時關掉視窗再開。

## 使用到的瀏覽器功能

| 功能 | 用途 | 不支援時 |
|---|---|---|
| Screen Capture(`getDisplayMedia`) | 錄製畫面 | 仍可拖放、貼上截圖 |
| Document Picture-in-Picture | 浮動控制窗 | 按鈕停用,回本頁操作 |
| Web Worker | 背景分頁中維持取樣頻率 | — |
| Canvas | 變化偵測、標註、縮圖 | — |
| IndexedDB | 保存目前的 SOP 與截圖 | 重新整理後遺失 |
| File System Access | 匯出到資料夾 | 改用下載 HTML |
| Service Worker + Manifest | 安裝成 PWA、離線使用 | — |

網頁無法得知你在其他程式裡點了哪裡,所以自動擷取依據的是畫面變化,也沒有全域快捷鍵。

## AI 設定

| 欄位 | 說明 |
|---|---|
| Base URL | OpenAI 相容端點,通常以 `/v1` 結尾。必須用 `https://`;只有本機(`localhost`、`127.0.0.1`、`[::1]`)可用 `http://`,因為明文連線會暴露 API Key 與截圖,區域網路內的主機也一樣 |
| Model | **必須支援圖片輸入** |
| API Key | 以 `Authorization: Bearer` 送出,只存 localStorage,請用測試用 key |
| API 格式 | Chat Completions 或 Responses |
| 單次請求逾時 | 5–600 秒,預設 180 |

瀏覽器直接呼叫端點,端點(或前面的反向代理)需放行 CORS:來源 `http://localhost:8080`、`OPTIONS` 預檢、`Authorization` 與 `Content-Type` header。

截圖分批送出,每批 10 張,縮到寬 1280。中途失敗時,已完成批次的文字會保留。

## 隱私

- 螢幕分享只在你按下按鈕、並在瀏覽器對話框選定來源後開始。
- 截圖存在本機瀏覽器。只有按「AI 撰寫步驟」並確認後,才把截圖和備註送到你設定的端點。
- **敏感資訊要自己遮**,程式不會自動辨識。套用遮蔽後原圖即被取代。
- 匯出的檔案包含所有截圖,分享前請再看一次。
- 模型回傳的文字只當純文字處理,匯出時會跳脫。

## 測試

開兩個終端機:

```powershell
uv run --python 3.12 python serve.py
```

```powershell
uv run --python 3.12 python tests/mock_llm.py
```

開 <http://localhost:8080/tests/test.html>。測試用 canvas 產生的假畫面,不會要求分享螢幕。

手動走 UI:Base URL `http://localhost:4000/v1`、API Key 任意、Model 填 `mock`(行為見 [tests/mock_llm.py](tests/mock_llm.py))。

## 已知限制

- 一份 SOP 最多 60 步,一次只能編輯一份。
- 影片播放、動畫等持續變動的畫面不會自動擷取,請手動擷取。
- 不錄音,也不錄影片。
- AI 寫的內容可能看錯,需要人工核對。
- 修改 `sw.js` 的快取清單時,請一併更新 `CACHE` 版本號。

## 授權

[MIT](LICENSE)
