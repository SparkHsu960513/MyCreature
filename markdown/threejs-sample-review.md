# Three.js 範例檢視與本專案採用紀錄

日期：2026-12-12  
對照版本：專案使用 Three.js r169（WebGLRenderer、ES Modules，無 addon 資料夾）

## 本次直接應用

| 範例／文件 | 可以學到什麼 | 相容性判斷 | 本專案採用方式 |
|---|---|---|---|
| [Three.js Instancing Performance（r169）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_instancing_performance.html) | 同一幾何體用 `InstancedMesh` 放很多份，可降低 draw call。範例以 `setMatrixAt()` 配置每份的位置、旋轉和大小。 | WebGL，概念與 r169 相容。 | 草叢仍用既有 `InstancedMesh` 合批；加上頂點著色器風動，保持草尖動、草根固定。 |
| [Stylized Scene 草地與風場](https://github.com/dedekpo/stylized-scene) | `wind.ts` 以 per-instance 座標取樣傳遞式陣風，再用草葉高度分配彎曲量；各實例另有相位差，避免整片草同步擺動。 | 這個專案使用 React Three Fiber、WebGPU 與 TSL，不能直接搬進本專案的 r169 WebGLRenderer。 | 將草叢平面細分 4 段，並依頂點高度、實例位置和實例旋轉計算輕量擺動；沒有搬用其 TSL、雜訊貼圖或完整方向風場。 |
| [Three.js Points Sprites（r169）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_points_sprites.html) | 用貼圖精靈和透明混色呈現大量粒子。 | WebGL，可參照；本專案既有 Sprite 物件池也採用相似粒子思路。 | 墜落物的火焰與煙霧用預先建立的 Sprite pool 重用，避免每幀建立／刪除物件。 |
| [BufferGeometry Draw Range（r169）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_buffergeometry_drawrange.html) | 透過 `setDrawRange()` 控制目前可見的頂點範圍。 | WebGL，可參照。 | 電弧由前兩個頂點開始逐段顯示。 |

## 材質範例的取捨

| 範例／文件 | 材質要點 | 專案判斷 |
|---|---|---|
| [MeshPhysicalMaterial 文件](https://threejs.org/docs/pages/MeshPhysicalMaterial.html) | `clearcoat` 可做濕潤或漆面反光；`roughness` 控制高光散開程度；物理材質功能比 `MeshStandardMaterial` 昂貴，較適合挑重要表面使用。 | 金屬零件保留有限的 clearcoat；岩石、水泥和草地不套用昂貴的 Physical Material。 |
| [Physical Transmission 範例（r169）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_materials_physical_transmission.html) | `transmission`、粗糙度和環境貼圖共同控制透光材質；範例使用 HDR 環境貼圖。 | 專案沒有 HDRI 環境貼圖，也要避免改動 ShaderMaterial 黏液外觀，因此不直接加入 transmission；主生物繼續以現有自訂 ShaderMaterial 做透光和菲涅耳邊緣。 |
| [Unreal Bloom 範例](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_postprocessing_unreal_bloom.html) | `EffectComposer` 串接 RenderPass、BloomPass、OutputPass。 | 會新增後處理 addon 和額外全畫面渲染；本專案目前沒有本地 addons，也重視效能，所以暫不套用全域 Bloom。 |

## `resource/RESOURCE.txt` 中的既有參考

- `webgl_geometry_terrain`、`webgl_geometry_terrain_raycast`：程序高度網格及 Raycaster 地表交互；專案已有高度網格山脊和地面射線點擊。
- `webgl_geometry_shapes`：`Shape` / `ShapeGeometry` 不規則輪廓；專案用在草墊和橘雨池。
- `webgl_clipping_intersection`、`webgl_clipping_advanced`：材質裁切平面，可做切面展示；目前沒有符合場景需求的切割互動。
- `webgl_geometry_nurbs`：NURBS 控制點曲線和曲面適合平滑機械外殼或管線；現有幾何已足夠，暫不替換。
- `webgl_effects_ascii`、`webgl_effects_anaglyph`、`webgl_postprocessing_glitch`：原範例是全畫面效果，不能原封不動搬進場景；建築破圖改取 ASCII 字元和 GlitchPass 的橫向撕裂、色彩錯位特徵，限制在少數遠景剪影樓體及其間的建築深度，並保留 3D 深度遮擋。
- `webgl_lights_physical`、`webgl_lights_spotlight`：適合研究光源衰減、聚光錐角與陰影；目前太陽光、半球補光和風暴點光已提供場景需要的層次，暫不額外增加多盞燈以免過亮與增加每幀成本。
- 外部 basketball-court 示範：可觀察大型場景的空間佈置，但不是官方原始碼且與黏液／廢墟效果關聯低，未納入程式依賴。
- `webgl_loader_vdb`：VDB 體積資料載入示範；需要對應 loader 和 VDB 資料，本專案沒有這些資產，因此不搬用。尚未確認清單連結是否與 r169 標籤吻合。
- `webgpu_volume_lighting_rectarea`：WebGPU 專用示範，不適用目前 r169 WebGLRenderer。
- `webgl_batch_lod_bvh`：清單所指的新型合批、LOD、BVH 示範需確認在 r169 是否存在；本次不以 `dev` 分支的新功能作為專案依賴。

## 本輪新增效果（最終狀態）

- 草地改為獨立的 `js/grass.js`：每叢 3 片、每片 4 段的非索引三角形，一叢一次 `InstancedMesh` 畫完；用值雜訊驅動雙層陣風，只有上半段彎曲，並加入主角推草場。原本的 alpha 貼圖草已經移除。
- 捕獵吸引時，主體朝獵物壓低前傾，身體中段一圈軟組織前凸成吸口（帶收束與輕微渦流），表面有兩層往嘴巴推進的波紋；拖拽與壓縮階段保留較弱形變。
- 死亡爆裂碎片提升至 26 片，新增爆閃球與貼地衝擊環；命中瞬間的火花與塵團加倍，塵團分成貼地外炸與上抬兩段。
- 墜落物加入帶樓層板、窗格、亮窗、外露梁柱與天線的建築段；雙層尾焰、電漿光暈、三種 Sprite 池（火／煙／濃煙）、落地衝擊環、大火球與持續火堆；煙會留在世界座標形成煙柱，另有一顆共用點光源照亮地面。
- 天空加入球殼殘片、圓柱生態艙裂片、三段軌道環與巨大球殼殘壁，以自訂面板 shader 畫出板格接縫、艙窗與掃描能量帶。
- 生物本體：齒輪改為三個不同平面／傾角的主輪組＋兩顆公轉衛星輪＋傳動軸；新增 Canvas 電路板、晶片、天線、電線與線圈。

## 驗收界線

草叢、吸口形變、爆裂、重返煙火與曲面巨構都已用 headless Chrome（SwiftShader）實際開頁截圖確認可以載入、沒有 runtime 錯誤，且以獨立的 `_hunt_test.html`、`_debris_test.html` 分別驗證形變方向與落地煙火。視覺密度、煙量、亮度與實際幀率仍需在創作者自己的瀏覽器與目標裝置確認；若幀率不足，優先降低 `js/grass.js` 的草叢數量與 `js/debris.js` 的煙池數量。

## 2026-12-12 第二輪：草地、材質、大氣摩擦與曲面巨構

### 草地（可直接沿用的 WebGL 做法）

| 範例／文件 | 可以學到什麼 | 相容性判斷 | 本專案採用方式 |
|---|---|---|---|
| [boona13/threejs-grass-water-shaders](https://github.com/boona13/threejs-grass-water-shaders)（MIT，17★，2026-05 仍在更新） | `GrassField.ts` 用單一 `InstancedMesh` 畫整片草；風場是「Wang hash 格點雜訊 + 平滑內插」的低頻陣風，草葉依高度彎曲；範例 demo 額外示範滑鼠推草（把草往旁邊壓開）。README 標明以 `three@^0.170`、WebGL2/GLSL3 撰寫。 | GLSL3 與本專案 r169 的 GLSL1 不同，不能整段複製；但「格點雜訊＋草根固定」的概念可直接用 GLSL1 重寫。 | `js/grass.js` 自行寫 `vnoise()`（值雜訊＋smoothstep 內插）當陣風，兩層不同頻率疊加；另加 `uPushPos / uPushRadius` 讓主角走過時把草壓開。沒有下載其原始碼。 |
| [Steve245270533/three-stylized](https://github.com/Steve245270533/three-stylized)（MIT，70★） | `src/grass/shaders.ts` 把風拆成主波＋垂直方向次波，用 `uv.y²` 當尖端權重；把世界風投影回每株草的局部座標，所以隨機旋轉的草叢不會東倒西歪；片段著色器有 `uGrassBottom / uGrassTop` 雙色，以及 `uBacklight`（viewToSun × edgeOn × 草尖權重）做逆光透光。 | 該專案以 Vite + 自訂 ShaderMaterial 實作，概念與 r169 相容；沒有 addon 依賴。 | 草葉幾何改為「每叢 3 片、各 4 段」的非索引三角形；風只彎曲上半段（`t*t`）；片段用半蘭伯特 `wrap` 讓草透光，再加逆光暖黃。`aBlade` 屬性給每片草不同相位，避免整片同步。 |

### 材質與機械零件

| 範例／文件 | 材質要點 | 專案判斷 |
|---|---|---|
| [MeshPhysicalMaterial（r169 文件）](https://threejs.org/docs/pages/MeshPhysicalMaterial.html) | `clearcoat` + `clearcoatRoughness` 適合濕亮金屬與漆面；`transmission` 需要環境貼圖與較高成本；`emissiveMap` 可讓貼圖自己發光。 | 齒輪、傳動軸、線圈用 Physical（metalness 0.85～0.95、clearcoat 0.5）；電路板用 `CanvasTexture` 同時當 `map` 與 `emissiveMap`，讓走線在暗處發光，不需外部圖檔。 |
| [webgl_materials_physical_transmission（r169 範例）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_materials_physical_transmission.html) | 透射材質需要 `scene.environment`（HDRI）才好看，且每幀成本高。 | 生物本體已用自訂 ShaderMaterial 做菲涅耳與內部透光；不改成 transmission，避免同時失去現有 shader 造型與效能。 |
| [matthew-kissinger/threejs-field-grass](https://github.com/matthew-kissinger/threejs-field-grass) | 以貼圖 atlas 與實例化草片建立大面積草地；重點在「密度分佈與遠近淡出」。 | 本專案改用程序幾何，不載入 atlas；密度改由 `patch` 半徑＋`sqrt(random)` 分佈，邊緣自然稀疏。 |
| [matthewkatz/THREE.Fire](https://github.com/mattatz/THREE.Fire) ／ [dgreenheck/threejs-fire-pro](https://github.com/dgreenheck/threejs-fire-pro) | 火焰可用程序雜訊在 shader 裡滾動，或大量 additive 粒子疊出體積感。 | 本專案需要 16 塊殘骸同時燃燒，改用固定 Sprite 池（56 火 + 96 煙 + 44 濃煙）比逐塊 shader 火省；火球用 additive、煙用 normal blending 並在世界座標留下煙柱。 |
| [webgpu_volume_fire（three.js 範例）](https://three.js.org/examples/#webgpu_volume_fire) | 體積火焰需要 WebGPU + 3D 紋理。 | 目前是 WebGLRenderer，不相容，只作為「煙要有厚度」的參考。 |

### 後人類天空：曲面巨構

| 參考 | 做法 | 本專案轉化 |
|---|---|---|
| [three.js TorusGeometry 文件](https://threejs.org/docs/pages/TorusGeometry.html) | `arc` 參數可只畫圓環的一部分，適合「斷掉的軌道環」。 | `js/ruins.js` 的 `_orbitalMegastructures()` 用三段不同半徑、不同傾角的圓弧殘段橫過天空。 |
| [three.js SphereGeometry 文件](https://threejs.org/docs/pages/SphereGeometry.html) | `phiStart / phiLength / thetaStart / thetaLength` 可取球面的一塊。 | 用局部球殼做「被撕開的軌道城市外殼」，並疊一層 `IcosahedronGeometry` 線框當骨架。 |
| [three.js CylinderGeometry 文件](https://threejs.org/docs/pages/CylinderGeometry.html) | `openEnded` + 角度區間可做破損的圓柱側面。 | 做「圓柱狀生態艙裂片」，外圍再套三段 `TorusGeometry` 當環形支撐。 |
| 自訂面板 shader | UV 切格畫出板格接縫、隨機點亮少數艙窗、一道緩慢掃過的能量帶，邊緣用 smoothstep 羽化。 | 讓巨大曲面「看起來還在運轉」，和地面暖色廢墟形成冷／暖對比。 |

### 本輪實際採用的程式位置

- `js/grass.js`（新檔）：實例化草叢、風場、推草場。
- `js/ruins.js`：`_groundEcology()` 只記錄草叢斑塊；`updateGrass()` 每幀推進；`_orbitalMegastructures()` 曲面巨構。
- `js/creature.js`：`_buildMech()`（電路板、天線、電線、線圈）、三組不同平面／傾角的齒輪、`orbitGears` 行星式衛星輪與傳動軸。
- `js/slime.js`：`uHuntAttract` 的前凸（snout + bodyFwd）、吸力渦流、兩層前進波紋與口部光環。
- `js/life.js`：26 片碎片、爆閃球、貼地衝擊環。
- `js/debris.js`：雙層尾焰、電漿光暈、三池煙火、落地衝擊環、持續火堆與共用點光源。
- `js/effects.js`：`DustBurst.burst()` 新增 `scale / radius / lift` 參數，大型撞擊可放大塵團。

### 驗收界線

以上只保證程式能載入、沒有語法錯誤（以 headless Chrome 實際開頁檢查）。視覺密度、草量、煙量與幀率仍需在創作者自己的瀏覽器與目標裝置確認；若幀率不足，優先降低 `js/grass.js` 的 `count` 與 `js/debris.js` 的煙池數量。

## 2026-12-12 第三輪：誇張化捕獵、死亡重做、隕石式墜落與巨構天空

### 捕獵演出（吸力錐＋螺旋氣流）

| 參考 | 可以學到什麼 | 相容性判斷 | 本專案採用方式 |
|---|---|---|---|
| [Three.js CylinderGeometry / ConeGeometry 文件](https://threejs.org/docs/pages/CylinderGeometry.html) | 圓錐可設 `openEnded`，只留側面；適合做「吸嘴」或光束外殼。 | r169 原生幾何，無 addon。 | `js/hunt.js` 新增 `ConeGeometry` 吸力錐，尖端對準嘴巴、錐口張向獵物，並用 `setFromUnitVectors()` 讓錐體沿兩點方向擺放；表面 shader 畫往內捲的斜向條紋。 |
| [Three.js Sprite 文件](https://threejs.org/docs/pages/Sprite.html) | Sprite 永遠面向鏡頭，適合做粒子與光暈。 | 與既有 Sprite 池相同做法。 | 18 顆螺旋 Sprite 沿錐面從獵物繞回嘴巴；位置用圓柱座標換算，越靠近嘴巴半徑越小，讓「吸」有方向感。 |
| [webgl_points_sprites（r169 範例）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_points_sprites.html) | 大量粒子以貼圖精靈呈現，重用材質與貼圖。 | WebGL，可直接參考。 | 沿用專案既有的 sprite pool 概念，不新增第三方粒子系統。 |

### 死亡：攤平 → 擠壓 → 爆開

- 設計參考是「一攤東西被無形力量擠壓後炸開」，沒有對應的官方範例，因此以 `Object3D.scale` 的三段插值實作：
  1. 0～0.34：高度 `sy` 塌到約 0.16、水平 `sx/sz` 放大到約 3.5，像洩氣攤平。
  2. 0.34～0.56：水平往中心收、垂直微微抬起，並疊加 110 rad/s 的高頻抖動當蓄力。
  3. 0.56～1：碎片才設為 `visible`、給初速與重力，配爆閃球與貼地衝擊環；地面用 `CircleGeometry` 疊三層黏液攤，逐漸擴散、淡出。
- 碎片材質分兩類：22 片沿用獵物本體色的黏液塊（`MeshStandardMaterial`），8 片金屬碎片；移除物件時一併 dispose。

### 隕石式墜落（不翻滾）

| 參考 | 觀察 | 本專案轉化 |
|---|---|---|
| [NASA：Meteors and Meteorites](https://science.nasa.gov/solar-system/meteors-meteorites/) | 流星是流星體高速進入大氣層時，前端空氣被壓縮加熱而發光，視覺上是一道固定方向的亮痕，不是翻滾的煙火。 | `js/debris.js` 的 `_startFall()` 在開始墜落時一次性設定固定傾角（x 0.28～0.52 rad、z ±0.16），墜落期間**不再累加任何 rotation**；橫向擺動縮到 ±0.09，讓路徑接近一條斜直線。尾焰、煙霧、電漿光暈與落地火球全部保留。 |

### 巨構天空（飛行母艦、高塔、圓環）

| 參考 | 做法 | 本專案轉化 |
|---|---|---|
| [Three.js TorusGeometry 文件](https://threejs.org/docs/pages/TorusGeometry.html) | `radius / tube / radialSegments / tubularSegments` 控制環的半徑、粗細與平滑度。 | 巨大圓環用半徑 13～24 的 Torus 疊出「套在塔上」與「斜插在地平線」兩種；另加一層細 Torus 當發光邊。 |
| [Three.js SphereGeometry 文件](https://threejs.org/docs/pages/SphereGeometry.html) | 球體可非等比縮放，直接當成艦體外殼。 | 飛行母艦以 `SphereGeometry(1)` 非等比縮放成 48×6.4×11.2 的長條艦體，再加圓錐艦艏、5 圈肋骨、艦橋、腹龍骨、兩側發光窗帶與三顆橘色引擎；兩艘護航小艦用圓錐＋光球，尺寸只有母艦的 1/10。 |
| 自訂高塔堆疊 | 以 6 段半徑遞減的 `CylinderGeometry` 疊出塔身，每段接縫放環形平台，塔身加 10 圈發光窗帶，塔頂接天線與信標。 | `js/ruins.js` 的沖天高塔，總高約 78 單位（約主生物的 50 倍以上）。 |
| 鏡頭構圖取捨 | 相機原本俯視角約 18°，天空只剩一條窄帶，任何放在 y≈20 以上的巨構都會出畫。 | `main.js` 的 `lookH` 由 1.35 調到 3.3：鏡頭略微抬頭，主生物降到畫面中下緣，天空帶變寬，飛行母艦、塔與圓環才進得了畫面；滾輪縮放與左右跟隨邏輯不變。代價是前景地面變少，屬於刻意的構圖選擇。 |

### 會跳動的亂碼殘片

| 參考 | 做法 | 本專案轉化 |
|---|---|---|
| [webgl_postprocessing_glitch（r169 範例）](https://github.com/mrdoob/three.js/blob/r169/examples/webgl_postprocessing_glitch.html) | 全畫面 GlitchPass 以時間跳動的位移、色版錯位製造壞訊號感。 | 不套用全畫面後處理（沒有 addons、也怕影響效能）；改為每片亂碼殘片預先產生 5 張不同內容的 Canvas 貼圖，`ruins.update(dt)` 以 0.05～0.47 秒不等的隨機間隔換圖、跳位、閃爍，偶爾整條橫向撕裂 1.4 單位。字級由 20px 降到 10px，帶子變細，尺寸也縮小約 30%。 |

### 本輪實際採用的程式位置

- `js/hunt.js`：吸力錐 `aimVortex()`、螺旋氣流 `suction()`、加粗光束與加大光罩。
- `js/creature.js`：狩獵節奏拉長（吸引 1.35s、拖拽 1.6s、壓縮 0.9s）、三段吞嚥、更明顯的前傾與火花回饋、`_abortHunt()` 重設吸力。
- `js/life.js`：三段式死亡、黏液碎片＋金屬碎片、地面黏液攤 `splat()`、爆閃／衝擊環延後到爆開瞬間。
- `js/debris.js`：隕石式固定姿態、移除墜落翻滾、縮小橫向擺動。
- `js/ruins.js`：`update()` 亂碼跳動、`_orbitalMegastructures()` 的母艦／高塔／巨大圓環。
- `main.js`：`ruins.update(dt)`、`lookH` 構圖調整。

### 驗收界線

以 headless Chrome（SwiftShader）分別截圖確認：完整場景可載入、死亡爆開有碎片與地面衝擊環、捕獵吸力錐與螺旋粒子方向正確（從獵物往嘴巴）、巨構在鏡頭內可見。**沒有**量測真實 GPU 幀率；母艦、高塔、亂碼貼圖與額外粒子都會增加 draw call 與 overdraw，若創作者實機覺得卡，優先降低亂碼面片數、母艦細節段數與吸力錐粒子數。

## 2026-12-13 第四輪：背景減法、左右收邊與建模細節

### 先診斷：畫面為什麼「雜」與「粗」

| 現象 | 實際原因 | 對應處理 |
|---|---|---|
| 天空被切碎 | 3 段高架橋橫過畫面、4 片漂浮平台、3 條軌道弧、球殼線框、16 塊漂浮殘骸同時存在 | 橋只留左側 2 段；刪漂浮平台、2 條弧、線框；殘骸減為 9 塊並降低高度 |
| 左右兩側像沒做完 | 巨構原本擠在中央，左右只剩素色大牆板 | 母艦移到左上、高塔＋巨環移到右側；兩側大樓補窗帶、女兒牆與管線 |
| 建模很粗糙 | 大量沒有倒角的方塊、牆面只有顏色與污漬、峭壁是素色多邊形 | 方塊改倒角、牆板改單層窗帶、岩壁換岩層貼圖、加接地陰影 |
| 整體灰白糊掉 | 7 片大面積加色霧精靈疊加，遠處被洗白 | 霧量減為 5 片、透明度降到 0.028–0.052 |

### 可用的建模改善手段（本輪實際採用）

| 手段 | 參考 | 本專案做法 |
|---|---|---|
| 倒角方塊 | [Three.js ExtrudeGeometry](https://threejs.org/docs/pages/ExtrudeGeometry.html) | `makeBeveledBoxGeometry()` 用一個正方形 Shape 加上 `bevelEnabled`、`bevelSize/Thickness = 0.035` 擠出，等於一個 1×1×1 的倒角盒子；`BatchBuilder` 的 `box` 幾何全部換成它，倒角會隨縮放變形，但邊緣能接住陽光，輪廓不再像紙片。 |
| 單層窗帶貼圖 | [Three.js CanvasTexture](https://threejs.org/docs/pages/CanvasTexture.html)（Canvas 2D 產生貼圖） | `makeWindowStripTexture()` 畫一排 16 格窗（暗窗、破窗、少數暖光亮窗）＋上下樓板陰影；每片牆板剛好一層樓高，窗戶比例不會被拉長。 |
| 岩層貼圖 | 同上（CanvasTexture） | `makeStrataTexture()` 用水平色層＋波浪邊界＋垂直裂縫＋底部漸暗，貼在峭壁與岩塊上；取代原本的素色 `MeshStandardMaterial`。 |
| 接地陰影 | [Three.js MeshBasicMaterial](https://threejs.org/docs/pages/MeshBasicMaterial.html)＋Canvas 徑向漸層 | `makeGroundShadeTexture()` 產生柔邊黑圓，鋪在大樓底部（`PlaneGeometry` 共用、`depthWrite: false`），讓量體「站在地上」。 |
| 合批仍是前提 | [Three.js InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html) | 新增的牆板、女兒牆、管線、空調箱全部丟進既有的 `BatchBuilder`，不新增個別 Mesh；只有 6 片接地陰影與少數巨構是獨立物件。 |

### 構圖原則（本輪學到的）

1. **中央留白**：中央只放一個主視覺（巨大球殼＋一道主拱），其他巨構往左右推。
2. **左右各一個地標**：左＝飛行母艦，右＝高塔＋巨環；兩側近景再用有窗帶的樓體收邊。
3. **前景不要横切**：高架橋、電纜這類長條物若橫過整個畫面，會把天空切成好幾塊；把它們移到單側或減量。
4. **減法優先於加法**：先刪掉互相重疊的元素，再補細節；細節要服務輪廓，而不是增加資訊量。

### 尚未採用、但可再升級的方向

- **Normal / bump map**：目前水泥只有顏色貼圖；再加一張由同一張 Canvas 轉灰階的 bumpMap，可以讓側光時牆面出現凹凸。（`MeshStandardMaterial.bumpMap`）
- **AO map**：需要第二套 UV，成本較高；現階段用接地陰影與貼圖內的底部漸暗代替。
- **模組化比例**：把所有樓層統一成 3 公尺、窗距統一，能讓整排廢墟的比例更一致。
- **遠景多層視差**：目前 2 層剪影；可再加 1 層更遠、更淡的剪影，增加深度。
- **休眠模式**：創作者最後選了 **D 地底呼吸孔** 並已實作（金屬圓頂＋程序艙蓋貼圖＋同心肋條＋頂部艙口＋三根不同尺寸的排氣管＋檢修箱＋半埋土塊＋座環發光縫＋呼吸與排氣）；其餘四個方案保留在文件裡，未來可替換。

### 驗收界線

headless Chrome（SwiftShader）多次截圖確認：沒有 JS 錯誤、窗帶貼圖正確貼在每層牆板、母艦輪廓可辨識、天空留白增加、左右兩側有建築收邊。**沒有**量測實機幀率；倒角幾何與新增的牆板會增加三角形數，若實機卡頓，優先降低倒角段數（`bevelSegments`）與遠景樓體數量。
