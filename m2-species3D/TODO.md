# M2 3D 機械共生黏液體 — 開發 TODO（給 AI 協作閱讀的技術備忘）

> **重要提醒給接手此檔案的 AI**：
> - 本專案為 `m2-species3D`，採用純瀏覽器 ES Modules + Three.js (`REVISION 169`，位於 `./vendor/three.module.js`)，**無打包工具**，須確保直接透過靜態伺服器開啟 `index.html` 即可執行。
> - 必須遵守 [../AGENTS.md](../AGENTS.md) 與 [../RULES.md](../RULES.md) 之世界觀（人類消失 5,000 年後的電力共生聚合物機械黏液體）與課堂公約（對初學者逐段白話解釋、每次對話結束後更新 [../CLAUDE.md](../CLAUDE.md) 歷程紀錄、不代寫反思）。
> - 修改 `creature.js` 或 `slime.js` 時，務必確認不破壞現有互動：**左鍵地面移動/拖曳**、**左鍵點擊本體分裂**、**右鍵生成同類**、**滾輪縮放**、**自動狩獵（光罩 + 牽引光束 + 定格電擊）**。

---

## 總覽進度

- [x] **1. 效能與流暢度優化（解決操作與畫面卡頓）**
- [x] **2. 黏液質感重構 ＋ 水母式移動感**
- [x] **3. 有趣的待機動作系統（Idle Behaviors）**
- [ ] **4. 生物聲音效果系統（Procedural Audio）**

---

## 詳細任務與 AI 實作筆記

### 1. 效能與流暢度優化
- **根因診斷**：
  1. `creature.js` 的 `setDestination()` 每次呼叫都會設定 `noticeTimer`（0.18~0.5s）並壓低速度；但 `main.js` 拖曳滑鼠時每 70ms 會觸發 `commandAt()` 呼叫 `setDestination()`，導致 `noticeTimer` 不斷重設，生物持續煞車卡頓。
  2. `slime.js` `createSlimeBody` 使用高細分二十面體並於 Vertex Shader 對每個頂點呼叫 5 次 3D Noise `dispAt()`（含法線有限差分），加上 Fragment Shader 2 層 3D Noise，GPU 頂點與像素成本過高。
  3. `ground.js` 全螢幕地面 Fragment Shader 每幀執行過多層 2D Noise；`atmosphere.js` 7 個大型半透明加色光錐重疊造成大量 overdraw。
  4. `main.js` 使用 `PCFSoftShadowMap` 與全場景動態 `matrixAutoUpdate`；`ruins.js` 數百個靜態廢墟 Mesh 每幀都在重算矩陣。
- **修改目標**：
  - `main.js` / `creature.js`：僅在「從待機起步」或「方向急轉」時才短暫觸發 `noticeTimer`，拖曳中平滑更新目標不再煞車；減少 `update()` 中每幀 `new THREE.Vector3()` 暫存物件。
  - `slime.js`：降低幾何細分並以解析式流體波形取代昂貴的 5 次 3D Noise 法線採樣。
  - `ground.js` / `atmosphere.js`：精簡像素著色器雜訊層數，維持相同美術色調但大幅降低 GPU Fillrate。
  - `main.js`：把靜態 `ruins.group` 設為 `matrixAutoUpdate = false` 並調整陰影設定（`PCFShadowMap` + `768×768`）。
  - `ruins.js`（已採用方案 B 動畫三層背景）：
    - 遠景層（Far）：改為 2 張 Canvas 視差城市剪影平面，取代原本上百棟遠方 3D 大樓。
    - 中景層（Mid）：保留高架橋、冷卻塔、巨環、吊車等核心 3D 結構，並用 `InstancedMesh`（`BatchBuilder`）依材質合批。
    - 近景層（Near）：活動區碎石（140 顆）與雜草叢（48 片）全部合批為 `InstancedMesh`。

### 2. 黏液質感重構 ＋ 水母式移動感
- **現況問題**：
  - 原本把「高頻凹凸不平的黑餅 `body`」跟「圓柱狀開放裙擺 `skirt`」分開套在一起，側視會有明顯接縫，看起來較像一塊黑泥餅而非透明水母黏液。
  - 移動方式為等速平滑拖行，缺乏水母「傘帽舒張蓄力 → 收縮噴射 → 滑行拖尾」的有機韻律。
- **修改目標**：
  - `slime.js`：
    - 重塑 `createSlimeBody` 形狀：上半部為圓潤彈性水母傘帽（Bell），下半部自然外張成波浪裙緣，去除粗糙泥塊感；增強中心透光率（看得見體內齒輪與腺體）＋邊緣雙色菲涅耳（Cyan / Amber）油膜水光。
    - 重整 `createSlimeSkirt`：改為貼合傘帽內緣的半透明曳尾薄紗／內膜，在移動時隨速度向後拖曳擺動。
    - 將著色器加入 `uPulse`（收縮/舒張相位）與 `uSpeed` uniform，讓頂點能即時表現出「收束蓄能→噴射窄長→舒張回彈」的水母脈動形變。
  - `creature.js`：
    - 實作 **水母脈動推進（Bell Pulse Propulsion）**：`pulsePhase` 驅動週期性的加速度脈衝（收縮瞬間產生前衝推力，舒張期靠慣性滑行），並連動身體前傾（pitch）、曳尾拉長、體內齒輪瞬間加速咬合與電脈閃光。

### 3. 有趣的待機動作系統（Idle Behaviors）— 已實作
- **已實作項目**（待機時自動輪替，亦可在 `main.js` 按數字鍵 `1` / `2` / `3` 即時預覽；點擊移動或分裂會立刻中斷恢復）：
  1. **自動解體再重組 (`disassemble`，對應 `CLAUDE.md` 非牛頓流體散熱／磁流體自癒設定)**：過熱顫抖 → 黏液主體淡出、齒輪／腺體／核心與 10 塊黏液碎片四散懸浮 → 磁場吸聚「啪」一聲縮成高速自轉小球 → 融化恢復水母黏液。
  2. **支高硬化冬眠 (`hibernate`，對應 `RULES.md` 聚合物抗極端氣候硬化機制)**：身體抽高收窄並硬化為啞光深黑晶柱、齒輪停轉、發光器官熄滅暗沉僅留微弱心跳 → 休眠後甦醒軟化。
  3. **發光誘餌陷阱捕食 (`lure_trap`，對應 `RULES.md` 伏擊掠食與電能誘餌)**：主生物壓低暗伏、前方伸出脈動青橘誘餌球與招手漣漪；`life.js` 新增 `lureNearby()` 讓路過小生物被吸引靠近，踏入捕捉範圍即觸發突襲接續狩獵電擊。

### 4. 生物聲音效果系統（Procedural Audio）
- **給 AI 的設計方向**：
  - **技術選型（已研究確認）**：採用瀏覽器原生 **Web Audio API** 進行即時程式合成（零外部依賴、不需音檔、可直接連動水母脈衝與齒輪轉速）。
  - **實作架構**：
    - 新增 `js/audio.js`（封裝 `CreatureAudio` 類別），在 `main.js` 首次 `pointerdown` 時安全解鎖 `AudioContext`（符合瀏覽器自動播放限制）。
    - 在畫面左下角 `#label` 旁加一個極簡的「音效開/關」切換按鈕。
  - **音效事件清單**：
    - 水母推進脈衝：低頻帶通濾波水感「噗咻」聲（隨速度與脈動強度變化音量與音高）。
    - 體內齒輪 / 待機機械：細微金屬滴答與低沉共生共振底噪。
    - 體表放電 / 電弧：短促高頻噪訊＋帶通劈啪電火花聲。
    - 狩獵階段：光罩展開嗡鳴 → 牽引光束拉緊音高爬升 → 漫畫定格重擊電爆音。
    - 分裂繁殖：黏液拉扯張力 → 「啵」一聲清脆分裂彈出音。
