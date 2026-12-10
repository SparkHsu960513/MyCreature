import * as THREE from './vendor/three.module.js';
import { createGround } from './js/ground.js';
import { RipplePool, SparkPool, TrailPool } from './js/effects.js';
import { SlimeCreature } from './js/creature.js';
import { makeRadialTexture } from './js/slime.js';
import { Sky } from './js/sky.js';
import { Ruins } from './js/ruins.js';
import { FloatingDebris } from './js/debris.js';
import { BackgroundLife } from './js/life.js';
import { SunShafts, Dust, Haze } from './js/atmosphere.js';
import { Storm } from './js/storm.js';
import { ImpactFlash } from './js/impact.js';
import { CreatureSound } from './js/sound.js';

/**
 * m2-species3D 入口。
 * 只做三件事：搭好 3D 舞台（相機 / 燈光 / 地面 / 廢墟天空）、建立生物、啟動渲染迴圈。
 * 生物的思考與走路全部封裝在 SlimeCreature 裡。
 */

const canvas = document.getElementById('scene');
const fade = document.getElementById('fade');
const soundToggle = document.getElementById('sound-toggle');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
// 效能優先：DPR 上限 1.15 + PCFShadowMap 可大幅減輕高解析螢幕像素與陰影負擔
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.15));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.38;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

// ── 場景 ──────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
// 晴天遠處的空氣：很淡，讓陽光和遠景保有通透感
scene.fog = new THREE.FogExp2(0xdce6e8, 0.0042);

const camera = new THREE.PerspectiveCamera(
  45,
  window.innerWidth / window.innerHeight,
  0.1,
  520
);
camera.position.set(0, 5.4, 12.6);

// 太陽在左後上方：高度拉高，讓光從畫面的左上斜射進來
const sunPosition = new THREE.Vector3(-48, 42, -52);
const sunDirection = sunPosition.clone().normalize();

// 一張「中心亮、邊緣透明」的圓形貼圖，光暈、灰塵、火花與小生物都會用到
const glowTexture = makeRadialTexture(256);

// ── 天空 ──────────────────────────────────────────────────────────────
const sky = new Sky({ sunDirection });
scene.add(sky.mesh);

// ── 燈光：晴朗的正午陽光（左上斜射）+ 藍天補光 + 一點冷色輪廓 ──────────
const hemi = new THREE.HemisphereLight(0xe8f6ff, 0xa89366, 1.85);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff8e4, 5.2);
keyLight.position.copy(sunDirection).multiplyScalar(72);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(768, 768);
keyLight.shadow.camera.left = -36;
keyLight.shadow.camera.right = 36;
keyLight.shadow.camera.top = 36;
keyLight.shadow.camera.bottom = -36;
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 190;
keyLight.shadow.bias = -0.0008;
keyLight.shadow.normalBias = 0.04;
scene.add(keyLight);
scene.add(keyLight.target);

const rimLight = new THREE.DirectionalLight(0xb8ecff, 0.55);
rimLight.position.set(10, 6.0, 7.0);
scene.add(rimLight);

const coolFill = new THREE.DirectionalLight(0xc8ddf0, 0.35);
coolFill.position.set(-3, 5, 10);
scene.add(coolFill);

// ── 地面 ──────────────────────────────────────────────────────────────
const ground = createGround({ size: 200 });
scene.add(ground.mesh);

// 影子承接面：蓋在地面上方一點點，只顯示「被遮住的暗度」。
// 這樣方向光的陰影就可以落在這個自訂著色器的地面上，又不會蓋掉它的紋理。
const shadowCatcher = new THREE.Mesh(
  new THREE.PlaneGeometry(180, 180),
  new THREE.ShadowMaterial({ color: 0x241a10, opacity: 0.34 })
);
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.position.y = 0.006;
shadowCatcher.receiveShadow = true;
scene.add(shadowCatcher);

// ── 廢墟 ──────────────────────────────────────────────────────────────
const ruins = new Ruins({ seed: 20261112 });
scene.add(ruins.group);

// ── 漂浮的大型殘骸與土塊 ──────────────────────────────────────────────
// 直接沿用廢墟的材質，讓浮在空中的水泥塊和地上的廢墟是同一種石頭
const debris = new FloatingDebris({ materials: ruins.materials, seed: 20261113, count: 16 });
scene.add(debris.group);

// 讓主要結構投影子；小型裝飾與極遠方剪影圖層不投影以節省效能，並凍結靜態廢墟矩陣
ruins.group.updateMatrixWorld(true);
const _tmpSize = new THREE.Vector3();
const _tmpWorldPos = new THREE.Vector3();
for (const root of [ruins.group, debris.group]) {
  const isStaticRuins = root === ruins.group;
  root.traverse((obj) => {
    if (isStaticRuins) {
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
const shafts = new SunShafts({ count: 5, color: 0xffe8b8, sunPosition });
shafts.setTexture(glowTexture);
scene.add(shafts.group);

const dust = new Dust({ count: 220, texture: glowTexture });
scene.add(dust.points);

// ── 貼地霧帶：把前景、中景、遠景分層 ──────────────────────────────────
const haze = new Haze({ texture: glowTexture, count: 4 });
scene.add(haze.group);

// ── 背景電磁風暴 ──────────────────────────────────────────────────────
const storm = new Storm(scene, { glowTexture, boltCount: 6 });

// ── 生物 ──────────────────────────────────────────────────────────────
const ripples = new RipplePool(scene, 16);
const sparks = new SparkPool(scene, glowTexture, 64);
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
      sparks.burst(new THREE.Vector3(prey.holder.position.x, 0.5, prey.holder.position.z), 0xffffff, 24);
      sparks.burst(new THREE.Vector3(prey.holder.position.x, 0.5, prey.holder.position.z), 0x111111, 18);
    }

    impact.trigger();
  },
  // 左右各 3 倍、往深處 2 倍：世界夠大，鏡頭會跟著牠移動
  bounds: { x: [-19.5, 19.5], z: [-20.0, 3.4] },
});
const creatureSound = new CreatureSound();
creature.sound = creatureSound;
soundToggle?.addEventListener('click', async () => {
  const enabled = await creatureSound.toggle();
  soundToggle.textContent = enabled ? '聲音：開' : '聲音：關';
  soundToggle.setAttribute('aria-pressed', String(enabled));
});

// 底部按鈕與鍵盤 1／2／3 共用同一套狀態切換
const actionButtons = Array.from(document.querySelectorAll('#keys button'));
for (const button of actionButtons) {
  button.addEventListener('click', () => {
    creature.startIdleAction(button.dataset.action);
    button.blur();
  });
}

function syncActionButtons() {
  const a = creature.idleAction;
  for (const button of actionButtons) {
    const type = button.dataset.action;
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

// 出生時先朝鏡頭看一眼，再開始漫遊
creature.yaw = 0;

// ── 滑鼠 / 觸控：左鍵移動或點生物分裂、右鍵生成個體、滾輪改變視角 ────
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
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
  if (!raycaster.ray.intersectPlane(groundPlane, pointerHit)) return null;
  return pointerHit;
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

  // 先檢查是不是點在牠身上：點生物 = 分裂，點地面 = 移動
  setRay(event);
  if (creature.hitTest(raycaster)) {
    creature.split();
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

// 快捷鍵 1 / 2 / 3：按一次進入該狀態，再按一次離開（狀態切換，不會自動輪替）
window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.key === '1') creature.startIdleAction('disassemble');
  else if (event.key === '2') creature.startIdleAction('hibernate');
  else if (event.key === '3') creature.startIdleAction('attract');
});

canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const delta = Math.sign(event.deltaY);
    viewZoomTarget = THREE.MathUtils.clamp(viewZoomTarget + delta * 0.08, 0.55, 1.85);
  },
  { passive: false }
);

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
    creature.update(dt, time);
    creatureSound.update(dt);
    syncActionButtons();
    ripples.update(dt);
    sparks.update(dt);
    trail.update(dt);
    storm.update(dt, time);
    shafts.update(time);
    dust.update(dt, time);
    haze.update(time);
    debris.update(time);
    life.update(dt, time);
    sky.update(time);
    ground.uniforms.uTime.value = time;
  }

  // ── 鏡頭：只跟 X 軸（左右），Z 深度固定；滾輪改變遠近與俯角 ─────
  camFocus.x += (creature.pos.x - camFocus.x) * (1 - Math.exp(-rawDt * 1.7));
  camFocus.z = CAM_Z_BASE;
  viewZoom += (viewZoomTarget - viewZoom) * (1 - Math.exp(-rawDt * 6));

  const driftX = Math.sin(time * 0.11) * 0.34;
  const driftY = Math.sin(time * 0.17) * 0.1;

  const camDist = 12.6 * viewZoom;
  const camH = 3.0 + 2.6 * viewZoom;
  const lookH = 1.35 + 0.35 * (1 - (viewZoom - 0.55) / 1.3);

  // 獵殺定格時震一下（漫畫衝擊感）
  let shakeX = 0, shakeY = 0;
  if (impactState.active) {
    const k = Math.min(1, impactState.timer / 0.18);
    const amp = 0.18 * k;
    shakeX = (Math.random() - 0.5) * 2 * amp;
    shakeY = (Math.random() - 0.5) * 2 * amp;
  }

  camera.position.set(camFocus.x + driftX + shakeX, camH + driftY + shakeY, camFocus.z + camDist);
  camera.lookAt(camFocus.x + 0.06 * Math.sin(time * 0.08) + shakeX * 0.3, lookH, camFocus.z - 0.8);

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
