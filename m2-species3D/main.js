import * as THREE from './vendor/three.module.js';
import { createGround } from './js/ground.js';
import { RipplePool, SparkPool, TrailPool, DustBurst } from './js/effects.js';
import { SlimeCreature } from './js/creature.js';
import { makeRadialTexture } from './js/slime.js';
import { Sky } from './js/sky.js';
import { Ruins } from './js/ruins.js';
import { FloatingDebris } from './js/debris.js';
import { BackgroundLife } from './js/life.js';
import { SunShafts, Dust, Haze } from './js/atmosphere.js';
import { Storm } from './js/storm.js';
import { WeatherSystem, bindWeatherPanel, WEATHER_PRESETS } from './js/weather.js';
import { ImpactFlash } from './js/impact.js';
import { CreatureSound } from './js/sound.js';
import { AmbushSystem } from './js/ambush.js';

/**
 * m2-species3D 入口。
 * 只做三件事：搭好 3D 舞台（相機 / 燈光 / 地面 / 廢墟天空）、建立生物、啟動渲染迴圈。
 * 生物的思考與走路全部封裝在 SlimeCreature 裡。
 */

const canvas = document.getElementById('scene');
const fade = document.getElementById('fade');
const soundToggle = document.getElementById('sound-toggle');
const about = document.getElementById('about');
const aboutToggle = document.getElementById('about-toggle');
const aboutPanel = document.getElementById('about-panel');
// R 重置進化「變身」演出時的全畫面白閃疊層
const transformFlashEl = document.getElementById('impact-white');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
// 效能優先：DPR 上限 1.15 + PCFShadowMap 可大幅減輕高解析螢幕像素與陰影負擔
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.15));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

// ── 場景 ──────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
// 遠處的空氣：帶一點暖沙色，讓遠景自然退進地平線，又不會把畫面洗白
scene.fog = new THREE.FogExp2(0xd9c8ad, 0.0046);

const camera = new THREE.PerspectiveCamera(
  45,
  window.innerWidth / window.innerHeight,
  0.1,
  520
);
camera.position.set(0, 5.4, 12.6);

// 太陽在左前上方偏低：光從左側斜照到正面的廢墟，立面吃得到暖光，
// 陰影往右後方拉長，亮面／暗面與長影子都有清楚方向。
const sunPosition = new THREE.Vector3(-56, 19, 16);
const sunDirection = sunPosition.clone().normalize();

// 一張「中心亮、邊緣透明」的圓形貼圖，光暈、灰塵、火花與小生物都會用到
const glowTexture = makeRadialTexture(256);

// ── 天空 ──────────────────────────────────────────────────────────────
const sky = new Sky({ sunDirection });
scene.add(sky.mesh);

// ── 環境反射貼圖：用天空球＋暖色地面烘一張低解析 IBL ──────────────────
// 場景原本只有「直接光」，金屬（母艦、吊車、齒輪）沒有東西可反射就會變死黑。
// 用 PMREMGenerator 把同一顆天空球（含太陽）烘成環境貼圖，金屬與濕潤表面
// 就會自然帶到藍天與暖地平線的反光；只做一次，成本很低。
function createEnvironmentTexture(sunDir) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky({ sunDirection: sunDir });
  envScene.add(envSky.mesh);

  const envGround = new THREE.Mesh(
    new THREE.CircleGeometry(60, 32),
    new THREE.MeshBasicMaterial({ color: 0x6e5a43 })
  );
  envGround.rotation.x = -Math.PI / 2;
  envGround.position.y = -1.2;
  envScene.add(envGround);

  const target = pmrem.fromScene(envScene, 0.035, 0.1, 420);
  pmrem.dispose();
  envSky.mesh.geometry.dispose();
  envSky.mesh.material.dispose();
  envGround.geometry.dispose();
  envGround.material.dispose();
  return target.texture;
}
scene.environment = createEnvironmentTexture(sunDirection);
// 反射只給少量金屬／濕潤表面用；全域環境光壓到很低，避免把陰影洗平。
const envTexture = scene.environment;
scene.environmentIntensity = 0.05;

// ── 燈光：低角度暖陽（左前）+ 冷藍天空補光 + 右後方冷色輪廓光 ──────────
// 降低環境光、拉開冷暖對比：受光面暖亮、陰影面偏冷，立體感才出來。
const hemi = new THREE.HemisphereLight(0x9fc7f2, 0x6d4c33, 0.74);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xffc486, 5.35);
keyLight.position.copy(sunDirection).multiplyScalar(76);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.left = -48;
keyLight.shadow.camera.right = 48;
keyLight.shadow.camera.top = 48;
keyLight.shadow.camera.bottom = -48;
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 210;
keyLight.shadow.bias = -0.00045;
keyLight.shadow.normalBias = 0.05;
// 改完陰影相機範圍要手動更新投影矩陣；否則 DirectionalLight 會沿用預設 ±5 的小框
keyLight.shadow.camera.updateProjectionMatrix();
scene.add(keyLight);
scene.add(keyLight.target);

// 冷色輪廓光：從右後方勾出建築與生物背光側的邊緣
const rimLight = new THREE.DirectionalLight(0x69b3ff, 2.0);
rimLight.position.set(34, 16, -36);
scene.add(rimLight);

// 冷色補光：從鏡頭右前方稍微提亮背光面，避免陰影死黑
const coolFill = new THREE.DirectionalLight(0x8fb4dc, 0.20);
coolFill.position.set(16, 5, 18);
scene.add(coolFill);

// ── 地面 ──────────────────────────────────────────────────────────────
const ground = createGround({ size: 200 });
scene.add(ground.mesh);

// 影子承接面：蓋在地面上方一點點，只顯示「被遮住的暗度」。
// 這樣方向光的陰影就可以落在這個自訂著色器的地面上，又不會蓋掉它的紋理。
const shadowCatcher = new THREE.Mesh(
  new THREE.PlaneGeometry(180, 180),
  new THREE.ShadowMaterial({ color: 0x0d1626, opacity: 0.72 })
);
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.position.y = 0.006;
shadowCatcher.receiveShadow = true;
scene.add(shadowCatcher);

// ── 廢墟 ──────────────────────────────────────────────────────────────
const ruins = new Ruins({ seed: 20261112, envTexture });
scene.add(ruins.group);

// ── 漂浮的大型殘骸與土塊 ──────────────────────────────────────────────
// 直接沿用廢墟的材質，讓浮在空中的水泥塊和地上的廢墟是同一種石頭
const debris = new FloatingDebris({ materials: ruins.materials, glowTexture, seed: 20261113, count: 6 });
scene.add(debris.group);
const impactDust = new DustBurst(scene, glowTexture);
let fallShake = 0;
debris.onImpact = (position, info) => {
  impactDust.burst(position, 64, { scale: 1.7, radius: 1.6 });
  impactDust.burst(position, 26, { scale: 2.1, radius: 1.0, lift: 1.4 });
  fallShake = 0.62;
  // 落點在畫面深處：依相對鏡頭的水平位置定位、距離衰減與延遲，補上爆炸聲
  const dx = position.x - camera.position.x;
  const dz = position.z - camera.position.z;
  const distance = Math.hypot(dx, dz);
  creatureSound.debrisImpact({
    pan: THREE.MathUtils.clamp(dx / 26, -0.85, 0.85),
    distance,
    size: info?.size ?? 1,
    speed: info?.speed ?? 8,
    kind: info?.kind ?? 'concrete',
  });
};

// 讓主要結構投影子；小型裝飾與極遠方剪影圖層不投影以節省效能，並凍結靜態廢墟矩陣
ruins.group.updateMatrixWorld(true);
const _tmpSize = new THREE.Vector3();
const _tmpWorldPos = new THREE.Vector3();
for (const root of [ruins.group, debris.group]) {
  const isStaticRuins = root === ruins.group;
  root.traverse((obj) => {
    if (isStaticRuins && !obj.userData?.dynamic) {
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
    }
    if (!obj.isMesh) return;
    if (obj.userData?.keepShadow) return;
    obj.receiveShadow = true;
    const geo = obj.geometry;
    const box = geo?.boundingBox || (geo?.computeBoundingBox(), geo?.boundingBox);
    let big = true;
    if (box) {
      box.getSize(_tmpSize);
      const maxS = Math.max(_tmpSize.x, _tmpSize.y, _tmpSize.z) * (obj.scale?.x || 1);
      big = maxS > 1.6;
    }
    obj.getWorldPosition(_tmpWorldPos);
    const nearPlayArea = _tmpWorldPos.z > -44;
    obj.castShadow = big && nearPlayArea && !obj.isSprite;
  });
}

// ── 在殘骸之間穿梭的小生物 ────────────────────────────────────────────
const life = new BackgroundLife({ glowTexture });
scene.add(life.group);

// ── 陽光光束與灰塵 ────────────────────────────────────────────────────
// 五道光束的落點刻意選在鏡頭看得到的場地上，和地面暖光斑互相呼應
const shafts = new SunShafts({
  color: 0xffd39a,
  sunPosition,
  targets: [
    { x: -6, y: 0.2, z: -2, radius: 3.6, opacity: 0.30 },   // 前景左側（較寬）
    { x: 4, y: 0.4, z: -8, radius: 2.6, opacity: 0.20 },    // 主角右後方
    { x: 12, y: 0.4, z: -14, radius: 2.9, opacity: 0.24 },  // 右側廢墟
    { x: -12, y: 0.6, z: -14, radius: 2.4, opacity: 0.18 }, // 左側廢墟
    { x: 1, y: 0.8, z: -21, radius: 3.4, opacity: 0.26 },   // 中央深處（較寬）
  ],
});
shafts.setTexture(glowTexture);
scene.add(shafts.group);

const dust = new Dust({ count: 240, texture: glowTexture });
scene.add(dust.points);

// ── 貼地霧帶：把前景、中景、遠景分層 ──────────────────────────────────
const haze = new Haze({ texture: glowTexture, count: 4 });
scene.add(haze.group);

// ── 背景電磁風暴 ──────────────────────────────────────────────────────
const storm = new Storm(scene, { glowTexture, boltCount: 6 });

// ── 天氣系統與控制面板 ────────────────────────────────────────────────
const weather = new WeatherSystem({
  scene,
  sky,
  ground,
  shafts,
  dust,
  haze,
  storm,
  fog: scene.fog,
  renderer,
  hemi,
  keyLight,
  rimLight,
  coolFill,
  tintEl: document.getElementById('weather-tint'),
});
const weatherParam = new URLSearchParams(location.search).get('weather');
if (weatherParam && WEATHER_PRESETS[weatherParam]) {
  weather.setWeather(weatherParam, { instant: true });
}
bindWeatherPanel(weather);

// ── 生物 ──────────────────────────────────────────────────────────────
const ripples = new RipplePool(scene, 16);
const sparks = new SparkPool(scene, glowTexture, 192);
const trail = new TrailPool(scene, 48);

// 電擊命中時的漫畫定格：白底 + 黑色剪影 + 衝擊線（在 main 迴圈裡做特殊渲染）
const impact = new ImpactFlash();
const impactState = {
  active: false,
  timer: 0,
  duration: 0.32, // 縮短定格
  prey: null,
};

const creature = new SlimeCreature({
  scene,
  ripples,
  sparks,
  trail,
  glowTexture,
  preyHerd: life,
  onImpact: ({ prey } = {}) => {
    impactState.active = true;
    impactState.timer = impactState.duration;
    impactState.prey = prey || null;

    // 爆炸火花（定格當下可見）
    if (prey?.holder?.position) {
      const burstAt = new THREE.Vector3(prey.holder.position.x, 0.5, prey.holder.position.z);
      sparks.burst(burstAt, 0xffffff, 44);
      sparks.burst(burstAt, 0x72fff0, 38);
      sparks.burst(burstAt, 0xff9d42, 30);
      sparks.burst(burstAt, 0x111111, 34);
      // 兩段塵團：貼地一圈往外炸，再一團往上抬，爆裂才有體積感
      impactDust.burst(burstAt, 42, { scale: 1.15, radius: 0.5 });
      impactDust.burst(new THREE.Vector3(burstAt.x, 0.7, burstAt.z), 18, { scale: 1.5, radius: 0.3, lift: 0.35 });
    }

    impact.trigger();
  },
  // 左右各 3 倍、往深處 2 倍：世界夠大，鏡頭會跟著牠移動
  bounds: { x: [-19.5, 19.5], z: [-20.0, 3.4] },
});
const creatureSound = new CreatureSound();
creature.sound = creatureSound;
// 背景小生物也會自己覓食長大，偶爾發出長笛般的悠長呼喚（共享同一套空間殘響）
life.onVoice = (info) => creatureSound.lifeVoice(info);

// ── 第四面牆互動：主生物突然撲到鏡頭前，像一團黏液罩住我們，再從體內伸出觸手戳戳 ──
const ambush = new AmbushSystem({
  scene,
  camera,
  creature,
  ripples,
  sparks,
  sound: creatureSound,
  overlay: document.getElementById('ambush-overlay'),
  glowTexture,
});
soundToggle?.addEventListener('click', async () => {
  const enabled = await creatureSound.toggle();
  soundToggle.textContent = enabled ? '聲音：開' : '聲音：關';
  soundToggle.setAttribute('aria-pressed', String(enabled));
  soundToggle.title = enabled ? '點一下關閉聲音' : '點一下開啟聲音';
});

// 左上角 About：收合式說明面板（生物設定、環境與機制）
const aboutChevron = aboutToggle?.querySelector('.about-chevron');
function setAboutOpen(open) {
  if (!about || !aboutToggle || !aboutPanel) return;
  about.classList.toggle('open', open);
  aboutToggle.setAttribute('aria-expanded', String(open));
  aboutPanel.setAttribute('aria-hidden', String(!open));
  if (aboutChevron) aboutChevron.textContent = open ? '−' : '+';
}
aboutToggle?.addEventListener('click', () => {
  setAboutOpen(!about.classList.contains('open'));
});
document.addEventListener('pointerdown', (event) => {
  if (!about?.classList.contains('open')) return;
  if (!about.contains(event.target)) setAboutOpen(false);
});

// 底部按鈕與鍵盤 1–5 共用同一套入口：
//   1 解體／2 冬眠／3 誘捕（狀態切換）；4 繁殖；5 撲鏡頭
const actionButtons = Array.from(document.querySelectorAll('#keys button'));
const KEY_ACTIONS = {
  '1': 'disassemble',
  '2': 'hibernate',
  '3': 'attract',
  '4': 'reproduce',
  '5': 'ambush',
};

function runAction(action) {
  if (action === 'ambush') ambush.trigger();
  else if (action === 'reproduce') creature.triggerSplit();
  else creature.startIdleAction(action);
  syncActionButtons();
}

for (const button of actionButtons) {
  button.addEventListener('click', () => {
    runAction(button.dataset.action);
    button.blur();
  });
}

function syncActionButtons() {
  const a = creature.idleAction;
  for (const button of actionButtons) {
    const type = button.dataset.action;
    if (type === 'ambush') {
      button.classList.toggle('active', ambush.active);
      button.setAttribute('aria-pressed', String(ambush.active));
      continue;
    }
    if (type === 'reproduce') {
      const active = creature.split.active;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      continue;
    }
    let active = a.type === type;
    if (type === 'disassemble') {
      // 只有真正散落時才算「開」，重組中不亮
      active = active && (a.mode === 'scatter' || a.mode === 'rest');
    } else {
      active = active && a.mode !== 'exit';
    }
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

// 左下角狀態面板：生命值（螢光橘雨傷害）與進化階段
const vitalPanel = document.getElementById('vital');
const vitalHealth = document.getElementById('vital-health');
const vitalEvolve = document.getElementById('vital-evolve');
const vitalStage = document.getElementById('vital-stage');
const vitalNote = document.getElementById('vital-note');
const vitalCache = { hp: -1, evo: -1, stage: '', note: '', low: false, hurt: false };

function syncVitalUI() {
  const hp = THREE.MathUtils.clamp(creature.health, 0, 1);
  const hpPct = Math.round(hp * 1000) / 10;
  if (hpPct !== vitalCache.hp) {
    vitalCache.hp = hpPct;
    vitalHealth.style.width = `${hpPct}%`;
  }
  const low = hp < 0.35;
  if (low !== vitalCache.low) {
    vitalCache.low = low;
    vitalHealth.classList.toggle('low', low);
  }
  const hurt = creature.hurtVisual > 0.25;
  if (hurt !== vitalCache.hurt) {
    vitalCache.hurt = hurt;
    vitalPanel.classList.toggle('hurt', hurt);
  }
  const evoTotal = 3 * 3;
  const evoPct = Math.round(Math.min(1, creature.mealsEaten / evoTotal) * 100);
  if (evoPct !== vitalCache.evo) {
    vitalCache.evo = evoPct;
    vitalEvolve.style.width = `${evoPct}%`;
  }
  const stage = `${creature.evolutionStage}/3`;
  if (stage !== vitalCache.stage) {
    vitalCache.stage = stage;
    vitalStage.textContent = stage;
  }
  let note;
  if (creature.dead) {
    note = '解體中・等待下一個體接班';
  } else if (creature.resetAnim?.active) {
    const ra = creature.resetAnim;
    if (ra.phase === 'charge') note = '變身中・零件匯聚蓄光';
    else if (ra.phase === 'channel') note = '變身中・能量注入零件球';
    else if (ra.phase === 'scatter') note = '變身中・解放解體';
    else if (ra.birthP > 0) note = '變身中・重新聚合最小個體';
    else note = '變身中・零件再聚與能量匯聚';
  } else if (creature.resetAnim?.phase === 'done') {
    note = '變身完成・新的最小個體誕生';
  } else if (creature.rainExposure > 0.08) {
    note = creature.dormantPower > 0.62
      ? '地底休眠中・隔絕橘雨侵蝕'
      : '螢光橘雨侵蝕中・按 2 躲入冬眠';
  } else if (creature.evolutionStage >= 3) {
    note = '已達最終形態';
  } else {
    const nextAt = (creature.evolutionStage + 1) * 3;
    note = `再捕食 ${Math.max(0, nextAt - creature.mealsEaten)} 隻進化下一階`;
  }
  if (note !== vitalCache.note) {
    vitalCache.note = note;
    vitalNote.textContent = note;
  }
}

// 出生時先朝鏡頭看一眼，再開始漫遊
creature.yaw = 0;

// ── 滑鼠 / 觸控：左鍵移動或點生物分裂、右鍵生成個體、滾輪改變視角 ────
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const pointerHit = new THREE.Vector3();

let pointerHeld = false;
let lastCommand = -1e9;

// 視角縮放（滾輪控制）：1 = 預設距離，越大越遠
let viewZoom = 1;
let viewZoomTarget = 1;

function setRay(event) {
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
}

function groundPointFromEvent(event) {
  setRay(event);
  const hits = raycaster.intersectObject(ground.mesh, false);
  if (!hits.length) return null;
  return pointerHit.copy(hits[0].point);
}

function commandAt(event, force = false) {
  const now = performance.now();
  if (!force && now - lastCommand < 50) return;
  const p = groundPointFromEvent(event);
  if (!p) return;
  lastCommand = now;
  creature.setDestination(p.x, p.z, { isDrag: !force });
}

canvas.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

canvas.addEventListener('pointerdown', (event) => {
  // 右鍵：在點擊位置生成一隻同類個體
  if (event.button === 2) {
    const p = groundPointFromEvent(event);
    if (p && life.spawnAt) {
      life.spawnAt(p.x, p.z);
    } else if (p) {
      life.spawnOffspring({ x: p.x, z: p.z }, 0.5 + Math.random() * 0.18);
    }
    return;
  }

  if (event.button !== 0 && event.pointerType === 'mouse') return;

  // 先檢查是不是點在牠身上：點生物 = 繁殖，點地面 = 移動
  setRay(event);
  if (creature.hitTest(raycaster)) {
    creature.triggerSplit();
    syncActionButtons();
    lastCommand = performance.now();
    return;
  }

  pointerHeld = true;
  canvas.setPointerCapture?.(event.pointerId);
  commandAt(event, true);
});

canvas.addEventListener('pointermove', (event) => {
  if (!pointerHeld) return;
  commandAt(event);
});

function releasePointer(event) {
  pointerHeld = false;
  if (event?.pointerId !== undefined) {
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch {
      // 指標已經被放掉了，忽略
    }
  }
}
canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);
window.addEventListener('blur', () => releasePointer());

// 快捷鍵 1–5 與 R：
//   1／2／3 按一次進入該狀態、再按一次離開（狀態切換）；
//   4 繁殖（與左鍵點生物、底部按鈕相同入口）；5 撲鏡頭單次事件；
//   R 播放重置進化「變身」：零件匯聚蓄光 → 能量注入零件球 → 零件塌縮爆閃、生物解體 →
//     零件再聚＋能量再注入 → 白閃變身完成，重新聚合成 0 階、0.72 倍的新最小個體
//     （全程鏡頭推近、震動、閃光與分段音效，沒有環狀特效）。
window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.key === 'Escape' && about?.classList.contains('open')) {
    setAboutOpen(false);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || event.target?.isContentEditable) return;
  if (event.key === 'r' || event.key === 'R') {
    creature.resetEvolution();
    syncActionButtons();
    syncVitalUI();
    return;
  }
  const action = KEY_ACTIONS[event.key];
  if (action) runAction(action);
});

window.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const delta = Math.sign(event.deltaY);
    viewZoomTarget = THREE.MathUtils.clamp(viewZoomTarget + delta * 0.08, 0.55, 1.85);
  },
  { passive: false }
);
// TEMP-DEBUG（截圖驗證用，完成後移除）
if (new URLSearchParams(location.search).has('debug')) {
  window.__creature = creature;
  window.__life = life;
  window.__sound = creatureSound;
  window.__weather = weather;
  window.__ambush = ambush;
  window.__debris = debris;
  window.__actions = { runAction, syncActionButtons };
  window.__about = { setAboutOpen };
}

// ── 視窗縮放 ──────────────────────────────────────────────────────────
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.15));
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', onResize);

// ── 渲染迴圈 ──────────────────────────────────────────────────────────
const clock = new THREE.Clock();

let firstFrame = true;
let lastStrikeCount = 0;
let lastTransformFlash = '0';

// 鏡頭只左右跟隨；深度（Z）保持固定，生物往內走時鏡頭留在原地
const camFocus = new THREE.Vector3(0, 0, 0.8);
const CAM_Z_BASE = 0.8;

function animate() {
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;
  const frozen = impactState.active;
  const dt = frozen ? 0 : rawDt;

  if (impactState.active) {
    impactState.timer -= rawDt;
    if (impactState.timer <= 0) {
      impactState.active = false;
      impact.hide();
      canvas.style.filter = '';
      // 定格結束後，獵物才真正爆裂、主體吸食
      creature.finalizeImpact();
      impactState.prey = null;
    } else {
      // 黑白 → 黑白反相 → 黑白 → 正常
      const t = 1 - impactState.timer / impactState.duration; // 0..1
      if (t < 0.25) {
        canvas.style.filter = 'grayscale(1) contrast(1.2)';
      } else if (t < 0.5) {
        canvas.style.filter = 'grayscale(1) invert(1) contrast(1.2)';
      } else if (t < 0.75) {
        canvas.style.filter = 'grayscale(1) contrast(1.2)';
      } else {
        canvas.style.filter = 'none';
      }
    }
  }

  if (!frozen) {
    // 先讓天氣進入主體，螢光橘雨（rain／storm）的雨量才會即時變成淋雨傷害。
    creature.setWeather(weather.state);
    creature.update(dt, time);
    creatureSound.setWeather(weather.state);
    // 背景落石砸出火堆時，依火堆剩餘熱度把火焰層與爆裂聲拉高（燃燒聲跟著火勢慢慢退去）
    let burnHeat = 0;
    for (const fire of debris.crashFires || []) burnHeat += Math.max(0, 1 - fire.life);
    creatureSound.setEnvironment({
      fire: 1 + Math.min(2.6, burnHeat * 1.4),
      arc: 1 + Math.min(0.8, (creature.health < 0.25 && !creature.dead ? 0.4 : 0)),
    });
    creatureSound.update(dt);
    syncActionButtons();
    syncVitalUI();
    ripples.update(dt);
    sparks.update(dt);
    trail.update(dt);
    weather.update(dt, time);
    storm.update(dt, time);
    // 每次背景落雷都打一聲雷：依距離衰減、延遲抵達，雷暴時更響
    if (storm.strikeCount !== lastStrikeCount) {
      const extra = Math.min(2, storm.strikeCount - lastStrikeCount - 1);
      lastStrikeCount = storm.strikeCount;
      const dx = storm.flashPos.x - camera.position.x;
      const dz = storm.flashPos.z - camera.position.z;
      const distance = Math.hypot(dx, dz);
      const flash = weather.state?.stormFlash ?? 1;
      creatureSound.thunder({
        distance,
        pan: Math.max(-0.8, Math.min(0.8, dx / 28)),
        intensity: Math.min(1.6, (0.6 + flash * 0.45) * (1 + extra * 0.22)),
      });
    }
    shafts.update(time);
    dust.update(dt, time);
    haze.update(time);
    debris.update(dt, time);
    impactDust.update(dt);
    life.update(dt, time);
    sky.update(time);
    ground.uniforms.uTime.value = time;
    // 草：風場推進 + 主生物走過時把草壓開（進化後體型變大，壓草範圍也跟著放大）
    const grownRadius = creature.bodyRadius * creature.feedScale;
    const grassPush = Math.max(0, 1 - creature.dormantPower) * Math.min(1, 0.4 + grownRadius);
    ruins.updateGrass(time, creature.pos, grassPush, 2.4 + grownRadius * 1.6);
  }

  // ── R 重置進化「變身」：全畫面白閃、鏡頭拉近與衝擊震動 ─────────────
  const ra = creature.resetAnim;
  const transformFlash = ra.phase !== 'none' ? THREE.MathUtils.clamp(ra.screenFlash || 0, 0, 0.9) : 0;
  if (transformFlashEl) {
    const flashText = transformFlash > 0.003 ? transformFlash.toFixed(3) : '0';
    if (flashText !== lastTransformFlash) {
      lastTransformFlash = flashText;
      transformFlashEl.style.opacity = flashText;
    }
  }
  let transformKick = 0; // 正值 = 鏡頭拉近，負值 = 解放時往外彈開
  let transformShake = 0;
  if (ra.phase === 'charge') {
    // 零件匯聚蓄光：鏡頭慢慢逼近，帶著高頻細顫
    const e = THREE.MathUtils.smoothstep(ra.p, 0.05, 1);
    transformKick = 0.1 * e;
    transformShake = 0.025 * ra.p * (0.6 + 0.4 * Math.sin(time * 58)) + 0.012 * ra.flash;
  } else if (ra.phase === 'channel') {
    // 能量注入：鏡頭持續推近，震動隨充能變強
    const e = THREE.MathUtils.smoothstep(ra.p, 0, 1);
    transformKick = THREE.MathUtils.lerp(0.1, 0.19, e);
    transformShake = 0.03 + 0.04 * e + 0.015 * Math.sin(time * 44);
  } else if (ra.phase === 'scatter') {
    // 解放：鏡頭先被震開再回彈
    transformKick = 0.19 - 0.26 * (1 - Math.exp(-ra.p * 12));
    transformShake = 0.26 * Math.exp(-ra.p * 7);
  } else if (ra.phase === 'reform') {
    if (ra.birthP > 0) {
      // 變身完成：零件塌縮、碎片吸回，鏡頭重震一下
      const c = ra.birthP;
      transformKick = 0.2 + 0.05 * (1 - Math.exp(-c * 6));
      transformShake = 0.34 * Math.exp(-c * 5);
    } else if (ra.p < 0.33) {
      // 零件再聚：鏡頭從彈開的位置回穩
      const e = THREE.MathUtils.smoothstep(ra.p / 0.33, 0, 1);
      transformKick = THREE.MathUtils.lerp(-0.07, 0.04, e);
      transformShake = 0.08 * (1 - e);
    } else {
      // 能量再注入：鏡頭再次推近
      const e = THREE.MathUtils.smoothstep((ra.p - 0.33) / 0.34, 0, 1);
      transformKick = THREE.MathUtils.lerp(0.04, 0.2, e);
      transformShake = 0.025 + 0.03 * e;
    }
  } else if (ra.phase === 'done') {
    // 變身後的餘韻：鏡頭與震動平滑回落
    const d = ra.afterP ?? 0;
    transformKick = 0.24 * Math.exp(-d * 4.6);
    transformShake = 0.14 * Math.exp(-d * 9);
  }

  // ── 鏡頭：只跟 X 軸（左右），Z 深度固定；滾輪改變遠近與俯角 ─────
  camFocus.x += (creature.pos.x - camFocus.x) * (1 - Math.exp(-rawDt * 1.7));
  camFocus.z = CAM_Z_BASE;
  viewZoom += (viewZoomTarget - viewZoom) * (1 - Math.exp(-rawDt * 6));

  const driftX = Math.sin(time * 0.11) * 0.34;
  const driftY = Math.sin(time * 0.17) * 0.1;

  // 進化變大時鏡頭稍微拉遠，讓整隻主體仍留在畫面裡
  const growthPull = 1 + Math.max(0, creature.feedScale - 1) * 0.3;
  const camDist = 12.6 * viewZoom * growthPull * (1 - transformKick);
  const camH = 3.0 + 2.6 * viewZoom * growthPull;
  const lookH = 3.3 + 0.35 * (1 - (viewZoom - 0.55) / 1.3);

  // 獵殺定格時震一下（漫畫衝擊感）
  let shakeX = 0, shakeY = 0;
  if (impactState.active) {
    const k = Math.min(1, impactState.timer / 0.18);
    const amp = 0.18 * k;
    shakeX = (Math.random() - 0.5) * 2 * amp;
    shakeY = (Math.random() - 0.5) * 2 * amp;
  }
  if (fallShake > 0) {
    const envelope = fallShake / 0.62;
    const amp = 0.28 * envelope;
    shakeX += Math.sin(time * 58) * amp;
    shakeY += Math.cos(time * 47) * amp * 0.7;
    fallShake = Math.max(0, fallShake - rawDt);
  }
  // 撲鏡頭事件的鏡頭震動與側傾
  shakeX += ambush.shakeX;
  shakeY += ambush.shakeY;
  // R 重置進化「變身」的鏡頭震動（與撲鏡頭疊加，不會互相蓋掉）
  if (transformShake > 0.0005) {
    shakeX += Math.sin(time * 67) * transformShake;
    shakeY += Math.cos(time * 53) * transformShake * 0.8;
  }

  camera.position.set(camFocus.x + driftX + shakeX, camH + driftY + shakeY, camFocus.z + camDist);
  camera.lookAt(camFocus.x + 0.06 * Math.sin(time * 0.08) + shakeX * 0.3, lookH, camFocus.z - 0.8);
  if (ambush.roll) camera.rotateZ(ambush.roll);
  camera.updateMatrixWorld();

  // 撲鏡頭：在相機定位後把主生物拉到鏡頭前（或跳回原位）
  ambush.update(dt, time, frozen);

  keyLight.position.copy(camFocus).addScaledVector(sunDirection, 72);
  keyLight.target.position.copy(camFocus);
  keyLight.target.updateMatrixWorld();

  // 畫面照常渲染；定格時由 CSS 濾鏡變黑白並疊加放射短線
  renderer.render(scene, camera);

  if (firstFrame) {
    firstFrame = false;
    fade?.classList.add('out');
  }

  requestAnimationFrame(animate);
}

animate();
