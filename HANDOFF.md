# BGMSimulation 交接與低算力擴充手冊 (Handoff Guide)

本手冊專為後續接手開發者與 AI 助理設計，目標是**只需讀取極少檔案（低 Token / 低 API 消耗）**即可安全擴充發聲物件、地形、天氣與外部 Agent 整合。

---

## 1. AI / 工程師接手快速讀取順序（節省 Token 規範）

未來若要擴充資料或查詢內容，**請勿直接全讀大型 JSON 檔**，建議順序如下：
1. 先讀 `AGENTS.md` 與 `db/manifest.json`（~3.2 KB，須維持 `< 4096` bytes，包含目前所有物件/地形/天氣/預設總數、ID 分類清單與可用合成器原型）。
2. 或直接執行查詢 CLI（只印出精簡摘要）：
   ```powershell
   python tools/db_manager.py summary
   python tools/db_manager.py query --type sound --category bird
   ```
3. 僅需閱讀 `db/schema.json` 了解欄位格式後，即可新增資料並執行同步驗證。

---

## 2. 最新功能總覽與架構亮點

### A. 109 種發聲物件、26 種實地鳥鳴與隨機分佈
- **真實鳥鳴錄音**：內建 26 種來自 **Wikimedia Commons** 的鳥鳴實地錄音（`web/assets/audio/birds/*.mp3`，44.1 kHz mono 96 kbps，合計約 1.2 MB），覆蓋全部 18 個環境且嚴格限定 PD/CC0/CC BY/CC BY-SA。完整出處請參閱 [`AUDIO_CREDITS.md`](AUDIO_CREDITS.md) 與 `web/assets/audio/birds/ATTRIBUTION.json`；可使用 `tools/fetch_bird_audio.py` 重建或擴充。
- **物理隨機節奏**：`web/js/audio/synthEngine.js` 支援 Box-Muller **Gaussian**、**Poisson / Exponential**（營火劈啪、鯨豚發聲與躍水、水滴等）與 **organic** 生態呼應＋自然休止期分佈。
- **海洋鯨豚、5 種樹種風拂聲與交通載具冷卻**：補齊虎鯨、白鯨、抹香鯨、鯨魚躍水/噴氣、松針/闊葉/白楊/竹葉/棕櫚受風聲；大型移動載具（火車、螺旋槳飛機、直升機、噴射客機、救護車）採長半徑 `linear_loop` 與 Poisson `passCooldownSec` 避免不合理高頻循環。
- **Windows 10 Emoji 安全**：全資料庫圖示皆限定 `< U+1F9C0` 且無 ZWJ（`\u200d`），由 `test_07` 自動檢查避免豆腐塊（`▯`）。

### B. 18 種環境、`BiomeEcologyEngine` 與海蝕迴響石窟
- 新增 5 個天然環境與預設（珊瑚礁潟湖沙灘、火山地熱溫泉谷、非洲稀樹草原、北歐冰河峽灣、遠古紅杉巨木林）以及「**海蝕迴響石窟**」（`hysilens_siren_cave` 預設，附 `musicPreset` 自動配置 3D 虛擬音箱與單曲循環，供使用者自行載入音樂體驗；不內建任何商業版權音檔）。
- `web/js/sim/ecologyEngine.js` 提供純自然 `biomeEcology`（不含 `human_moving`）：切換地形自動載入常駐自然聲景，並以 Poisson 間隔模擬野生動物隨機來訪與離開。
- `web/js/audio/weatherEngine.js` 採用雙聲道去相關與長迴圈 noise buffer（`.loop = true`），實現三階段連綿海浪拍岸、陣風、雨點與滾雷。

### C. 狀態持久化與伺服器歌單持久化
- **關閉自動保存最後記錄 (`db/last_state.json`)**：透過 `GET/POST/DELETE /api/state/last`，在狀態異動（節流 1.2s）與關閉視窗（`pagehide` / `beforeunload` / `visibilitychange` `sendBeacon`）時自動存檔。下次開啟優先恢復上次的地形、天氣、溫溼度、發聲物件、聽者朝向、混響/都普勒設定、生態參數與音樂設定，無記錄時才退回 `presets[0]`。（已加入 `.gitignore`，不會誤提交至 Git。）
- **伺服器音樂歌單持久化 (`music/playlist.json`)**：上傳至伺服器的音檔會立即寫入 `music/playlist.json`（保留順序、`addedAt`、`lastTrackName`），重啟自動與 `music/` 實體檔案對帳同步，使用者無需每次重拉音檔。（已由 `music/*` 自動忽略。）

### D. 全系統省電「暫停運行」模式（Hibernate）
- 頂部工具列新增 **`💤 暫停運行`** 按鈕（`#btnPauseEngine`）。
- 啟動後會：
  1. `cancelAnimationFrame(rafId)`：徹底停止都卜勒計算、物體移動、生態引擎、60fps Canvas 動畫與 VU 表更新。
  2. 暫停 `AudioContext` 與音樂播放器，並在畫布繪製一次靜態休眠提示卡片（`stage.renderSuspendedOverlay()`）。
  3. `synthEngine.js`（`scheduleLoop`）與 `weatherEngine.js`（`scheduleRand`）在 `audioCtx.state !== 'running'` 時自動跳過發聲排程，避免背景 CPU 消耗與恢復爆音。
- 休眠期間外部 Agent API 的 SSE 連線仍維持零 CPU 待命，收到播放/切換指令可自動喚醒。

### E. 外部 AI Agent 控制 API（`/api/agent/*`）
桌面啟動器 `app_launcher.py` 已加上 `--autoplay-policy=no-user-gesture-required`，外部 Agent 可直接透過本機 HTTP API（預設 `http://127.0.0.1:16350`）操控播放音樂、切換場景與休眠/喚醒：

| 方法與端點 | 說明與常用 Body |
| :--- | :--- |
| `GET /api/agent/status` | 查詢即時狀態、已連線 UI 數量、`music/` 歌單與全部端點 |
| `GET /api/agent/events` | 前端即時 SSE 事件串流（`text/event-stream`） |
| `GET /api/agent/commands/poll?since=0` | 輪詢備援與自動化測試介面 |
| `POST /api/agent/heartbeat` | 前端上報目前播放與系統狀態 |
| `POST /api/agent/music/play` | `{"query":"歌名關鍵字"}` 或 `{"name":"檔名.mp3","loop":true,"volume":0.8,"mode":"spatial3d","wakeIfPaused":true}` |
| `POST /api/agent/music/pause` | 暫停音樂（可空 body） |
| `POST /api/agent/music/resume` | 恢復音樂播放（可自動喚醒休眠） |
| `POST /api/agent/music/stop` | 停止並歸零播放位置 |
| `POST /api/agent/music/next` / `/prev` | 切換下一首 / 上一首 |
| `POST /api/agent/music/config` | 調整 `{volume, dryLevel, reverbSendLevel, wetOnly, loop, mode, speakerPos}` |
| `POST /api/agent/scene` | `{"presetId":"hysilens_siren_cave"}` 或 `{"environmentId":"bamboo_grove","tempC":20,"humidity":70}` |
| `POST /api/agent/engine` | `{"action":"pause" | "resume" | "toggle" | "suspend"}` |

PowerShell 呼叫範例：
```powershell
# 查詢狀態與歌單
Invoke-RestMethod http://127.0.0.1:16350/api/agent/status

# 依關鍵字搜尋並循環播放音樂（會自動從省電休眠喚醒）
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:16350/api/agent/music/play `
  -ContentType "application/json" `
  -Body '{"query":"song","loop":true,"volume":0.8,"mode":"spatial3d"}'

# 暫停運行進入省電休眠
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:16350/api/agent/engine `
  -ContentType "application/json" `
  -Body '{"action":"pause"}'
```

---

## 3. 如何無痛擴充資料（免寫 JS/DSP 程式碼）

### A. 新增發聲物件
**方法 1（網頁 UI）**：左側分頁切換到「**資料**」→ 填寫英文 ID、中文名稱、分類、合成原型（`archetype`）與基頻 → 點擊「新增至資料庫」。

**方法 2（CLI / JSON）**：
```powershell
python tools/db_manager.py add-sound --json '{"id":"peacock_call","name":"孔雀鳴叫","category":"bird","archetype":"bird_chirp","params":{"baseFreq":1400,"freqRange":600,"callRateSec":5.0,"burstCount":2,"noteMs":320,"timbre":"squawk"}}'
```
若要使用真實錄音檔，將檔案放入 `web/assets/audio/`，設定 `"archetype": "audio_sample"` 與 `"audioFile": "/assets/audio/your_file.wav"`。

### B. 新增地形環境 / 天氣
1. 在 `db/environments.json` 或 `db/weathers.json` 依 `db/schema.json` 規範追加（記得補上純自然 `biomeEcology` 與安全 Emoji）。
2. 執行同步與驗證：
   ```powershell
   python tools/db_manager.py sync-sqlite
   python tools/db_manager.py validate
   python tests/test_db_and_server.py
   ```

---

## 4. 14 種內建合成器原型 (`synthArchetypes`) 對照表

| `archetype` | 適用聲音類型 | 關鍵 `params` 參數 |
| :--- | :--- | :--- |
| `bird_chirp` | 鳥類啁啾、夜鶯、貓頭鷹、海鷗、斑鳩、野鴨、潛鳥 | `baseFreq`, `freqRange`, `callRateSec`, `burstCount`, `noteMs`, `timbre` |
| `insect_stridulation` | 蟋蟀、鈴蟲、蟬鳴、紡織娘、蚱蜢 | `baseFreq`, `pulseHz`, `burstCount`, `burstMs`, `callRateSec`, `qFactor` |
| `insect_wingbuzz` | 蚊子、蜜蜂、虎頭蜂、蜻蜓、獨角仙（連續振動） | `baseFreq`, `harmonicMix`, `flutterHz`, `flutterDepth` |
| `amphibian_croak` | 樹蛙、澤蛙、牛蛙、壁虎 | `baseFreq`, `formantFreq`, `callRateSec`, `burstCount`, `noteMs` |
| `wildlife_call` | 狼嚎、麋鹿、山狐、鯨豚、海獅、蝙蝠、馬蹄、獅吼 | `baseFreq`, `peakFreq`, `callRateSec`, `durationMs`, `timbre`, `timingDist` |
| `wood_impact` | 啄木鳥、驚鹿竹筒、冰川裂響、落石、碎石腳步 | `baseFreq`, `qFactor`, `callRateSec`, `burstCount`, `intervalMs`, `timbre` |
| `water_texture` | 溪流、溫泉冒泡、瀑布、洞穴水滴、岸邊海浪 | `lowFreq`, `highFreq`, `bubbleRate`, `timbre`, `timingDist` |
| `fire_foliage` | 營火劈啪、5 種樹種風拂聲、草原風聲、流沙滑落 | `bedFreq`, `popRate`, `popFreq`, `timbre`, `timingDist` |
| `metallic_bell` | 風鈴、古寺鐘聲、航標浮筒鐘 | `baseFreq`, `partials`, `decaySec`, `callRateSec`, `timbre` |
| `vehicle_motion` | 列車、螺旋槳飛機、直升機、噴射客機（長冷卻都普勒） | `baseFreq`, `bladeHz` or `chugHz`, `timbre` |
| `melodic_wind` | 竹笛、峽谷穿風、風笛旋律、洞穴空靈吟唱 | `baseFreq`, `scaleSemitones`, `callRateSec`, `noteMs`, `breathMix` |
| `siren_horn` | 遠處警笛、燈塔霧角（強都普勒與低頻共鳴） | `timbre` (`siren`/`foghorn`), `freqLow`/`freqHigh`/`sweepHz` 或 `baseFreq` |
| `plucked_resonance` | 西藏頌缽、古箏散音、古寺木魚 | `timbre` (`bowl`/`guzheng`/`mokugyo`), `baseFreq`, `decaySec`, `scaleSemitones` |
| `audio_sample` | 外部音檔（26 種鳥鳴 MP3）或使用者本地音檔播放 | 需設定 `audioFile` 路徑或於 UI 掛載本地音檔 |

---

## 5. 檔案職責地圖

- `app_launcher.py` / `server.py` / `start.bat`：桌面原生視窗啟動器（預設埠 `16350`）、Python 標準庫 HTTP/SSE 伺服器與 Windows 一鍵啟動器
- `tools/db_manager.py` / `tools/fetch_bird_audio.py`：資料庫驗證同步 CLI 與鳥鳴素材抓取轉檔腳本
- `db/`：`schema.json`、`manifest.json` (< 4 KB)、`sound_objects.json` (109)、`environments.json` (18)、`weathers.json` (12)、`presets.json` (12)、`user_scenes.json`、`last_state.json`（執行期自動產生，gitignored）、`bgmsim.sqlite`（gitignored）
- `music/`：本地音樂庫資料夾（支援 HTTP Range 206 串流與 `playlist.json` 持久化索引）
- `AUDIO_CREDITS.md` / `web/assets/audio/birds/`：26 種鳥鳴實地錄音授權清冊與 MP3 音檔
- `web/js/audio/`：`acoustics.js`、`synthEngine.js`、`weatherEngine.js`、`musicEngine.js`、`spatialEngine.js`、`wavRecorder.js`
- `web/js/sim/`：`motionEngine.js`、`ecologyEngine.js`、`randomizer.js`
- `web/js/ui/`：`stageCanvas.js`、`irCanvas.js`、`panels.js`
- `tests/test_db_and_server.py`：11 項自動化整合測試（涵蓋資料庫、Range 串流、鳥鳴、Emoji、生態、狀態持久化、歌單持久化與 Agent API）
