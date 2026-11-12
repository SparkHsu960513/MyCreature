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

/**
 * m2-species3D 入口。
 * 只做三件事：搭好 3D 舞台（相機 / 燈光 / 地面 / 廢墟天空）、建立生物、啟動渲染迴圈。
 * 生物的思考與走路全部封裝在 SlimeCreature 裡。
 */

const canvas = document.getElementById('scene');
const fade = document.getElementById('fade');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.22;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

// ── 場景 ──────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
// 晴天遠處的空氣：淡淡的暖灰藍，而不是末世感的沙塵
scene.fog = new THREE.FogExp2(0xcfd4c9, 0.0066);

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
const hemi = new THREE.HemisphereLight(0xdff2ff, 0x9a8863, 1.75);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff4dc, 3.7);
keyLight.position.copy(sunDirection).multiplyScalar(72);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.left = -42;
keyLight.shadow.camera.right = 42;
keyLight.shadow.camera.top = 42;
keyLight.shadow.camera.bottom = -42;
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 210;
keyLight.shadow.bias = -0.0006;
keyLight.shadow.normalBias = 0.05;
keyLight.shadow.radius = 3;
scene.add(keyLight);
scene.add(keyLight.target);

const rimLight = new THREE.DirectionalLight(0x9fe2ff, 0.65);
rimLight.position.set(10, 6.0, 7.0);
scene.add(rimLight);

const coolFill = new THREE.DirectionalLight(0xb4cbe2, 0.4);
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

// 讓廢墟與漂浮殘骸真的把影子投到地面上
for (const root of [ruins.group, debris.group]) {
  root.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

// ── 在殘骸之間穿梭的小生物 ────────────────────────────────────────────
const life = new BackgroundLife({ glowTexture });
scene.add(life.group);

// ── 陽光光束與灰塵 ────────────────────────────────────────────────────
const shafts = new SunShafts({ count: 9, color: 0xffe2b4, sunPosition });
shafts.setTexture(glowTexture);
scene.add(shafts.group);

const dust = new Dust({ count: 900, texture: glowTexture });
scene.add(dust.points);

// ── 貼地霧帶：把前景、中景、遠景分層 ──────────────────────────────────
const haze = new Haze({ texture: glowTexture, count: 7 });
scene.add(haze.group);

// ── 背景電磁風暴 ──────────────────────────────────────────────────────
const storm = new Storm(scene, { glowTexture, boltCount: 6 });

// ── 生物 ──────────────────────────────────────────────────────────────
const ripples = new RipplePool(scene, 16);
const sparks = new SparkPool(scene, glowTexture, 64);
const trail = new TrailPool(scene, 48);

// 電擊命中時的漫畫式負片閃光（同時通知主迴圈做鏡頭震動）
let impactShake = 0;
const impact = new ImpactFlash({
  onShake: (strength) => {
    impactShake = Math.max(impactShake, strength);
  },
});

const creature = new SlimeCreature({
  scene,
  ripples,
  sparks,
  trail,
  glowTexture,
  preyHerd: life,
  onImpact: () => impact.trigger(1),
  // 左右各 3 倍、往深處 2 倍：世界夠大，鏡頭會跟著牠移動
  bounds: { x: [-19.5, 19.5], z: [-20.0, 3.4] },
});

// 出生時先朝鏡頭看一眼，再開始漫遊
creature.yaw = 0;

// ── 滑鼠 / 觸控：點地面就叫牠過去 ──────────────────────────────────────
// 用射線打在地面平面上，換算成世界座標再交給 creature.setDestination。
// 按住拖曳時也可以連續指定方向（有節流，避免每個 pointermove 都丟漣漪）。
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const pointerHit = new THREE.Vector3();

let pointerHeld = false;
let lastCommand = -1e9;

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
  if (!force && now - lastCommand < 70) return;
  const p = groundPointFromEvent(event);
  if (!p) return;
  lastCommand = now;
  creature.setDestination(p.x, p.z);
}

canvas.addEventListener('pointerdown', (event) => {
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

// ── 視窗縮放 ──────────────────────────────────────────────────────────
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', onResize);

// ── 渲染迴圈 ──────────────────────────────────────────────────────────
const clock = new THREE.Clock();
let firstFrame = true;

// 鏡頭要跟隨的點：不是死盯著生物，而是慢慢追上去
const camFocus = new THREE.Vector3(0, 0, 0.8);

function animate() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;

  creature.update(dt, time);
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

  // ── 鏡頭：世界變大之後，牠走到哪裡，鏡頭就慢慢跟到哪裡 ──────────
  camFocus.x += (creature.pos.x - camFocus.x) * (1 - Math.exp(-dt * 1.7));
  camFocus.z += (creature.pos.z - camFocus.z) * (1 - Math.exp(-dt * 1.2));

  impactShake *= Math.exp(-dt * 7.5);
  const shakeAmp = impactShake * 0.42;
  const shakeX = Math.sin(time * 91.0) * shakeAmp;
  const shakeY = Math.cos(time * 77.0) * shakeAmp * 0.72;
  const shakeZ = Math.sin(time * 63.0) * shakeAmp * 0.4;

  const driftX = Math.sin(time * 0.11) * 0.34;
  const driftY = Math.sin(time * 0.17) * 0.1;

  camera.position.set(
    camFocus.x + driftX + shakeX,
    5.4 + driftY + shakeY,
    camFocus.z + 12.6 + shakeZ
  );
  camera.lookAt(
    camFocus.x + 0.06 * Math.sin(time * 0.08),
    1.65,
    camFocus.z - 0.8 + shakeZ * 0.5
  );

  // 陰影範圍跟著生物移動，走到場地邊緣也還是有影子
  keyLight.position.copy(camFocus).addScaledVector(sunDirection, 72);
  keyLight.target.position.copy(camFocus);
  keyLight.target.updateMatrixWorld();

  renderer.render(scene, camera);

  if (firstFrame) {
    firstFrame = false;
    fade?.classList.add('out');
  }

  requestAnimationFrame(animate);
}

animate();
