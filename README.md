# Depth Studio Web V11.2

網站版與 iPhone App **1.9.1（`DepthStudio-iOS` commit `396a4d2`）** 功能相同。修改範圍只有本 repo（`DepthStudio`）；iOS 專案只作比對。

## V11.2 更新（同步 App 1.9.0／1.9.1，DepthStudio-Claude-V2）
- **深度曲線寬高分別調整**：03 選取「深度曲線圖」並開啟排版時，曲線四邊與四角出現手柄。邊中點只改寬或高（對邊固定，旋轉後依曲線自己的軸），角落與雙指縮放保持比例；寬高各限制在預設的 0.5–3 倍。文字與圓點不會被拉伸變形。預設1／2 會記住寬高，「重設此項目」回到預設寬高；舊設定沒有寬高時與 V11.1 逐像素相同。
- **出水後隱藏所有數據**（預設關閉）：手錶數據依目前選取的潛次與同步偏移、手動節點依「回到水面」，從出水那一格起整組 HUD 不顯示（主預覽、浮動預覽、輸出一致）。無法判斷出水時間時顯示提醒並保留 HUD。
- **顯示 Reels 安全區**（兩種模式，預設關閉）：依 Instagram Reels **一般貼文**的 9:16 畫面畫出 L 形範圍（1080×1920：上 250、下 420、左 70、右 55；右下的按鈕欄寬 200、從 y 860 開始），超出的欄位加橘色外框。只在編輯預覽顯示，不會進到浮動預覽與輸出影片；非 9:16 時顯示提示。Instagram 沒有公布一般貼文的數值，這裡取公開量測中較嚴格的一組（Meta 的 14%／35%／6% 是廣告規範）。數值在 `hud-engine.js` 的 `ReelsSafeArea`，與 iOS、Android 相同。
- 曲線放到很大時，HUD 畫布最多 1600 萬像素（編輯預覽 800 萬），超過時降低該欄位的繪製解析度，避免手機瀏覽器記憶體不足；一般大小不受影響。
- 測試：`tests/version19.test.mjs`、`tests/e2e-v112.cjs`（瀏覽器兩輪；`--part` 可分段同時執行）。

# 先前版本：Depth Studio Web V11.1

## V11.1 更新（同步 App 1.7.1–1.8.3）
- **國家選項（1.7.1）**：移除「中華民國」；舊設定的 `roc` 自動改為中華台北。
- **泳池累積距離（1.7.3）**：數值、單位「M」與「DISTANCE」標籤為同一區塊。
- **深度變化速度（1.8）**：每個樣本的速度取前後兩段斜率（依間距加權），樣本之間線性內插；超過 10 秒的資料缺口不平滑。HUD 顯示無正負號、無條件捨去到 0.1 m/s。
- **水溫單位（1.8）**：UDDF 的 Kelvin 換算為 °C，只接受 −10～60 °C。
- **02 資料來源（1.8）**：「手錶數據／手動節點（無需手錶）」。手動節點輸入實際最大深度與三個時間（開始下潛、抵達最大深度、回到水面），HUD 深度與速率依此推算（摘要標示「推算」，水溫不顯示）。
- **平均速率（1.8）**：下潛、上升、整體平均速率（手錶摘要與手動節點）。
- **宣告深度與 Early Turn（1.8.1）**：02 的選填欄位；深度指示計顯示「宣告 X m」，手錶下潛到 Early Turn 深度時出現黃色標記並保留到潛水結束；手動節點在實際最大深度小於宣告深度時於最深節點顯示 Early Turn。
- **深度指示計左右鏡像（1.8）**：03 選擇「垂直深度指示計」時出現開關。
- **預覽影像（1.8）**：手機版浮動預覽有小／中／大三種尺寸，可拖曳移動，並有自己的播放鍵與時間軸。
- **輸出（1.8.2）**：輸出中可「取消輸出」（不產生影片）；完成時顯示「耗時：MP4 完成 X 秒」。App 的背景輸出（iOS 26）網頁沒有對應功能，輸出期間請保持瀏覽器在前景。

# 先前版本：Depth Studio Web V11.0

## V11.0 更新（同步 App 1.6／1.7）
- **電腦版／手機版**：右上「版型」按鈕切換，標示目前版型；切換時模式、已匯入素材、播放位置、同步偏移與 HUD 狀態都保留。第一次開啟依視窗寬度選擇（< 820 px 為手機版），手動切換後記住偏好。手機版為直式單欄、按鈕與滑桿加大，並有浮動「預覽影像」。
- **說明文字預設隱藏**：右上「?」顯示／隱藏（不存檔，每次開啟都隱藏，與 App 相同）。
- **高影格率輸出**：保留來源影格率（最高 120 FPS；4K 級輸出最高 60 FPS）；超過 30 FPS 且超出 H.264 能力時優先 HEVC。瀏覽器或輸出規格需要降幀時，**輸出前**跳出提醒，確認後才輸出；輸出後檢查影格率，低於預期 85% 視為失敗。
- **HUD 欄位（1.7）**：數值與標籤合併為一個區塊（潛水時間、水溫、深度變化速度；閉氣時間、目前趟次、估算速率）；移除深度的品牌文字、影片時間、曲線標題、裝置名稱、最大深度，以及泳池的品牌文字、蕉流自潛設計、總距離。
- **拖曳（1.7）**：文字欄位外加 18 px 觸控範圍（曲線與指示計不加），點在欄位本身優先、其次最近的欄位；吸附距離固定 6 px（各版型相同）；曲線與深度指示計在文字下層；觸控拖曳欄位時頁面不捲動。
- **同步（1.7）**：移除誤差驗證表與「請先匯入影片」提示。
- **Garmin 多潛 FIT（1.7）**：自動切成單次潛水（≥1.2 m 開始、<0.6 m 結束），預設顯示最深的一潛，02 有「選擇潛水」，切換會重設同步；最大深度改用最深的 dive summary（與樣本相差 ≤1 m 才採用）。

# 先前版本：Depth Studio Web V10.0

網站版與 iPhone App 1.5.1（`rs963258741-alt/DepthStudio-iOS`）功能相同；介面依電腦全螢幕操作設計（預覽固定在左側、設定兩欄）。

## V10.0：完整移植 App 1.5.1 的功能
**兩種模式共用**
- 輸出版型：原始／1:1／4:5／9:16／16:9，預覽與輸出都是置中填滿裁切。
- 依來源畫質輸出：像素量等於來源（最高 4K UHD），例如 4K 來源 9:16 = 2160×3840、1080P 來源 9:16 = 1080×1920；來源超過 60 fps 時輸出 60 fps。
- 輸出影片（另存新檔）：`原始檔名_DepthStudio.mp4`、`_02`、`_03`…，原始影片不會被修改；進度顯示預估剩餘時間。
- HUD 尺寸以畫面短邊為基準，預覽與輸出用同一套繪製程式（`hud-engine.js`），所以每種版型的比例都一致。
- 拖曳 HUD 欄位時先吸附畫面正中央，再吸附其他欄位；「開啟任意排版」開關與預覽的「排版」按鈕同步。
- 每個欄位可設定字體顏色（調色盤）、陰影、對比，可「套用到所有欄位」或「重設此欄位樣式」。
- 「將目前排版設為預設1／2」與「預設1／預設2」；「恢復預設位置」回到預設1，「改回原廠預設」清除預設1。

**深度潛水**
- 區塊順序：01 匯入 → 影像與 HUD 預覽 → 02 潛水紀錄摘要與時間同步 → 03 外觀 → 04 顯示 → 05 姓名 → 06 輸出。
- 時間同步 Smart Sync（數據時間 = 影片時間 − 偏移）：智慧同步（設定影片抵達最大深度時間）、進階同步（開始下潛／回到水面驗證，0–1 秒良好、≤3 秒微調、>3 秒重新確認）、手動同步（滑桿 ±120 秒、輸入 ±3600 秒、±0.1／±1、自動對齊、雙時間軸拖曳、任意兩點定位）。
- 「M」併入即時深度數值（右下角），新增垂直深度指示計（METERS 刻度、目前深度與最大深度標記）。
- 潛水紀錄開始前與結束後隱藏即時欄位（與 App 相同）。

**泳池平潛**
- 速率以 0.1 秒為單位：各段總距離仍等於標記節點，段內速率自然浮動（約 ±0.01～0.3 m/s）。
- AI 即時速率分析：網頁以區塊比對光流估算選手相對泳池背景的移動（App 使用 Apple Vision；瀏覽器沒有 Vision，故以同樣的「選手相對背景」原理實作），分析前顯示干擾提醒。
- 時間輸入支援全形數字、分／秒；超過影片長度的時間不套用；三段式時間會判斷是否為 分:秒:小數；出發／出水超出影片時顯示警告。
- 「M」併入累積距離數值（共 15 個欄位）。

**與 App 的差異（只有介面）**
- 電腦版預覽固定在畫面左側，隨時可見，因此不另外提供 App 的「預覽影像」浮動視窗與固定預覽。
- 鍵盤：空白鍵播放／暫停、←／→ 約一格、Shift＋←／→ 0.5 秒。
- 輸出完成後以瀏覽器下載新檔案（App 為存到照片）。

## 部署檔案
根目錄需包含：`index.html`、`flags.js`、`hud-engine.js`、`pool-timeline.js`、`depth-core.js`、`export-pipeline.js`、`studio-ui.js`、`depth-hud.js`、`pool-hud.js`、`pool-motion.js`、`depth-mode.js`、`pool-mode.js`、`fit-import.js`、`assets/jiaoliu-logo.webp`。

## 測試
- 單元測試：`node --test tests/*.mjs`（含 1.8 的 `tests/version18.test.mjs`）
- 完整功能測試（Playwright＋ffmpeg＋Pillow）：在根目錄執行 `python3 -m http.server 8765`，再執行 `MEDIABUNNY_FILE=<mediabunny.mjs 路徑> node tests/e2e-web.cjs 5`。

---

# 先前版本：Depth Studio Web Preview V8.18

## V8.18 basis
- Uses the complete V8.17 project supplied for this revision.
- Keeps the Garmin FIT importer in `fit-import.js` and the existing UDDF/XML import branch unchanged.
- Keeps the existing HUD, interpolation, editing controls, OPFS chunked MP4 writing, `Mp4OutputFormat({ fastStart: false })`, MP4 container checks, and video/audio track verification.
- Retains only the direct-file download route already confirmed by the user: `URL.createObjectURL(completedFile)` assigned to the download anchor with its `download` filename.
- The completed-file anchor is labelled **輸出影片**. The initial button labelled **輸出高畫質影片（至少 4K）** remains the action that starts video generation; it is not a second download route.
- Removes the Service Worker streaming download, iPhone share-sheet download option, and manual previous-export recovery button. Export no longer waits for a Service Worker before starting.
- Attempts to unregister the legacy Depth Studio `sw.js` worker when the page loads. `sw.js` is retained unchanged in this archive but is not registered or used by V8.18.
- The export error handler still attempts an automatic recovery of the current output if an error occurs after OPFS writing; any recovered result uses the same single **輸出影片** link.

## V8.17 changes retained
- Adds Garmin FIT import through a separate `fit-import.js` module; the FIT SDK is loaded only when a `.fit` file is selected.
- Uses Garmin’s official `@garmin/fitsdk` JavaScript decoder, pinned to version `21.222.0`.
- Validates the FIT header, total size and CRC with the SDK before decoding messages.
- Reads time-stamped `recordMesgs` depth samples and uses `diveSummaryMesgs` for Garmin-reported average / maximum depth when available.
- Keeps the existing UDDF XML parsing branch unchanged; `.uddf` and `.xml` continue through the original parser.
- Rejects FIT files without at least two valid time-stamped depth samples before replacing the active dive data.

## V8.16 MP4 validation retained
- Validates top-level ISO-BMFF/MP4 boxes (`ftyp`, `mdat`, `moov`) and their boundaries.
- Allows the valid `moov`-after-`mdat` layout used by `fastStart: false`.
- Reopens the finished MP4 with Mediabunny and checks the video track, codec decodability, output dimensions, sampled packet count, and audio-track retention when the source has audio.
- Compares OPFS final file size against the final written position.
- Does not expose an output file as complete when verification fails.

## Exporting a Garmin FIT file
- Garmin Connect website: open the specific dive activity, open its settings menu, then choose `Export File`.
- Garmin Dive app: open `You` → `Dive Logs` → the dive → the three-dot menu → `Export Dive as FIT File`.
- Use the single-dive `.FIT` file. ZIP archives, CSV exports, and wellness FIT files are not the intended input for this importer.
- The Garmin FIT export may omit some data that is visible in Garmin Dive; missing temperature samples are left blank rather than estimated.

## Deployment
- The deployed app needs `index.html` and `fit-import.js` in the same project root.
- `sw.js` is retained in this archive but is no longer used by V8.18. It does not need to be registered or modified.
- `tests/` contains development tests and is not required for the live page. It is safe to keep in the repository.

## Validation
- Run FIT normalizer unit tests with: `node --test tests/fit-import.test.mjs`.
- The FIT parser loads Garmin’s pinned browser ESM package from jsDelivr only when a `.fit` file is selected, so the first FIT import requires an internet connection.
- Static syntax checks and all 9 FIT normalizer unit tests pass in the build environment.
- A real Garmin FIT file and iPhone Safari were not available for end-to-end testing in this revision. The final export/download should still be verified on the target iPhone.
