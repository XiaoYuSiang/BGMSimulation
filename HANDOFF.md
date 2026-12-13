# BGMSimulation 交接與低算力擴充手冊 (Handoff Guide)

本手冊專為後續接手開發者與 AI 助理設計，目標是**只需讀取極少檔案（低 Token / 低 API 消耗）**即可安全擴充發聲物件、地形與天氣。

---

## 1. AI / 工程師接手快速讀取順序（節省 Token 規範）

未來若要擴充資料或查詢內容，**請勿直接全讀大型 JSON 檔**，建議順序如下：
1. 先讀 `db/manifest.json`（< 2 KB，包含目前所有物件/地形/天氣的總數、ID 分類清單與可用合成器原型）。
2. 或直接執行查詢 CLI（只印出精簡摘要）：
   ```powershell
   python tools/db_manager.py summary
   python tools/db_manager.py query --type sound --category bird
   ```
3. 僅需閱讀 `db/schema.json` 了解欄位格式後，即可新增資料並執行同步驗證。

---

## 2. 如何無痛擴充資料（免寫 JS/DSP 程式碼）

### A. 新增第 37+ 種發聲物件
**方法 1（網頁 UI）**：在軟體左側分頁切換到「**資料庫**」→ 填寫英文 ID、中文名稱、分類、選擇現有合成原型（`archetype`）與基頻 → 點擊「新增至資料庫」，系統會自動寫入 `db/sound_objects.json` 並同步 `db/bgmsim.sqlite` 與 `db/manifest.json`。

**方法 2（CLI / JSON）**：
```powershell
python tools/db_manager.py add-sound --json '{"id":"peacock_call","name":"孔雀鳴叫","category":"bird","archetype":"bird_chirp","params":{"baseFreq":1400,"freqRange":600,"callRateSec":5.0,"burstCount":2,"noteMs":320,"timbre":"squawk"}}'
```
若要使用**真實錄音檔（WAV/MP3/OGG）**，將檔案放入 `web/assets/audio/`，並將物件的 `"archetype"` 設為 `"audio_sample"`、`"audioFile"` 設為 `"/assets/audio/your_file.wav"`，即可自動套用 3D HRTF 空間化、溫溼度空氣吸收與都普勒變速效果。

### B. 新增第 13+ 種地形環境 / 天氣
1. 在 `db/environments.json` 或 `db/weathers.json` 依 `db/schema.json` 規範追加一筆 JSON。
2. 執行以下兩行驗證並重建 SQLite 與精簡索引：
   ```powershell
   python tools/db_manager.py sync-sqlite
   python tools/db_manager.py validate
   ```

---

## 3. 14 種內建合成器原型 (`synthArchetypes`) 對照表

| `archetype` | 適用聲音類型 | 關鍵 `params` 參數 |
| :--- | :--- | :--- |
| `bird_chirp` | 鳥類啁啾、夜鶯、貓頭鷹、海鷗、斑鳩、野鴨、潛鳥 | `baseFreq`, `freqRange`, `callRateSec`, `burstCount`, `noteMs`, `timbre` (`chirp`/`trill`/`hoot`/`caw`/`squawk`/`cuckoo`/`coo`/`quack`/`loon`) |
| `insect_stridulation` | 蟋蟀、鈴蟲、蟬鳴、紡織娘、蚱蜢 | `baseFreq`, `pulseHz`, `burstCount`, `burstMs`, `callRateSec`, `qFactor` |
| `insect_wingbuzz` | 蚊子、蜜蜂、虎頭蜂、蜻蜓、獨角仙（連續振動） | `baseFreq`, `harmonicMix`, `flutterHz`, `flutterDepth` |
| `amphibian_croak` | 樹蛙、澤蛙、牛蛙、壁虎 | `baseFreq`, `formantFreq`, `callRateSec`, `burstCount`, `noteMs` |
| `wildlife_call` | 狼嚎、麋鹿、山狐、鯨歌、蝙蝠/海豚聲納、馬蹄、鹿踏葉 | `baseFreq`, `peakFreq`, `callRateSec`, `durationMs`, `timbre` (`howl`/`whale`/`sonar`/`hoof`/`steps`) |
| `wood_impact` | 啄木鳥、驚鹿竹筒、冰川裂響、落石、碎石腳步 | `baseFreq`, `qFactor`, `callRateSec`, `burstCount`, `intervalMs`, `timbre` |
| `water_texture` | 溪流、溫泉冒泡、瀑布、洞穴水滴 | `lowFreq`, `highFreq`, `bubbleRate`, `timbre` (`brook`/`waterfall`/`drip`) |
| `fire_foliage` | 營火劈啪、樹葉婆娑、流沙滑落 | `bedFreq`, `popRate`, `popFreq`, `timbre` (`fire`/`foliage`) |
| `metallic_bell` | 風鈴、古寺鐘聲、航標浮筒鐘 | `baseFreq`, `partials` (array), `decaySec`, `callRateSec`, `timbre` |
| `vehicle_motion` | 列車、螺旋槳飛機、直升機、噴射客機（強都普勒連續音） | `baseFreq`, `bladeHz` or `chugHz`, `timbre` (`plane`/`train`/`helicopter`/`jet`) |
| `melodic_wind` | 竹笛、峽谷穿風、風笛旋律 | `baseFreq`, `scaleSemitones`, `callRateSec`, `noteMs`, `breathMix` |
| `siren_horn` | 遠處警笛、燈塔霧角（強都普勒與低頻共鳴） | `timbre` (`siren`/`foghorn`), `freqLow`/`freqHigh`/`sweepHz` 或 `baseFreq`/`durationMs` |
| `plucked_resonance` | 西藏頌缽、古箏散音、古寺木魚 | `timbre` (`bowl`/`guzheng`/`mokugyo`), `baseFreq`, `decaySec`, `scaleSemitones` |
| `audio_sample` | 外部音檔或使用者本地音檔循環播放（支援都普勒變速） | 需設定物件之 `audioFile` 路徑或於 UI 掛載本地音檔 |

---

## 4. 檔案職責地圖

- `server.py` / `start.bat`：Python 3.12 標準庫本地 HTTP 伺服器與 Windows 一鍵啟動器
- `tools/db_manager.py`：資料庫驗證、SQLite 同步、低 Token 查詢與物件新增 CLI
- `db/`：`schema.json`、`manifest.json`、`sound_objects.json` (62)、`environments.json` (12)、`weathers.json` (12)、`presets.json` (6)、`user_scenes.json`、`bgmsim.sqlite`
- `music/`：本地音樂庫資料夾（支援 `GET /api/music/list`、`GET /music/<file>` HTTP Range 串流、`POST /api/music/upload`、`DELETE /api/music/<file>`）
- `web/js/audio/`：`acoustics.js`（聲學物理與 IR 生成）、`synthEngine.js`（14 類合成器 + 本地音檔支援）、`weatherEngine.js`（12 種天氣混音）、`musicEngine.js`（即時音訊擷取與內嵌音樂混響/3D 虛擬音箱）、`spatialEngine.js`（HRTF 空間引擎與雙卷積 crossfade）、`wavRecorder.js`（立體聲 WAV 錄製）
- `web/js/sim/`：`motionEngine.js`（6 種 3D 軌跡）、`randomizer.js`（全場景與局部隨機生成器）
- `web/js/ui/`：`stageCanvas.js`（俯視雷達 / 3D 等軸透視舞台）、`irCanvas.js`（IR 衰減曲線與立體聲電平表）、`panels.js`（目錄/地形/天氣/屬性控制面板）
- `tests/test_db_and_server.py`：資料庫規格、SQLite 同步與 HTTP API 自動化整合測試
