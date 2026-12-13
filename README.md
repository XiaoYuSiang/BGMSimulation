# BGMSimulation — 3D 雙聲道立體聲環境音模擬與製作工作室

專為自然環境音景（Soundscape）與立體聲背景音設計的即時 3D 雙耳空間模擬軟體，支援 **獨立桌面 App 執行檔** 與 **下載後依電腦硬體規格自動配置**。建議佩戴 **立體聲耳機**，即可體驗真實的 HRTF 雙耳空間定位、3D 高度與方位感、物理都普勒效應、溫溼度空氣吸收及地形混響。

---

## 快速安裝與自動配置（GitHub 下載後立即使用）

### 方式一：免安裝獨立桌面 App（最簡單，推薦）
1. 前往 GitHub **Releases** 頁面下載對應系統的執行檔（Windows 下載 `BGMSimulation.exe`）。
2. 直接雙擊執行 `BGMSimulation.exe`！
   - **自動配置**：首次啟動會自動偵測電腦的作業系統、CPU 核心數與記憶體大小，套用最適合的畫布解析度、天氣粒子密度與混響品質，並於本機建立可寫入的資料庫與音樂目錄（若在執行檔旁建立 `portable.flag` 空檔案，則會自動轉為綠色隨身版 `BGMSimulation_Data/`）。
   - **原生視窗**：自動以無邊框原生 App 視窗開啟，關閉視窗即自動結束背景服務。

### 方式二：從原始碼下載 / `git clone` 後一鍵自動配置
本專案運行時期 **零第三方套件依賴**（僅使用 Python 3.10+ 標準庫與瀏覽器 Web Audio API）：
- **Windows**：雙擊 [`setup_and_run.bat`](setup_and_run.bat)（或 [`start.bat`](start.bat)），若電腦沒有 Python 會自動透過 `winget` 安裝 Python 3.12、同步資料庫、偵測硬體規格並開啟桌面視窗。
- **macOS / Linux**：
  ```bash
  chmod +x setup_and_run.sh
  ./setup_and_run.sh
  ```

---

## 核心功能一覽

- **62 種 3D 發聲物件（14 類程序化合成原型 + 本地音檔掛載）**：涵蓋鳥類（13 種）、蟲鳴（11 種）、野生與兩棲（12 種）、水域自然（12 種）以及人文與移動載具（14 種），支援群聚呼應＋自然休止期生態節奏；亦可為任一物件掛載本地 `.wav` / `.mp3` / `.ogg` 實地錄音。
- **12 種地形環境混響**：溫帶森林、幽靜竹林、高山峽谷、礁岩海岸、沼澤濕地、鐘乳石洞穴、開闊草原、高山靜湖、熱帶雨林、荒漠沙丘、日式枯山水庭園、雪地松林山脊；即時生成 3 頻段（低/中/高）立體聲脈衝響應（IR），雙卷積無縫交叉淡入淡出，並可自由開關內建環境底音與天氣連動。
- **12 種可調強度天氣層**：微風、狂風、毛毛細雨、傾盆大雨、雷鳴閃電、飄雪寂靜、冰雹、海浪拍岸、驚濤駭浪、盛夏熱浪、暴風雪、山嵐薄霧，皆可多層疊加並獨立調整 `0–100%` 強度。
- **溫溼度聲學物理模擬與真實 3D 都普勒**：依 ISO 9613-1 計算音速、空氣高頻吸收與混響尾音；支援 6 種 3D 移動軌跡與即時都普勒頻偏。
- **🎵 內嵌音樂混響系統（Music Reverb Deck）**：支援即時擷取瀏覽器分頁/系統播放中的音樂（自動靜音原分頁防回授）、音訊輸入裝置連線，或將音檔放入 [`music/`](music/README.txt) 資料夾進行 HTTP Range 串流播放，自由切換「立體聲混響」或「3D 虛擬音箱」並調整乾濕比（Dry/Wet）與純濕聲（Wet-Only）。
- **立體聲 WAV 匯出與低 Token 雙軌資料庫**：支援即時雙聲道 `.wav` 錄音下載、JSON + SQLite（`db/bgmsim.sqlite`）同步架構與極簡 `db/manifest.json`，詳見 [`HANDOFF.md`](HANDOFF.md)。

---

## 自行打包桌面執行檔（Developers）

```powershell
pip install -r requirements-build.txt
python build/build_app.py
# 輸出檔案位於 dist/BGMSimulation.exe (Windows) 或 dist/BGMSimulation (macOS/Linux)
```

## 自動化測試

```powershell
python tests/test_db_and_server.py
```
