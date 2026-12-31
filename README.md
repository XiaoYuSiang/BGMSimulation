# BGMSimulation — 3D 雙聲道立體聲環境音模擬與製作工作室

專為自然環境音景（Soundscape）與立體聲背景音設計的即時 3D 雙耳空間模擬軟體，支援 **獨立桌面 App 執行檔**、**自動保存最後狀態**、**省電休眠模式**、**伺服器音樂歌單持久化** 以及 **外部 AI Agent 控制 API**。建議佩戴 **立體聲耳機**，即可體驗真實的 HRTF 雙耳空間定位、3D 高度與方位感、物理都普勒效應、溫溼度空氣吸收及地形混響。

---

## 快速安裝與自動配置（GitHub 下載後立即使用）

### 方式一：免安裝獨立桌面 App（最簡單，推薦）
1. 前往 GitHub **Releases** 頁面下載對應系統的執行檔（Windows 下載 `BGMSimulation.exe`）。
2. 直接雙擊執行 `BGMSimulation.exe`！
   - **自動配置**：首次啟動會自動偵測電腦的作業系統、CPU 核心數與記憶體大小，套用最適合的畫布解析度、天氣粒子密度與混響品質，並於本機建立可寫入的資料庫與音樂目錄（若在執行檔旁建立 `portable.flag` 空檔案，則會自動轉為綠色隨身版 `BGMSimulation_Data/`）。
   - **原生視窗**：自動以無邊框原生 App 視窗開啟（預設連接埠 `16350`），並啟用免點擊自動播放支援供外部 Agent 直接播放音樂。

### 方式二：從原始碼下載 / `git clone` 後一鍵自動配置
本專案運行時期 **零第三方套件依賴**（僅使用 Python 標準庫與瀏覽器 Web Audio API）：
- **Windows**：雙擊 [`setup_and_run.bat`](setup_and_run.bat)（或 [`start.bat`](start.bat)），若電腦沒有 Python 會自動透過 `winget` 安裝 Python 3.12、同步資料庫、偵測硬體規格並開啟桌面視窗。
- **macOS / Linux**：
  ```bash
  chmod +x setup_and_run.sh
  ./setup_and_run.sh
  ```

### 方式三：Android 手機獨立離線版（APK，支援 Android 10–15+ / Zenfone 9 Android 14）
本專案內建完整 Android 原生外殼專案（[`android/`](android/)，`minSdk 29` / `targetSdk 35`），無需在手機安裝 Python，完全離線內含全部 109 音效、26 種實地鳥鳴、18 地形與 12 天氣：
- **鎖屏背景播放與能耗優化**：採 Android 14+ 前景媒體服務（`FOREGROUND_SERVICE_MEDIA_PLAYBACK` + 鎖屏通知控制列）、行動端 `latencyHint: 'playback'`、`irMaxDurationSec = 2.4s`、前景 30fps 節流，以及**鎖屏後自動 0fps 停繪 Canvas**。
- **取得 APK**：推送至 GitHub 後，前往倉庫的 **Actions → Build Android APK** 下載最新 Artifact `BGMSimulation-Android-APK`（`BGMSimulation-android.apk`）直接安裝；或在有 JDK 17 + Android SDK 的本機執行：
  ```bash
  python android/sync_web_assets.py
  cd android && gradle assembleDebug
  ```

---

## 核心功能一覽

- **109 種 3D 發聲物件（14 類程序化合成原型 + 26 種公開鳥鳴實地錄音 + 本地音檔掛載）**：涵蓋鳥類（26 種，覆蓋全部 18 個環境並採用公開授權實地鳥鳴錄音）、蟲鳴（11 種）、野生與兩棲／海洋鯨豚（34 種）、水域自然與 5 種樹種風拂聲（23 種）以及人文、空靈吟唱與長冷卻移動載具（15 種），支援高斯／普瓦松隨機分佈與群聚呼應＋自然休止期生態節奏；亦可為任一物件掛載本地 `.wav` / `.mp3` / `.ogg` 實地錄音。
- **18 種地形環境混響、12 組精選預設與動態生態系統**：包含溫帶森林、幽靜竹林、高山峽谷、礁岩海岸、沼澤濕地、鐘乳石洞穴、開闊草原、高山靜湖、熱帶雨林、荒漠沙丘、日式枯山水庭園、雪地松林山脊、珊瑚礁潟湖沙灘、火山地熱溫泉谷、非洲稀樹草原、北歐冰河峽灣、遠古紅杉巨木林、海蝕迴響石窟（內建海瑟音靈感洞穴預設 `hysilens_siren_cave`，自動配置 3D 虛擬音箱與單曲循環）；即時生成 3 頻段（低/中/高）立體聲脈衝響應（IR），雙卷積無縫交叉淡入淡出，並內建 `BiomeEcologyEngine` 支援切換地形自動載入常駐自然聲景與普瓦松動態野生動物進出模擬。
- **12 種可調強度立體聲天氣層（擬真物理合成）**：微風、狂風、毛毛細雨、傾盆大雨、雷鳴閃電、飄雪寂靜、冰雹、海浪拍岸（三階段連綿湧浪＋拍碎＋退潮砂礫嘶嘶尾音）、驚濤駭浪、盛夏熱浪、暴風雪、山嵐薄霧，採用雙聲道去相關與普瓦松隨機陣風／雨點／雷鳴，皆可多層疊加並獨立調整 `0–100%` 強度。
- **溫溼度聲學物理模擬與真實 3D 都普勒**：依 ISO 9613-1 計算音速、空氣高頻吸收與混響尾音；支援 6 種 3D 移動軌跡與即時都普勒頻偏。
- **💾 關閉自動保存最後記錄作為預設**：程式異動與關閉時會自動將地形、天氣、溫溼度、物件位置／軌跡、混響／都普勒、生態設定與音樂設定寫入 `db/last_state.json`（gitignored），下次啟動直接恢復上次狀態。
- **🎵 內嵌音樂混響系統與伺服器歌單持久化（Music Reverb Deck）**：支援即時擷取瀏覽器分頁/系統播放中的音樂（自動靜音原分頁防回授）、音訊輸入裝置連線，或上傳音檔至 [`music/`](music/README.txt)（自動寫入 `music/playlist.json` 持久化歌單與上次播放曲目，重開免重拉！）並透過 HTTP `206` Range 串流播放；自由切換「立體聲混響」或「3D 虛擬音箱」並調整乾濕比（Dry/Wet）與純濕聲（Wet-Only）。
- **💤 全系統省電「暫停運行」模式與右下角系統匣常駐**：除暫停音樂外，頂部工具列提供「`💤 暫停運行`」（停止都卜勒計算、移動、生態模擬與 60fps 動畫）及「`🔽 縮至系統匣`」（背景隱藏並保留音訊與 Agent 服務）；在 Windows 桌面模式直接點右上角 `X` 關閉視窗時，程式會自動存檔並縮小至右下角系統匣待命，左鍵點圖示可隨時重開，右鍵選單可完全結束。
- **立體聲 WAV 匯出與低 Token 雙軌資料庫**：支援即時雙聲道 `.wav` 錄音下載、JSON + SQLite（`db/bgmsim.sqlite`）同步架構與精簡 `db/manifest.json`，詳見 [`HANDOFF.md`](HANDOFF.md) 與 [`AGENTS.md`](AGENTS.md)。

---

## 🤖 外部 AI Agent 控制 API（`/api/agent/*`）

BGMSimulation 內建本機 REST API 與 SSE 即時橋接（預設 `http://127.0.0.1:16350`），讓其他 AI Agent 可直接幫你查詢狀態、播放/暫停音樂、切換場景或控制省電休眠：

```bash
# 查詢即時狀態與伺服器音樂庫
curl http://127.0.0.1:16350/api/agent/status

# 依檔名關鍵字搜尋並播放音樂（可同時開啟循環、音量與 3D 虛擬音箱）
curl -X POST http://127.0.0.1:16350/api/agent/music/play \
  -H "Content-Type: application/json" \
  -d '{"query":"cave","loop":true,"volume":0.8,"mode":"spatial3d"}'

# 暫停 / 恢復 / 停止 / 上下首
curl -X POST http://127.0.0.1:16350/api/agent/music/pause
curl -X POST http://127.0.0.1:16350/api/agent/music/resume
curl -X POST http://127.0.0.1:16350/api/agent/music/stop

# 切換預設場景或進入/離開省電休眠
curl -X POST http://127.0.0.1:16350/api/agent/scene \
  -H "Content-Type: application/json" \
  -d '{"presetId":"hysilens_siren_cave"}'
curl -X POST http://127.0.0.1:16350/api/agent/engine \
  -H "Content-Type: application/json" \
  -d '{"action":"pause"}'
```

完整端點清單與 PowerShell 範例請參閱 [`HANDOFF.md`](HANDOFF.md) 與 [`AGENTS.md`](AGENTS.md)。

---

## 自行打包桌面執行檔（Developers）

```powershell
pip install -r requirements-build.txt
python build/build_app.py
# 輸出檔案位於 dist/BGMSimulation.exe (Windows) 或 dist/BGMSimulation (macOS/Linux)
```

## 自動化測試

```powershell
python tools/db_manager.py validate
python tests/test_db_and_server.py
```

## 音效素材版權與出處（Audio Credits）

- 本專案之程式碼採用 [MIT License](LICENSE) 釋出。
- 內建的 26 種鳥鳴實地錄音素材取自 **Wikimedia Commons** 公開資料庫（僅收錄 `Public Domain` / `CC0` / `CC BY` / `CC BY-SA`，無 `NC` 或 `ND` 限制），完整原作者、來源連結、授權條款與裁剪/濾波改作紀錄請參閱 [`AUDIO_CREDITS.md`](AUDIO_CREDITS.md) 與 [`web/assets/audio/birds/ATTRIBUTION.json`](web/assets/audio/birds/ATTRIBUTION.json)。
