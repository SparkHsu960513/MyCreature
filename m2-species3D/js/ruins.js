import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';
import {
  makeConcreteTexture,
  makeRustTexture,
  makeSoilTexture,
} from './textures.js';
import { createGrassField } from './grass.js';

/**
 * 產生遠景天際線剪影貼圖（動畫遠景層）。
 * 用一張帶透明背景的 Canvas 畫出崩塌塔樓、冷卻塔與天線輪廓，
 * 在 3D 裡只需一個平面就能呈現整排遠方城市廢墟，並隨鏡頭移動產生自然視差。
 */
function makeSkylineLayerTexture(seed, { width = 1536, height = 384, far = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const rand = makeRandom(seed);

  ctx.clearRect(0, 0, width, height);

  const baseColor = far ? 'rgba(112, 131, 158, 0.68)' : 'rgba(66, 78, 94, 0.93)';
  const rimColor = far ? 'rgba(255, 220, 176, 0.46)' : 'rgba(255, 212, 164, 0.58)';
  const darkColor = far ? 'rgba(92, 111, 140, 0.60)' : 'rgba(42, 52, 66, 0.95)';

  const count = far ? 36 : 28;
  for (let i = 0; i < count; i++) {
    const x = (i / count) * width + range(rand, -22, 22);
    const w = range(rand, far ? 24 : 28, far ? 76 : 86);
    const h = range(rand, height * 0.22, far ? height * 0.84 : height * 0.76);
    const y = height - h;

    // 建築本體
    ctx.fillStyle = rand() > 0.45 ? baseColor : darkColor;
    ctx.fillRect(x, y, w, h);

    // 左上方太陽擦邊暖光（讓剪影有方向感）
    ctx.fillStyle = rimColor;
    ctx.fillRect(x, y, Math.max(2, w * 0.06), h * 0.85);

    // 崩掉的斜角或樓頂缺塊
    if (rand() < 0.65) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      if (rand() < 0.5) {
        ctx.moveTo(x - 2, y - 2);
        ctx.lineTo(x + w * range(rand, 0.35, 0.85), y - 2);
        ctx.lineTo(x - 2, y + range(rand, 14, 52));
      } else {
        ctx.moveTo(x + w + 2, y - 2);
        ctx.lineTo(x + w * range(rand, 0.2, 0.65), y - 2);
        ctx.lineTo(x + w + 2, y + range(rand, 14, 52));
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 近一點的遠景樓加上幾排破損窗洞
    if (!far && rand() < 0.65) {
      const cols = Math.max(2, Math.floor(w / 13));
      const rows = Math.max(3, Math.floor(h / 18));
      for (let r = 1; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (rand() < 0.42) continue;
          const wx = x + 5 + c * ((w - 10) / cols);
          const wy = y + 10 + r * 15;
          if (wy + 8 > height - 10) continue;
          ctx.fillStyle = rand() > 0.88 ? 'rgba(255, 224, 168, 0.55)' : 'rgba(34, 40, 44, 0.55)';
          ctx.fillRect(wx, wy, 5, 8);
        }
      }
    }

    // 屋頂天線 / 尖塔
    if (rand() < 0.45) {
      const mx = x + w * range(rand, 0.25, 0.75);
      const mh = range(rand, 16, 46);
      ctx.fillStyle = darkColor;
      ctx.fillRect(mx - 1, Math.max(4, y - mh), 2, mh);
      if (rand() < 0.5) {
        ctx.fillRect(mx - 8, Math.max(6, y - mh * 0.7), 16, 1.5);
      }
    }

  }

  // 底部柔化進地平線霧氣（暖沙色，和場景霧一致）
  const fadeGrad = ctx.createLinearGradient(0, height * 0.62, 0, height);
  fadeGrad.addColorStop(0, 'rgba(226, 205, 172, 0)');
  fadeGrad.addColorStop(1, far ? 'rgba(226, 205, 172, 0.80)' : 'rgba(226, 205, 172, 0.46)');
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = fadeGrad;
  ctx.fillRect(0, height * 0.65, width, height * 0.35);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 幾何合批收集器：把幾百個相同材質的方塊 / 圓柱 / 碎石合併成單一 InstancedMesh，
 * 大幅降低 WebGL Draw Call 數量。
 */
class BatchBuilder {
  constructor() {
    this.buckets = new Map();
    this._dummy = new THREE.Object3D();
  }

  push(key, geoType, mat, { x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0 }) {
    const bucketKey = `${geoType}:${key}`;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = { geoType, mat, items: [] };
      this.buckets.set(bucketKey, bucket);
    }
    bucket.items.push({ x, y, z, sx, sy, sz, rx, ry, rz });
  }

  buildInto(group, { castShadow = false, receiveShadow = true, shadowTag = '' } = {}) {
    const geos = {
      box: makeBeveledBoxGeometry(),
      cyl: new THREE.CylinderGeometry(1, 1, 1, 8),
      rock: new THREE.DodecahedronGeometry(1, 0),
      // 多幾段縱向頂點，讓草葉彎曲而不是整片只在尖端折一下。
      plane: new THREE.PlaneGeometry(1, 1.4, 1, 4),
    };

    for (const bucket of this.buckets.values()) {
      const count = bucket.items.length;
      if (count === 0) continue;
      const mesh = new THREE.InstancedMesh(geos[bucket.geoType], bucket.mat, count);
      for (let i = 0; i < count; i++) {
        const it = bucket.items[i];
        this._dummy.position.set(it.x, it.y, it.z);
        this._dummy.rotation.set(it.rx, it.ry, it.rz);
        this._dummy.scale.set(it.sx, it.sy, it.sz);
        this._dummy.updateMatrix();
        mesh.setMatrixAt(i, this._dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      if (shadowTag) mesh.userData[shadowTag] = true;
      group.add(mesh);
    }
  }
}

/** 帶倒角的方塊：邊緣有一小段斜面，光打上去會出現亮邊，方塊就不會像紙片。 */
function makeBeveledBoxGeometry(bevel = 0.035) {
  const inner = 1 - bevel * 2;
  const shape = new THREE.Shape();
  shape.moveTo(-inner / 2, -inner / 2);
  shape.lineTo(inner / 2, -inner / 2);
  shape.lineTo(inner / 2, inner / 2);
  shape.lineTo(-inner / 2, inner / 2);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: inner,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 1,
  });
  geo.translate(0, 0, -inner / 2);
  geo.computeVertexNormals();
  return geo;
}

/** 岩層貼圖：一層一層水平堆疊的沉積岩，帶裂縫與底部陰影，避免峭壁變成素色多邊形。 */
/** 建築底部的接觸陰影：一片柔邊黑圓，讓大樓看起來「站在地上」而不是浮著。 */
function makeGroundShadeTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(18,18,16,0.52)');
  g.addColorStop(0.55, 'rgba(18,18,16,0.22)');
  g.addColorStop(1, 'rgba(18,18,16,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 單層樓的窗帶貼圖：一排窗＋窗框＋樓板陰影，貼在細長的水平板件上不會被拉成模糊色塊。 */
function makeWindowStripTexture(seed = 77) {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const rand = makeRandom(seed);

  // 混凝土底（壓暗一點，讓窗戶與受光邊緣跳出來；帶一點暖灰，和整體日光呼應）
  ctx.fillStyle = '#827c73';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(50,54,58,${0.04 + rand() * 0.1})`;
    ctx.fillRect(rand() * w, rand() * h, 20 + rand() * 80, 4 + rand() * 26);
  }

  // 窗：一排 16 格，有些破、有些亮著
  const cols = 16;
  const cw = w / cols;
  for (let c = 0; c < cols; c++) {
    const x = c * cw + cw * 0.18;
    const y = h * 0.20;
    const ww = cw * 0.64;
    const wh = h * 0.52;
    const roll = rand();
    if (roll > 0.86) {
      ctx.fillStyle = 'rgba(255,214,150,0.55)';
    } else if (roll > 0.28) {
      ctx.fillStyle = 'rgba(24,29,33,0.88)';
    } else {
      ctx.fillStyle = 'rgba(14,18,22,0.7)';
      ctx.fillRect(x, y, ww, wh);
      ctx.fillStyle = 'rgba(60,66,70,0.5)';
      ctx.fillRect(x + ww * 0.1, y, ww * 0.25, wh * 0.45);
      continue;
    }
    ctx.fillRect(x, y, ww, wh);
    // 窗框高光
    ctx.strokeStyle = 'rgba(180,186,190,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, ww - 1, wh - 1);
  }

  // 上下樓板陰影
  ctx.fillStyle = 'rgba(38,42,46,0.55)';
  ctx.fillRect(0, 0, w, h * 0.12);
  ctx.fillStyle = 'rgba(30,34,38,0.45)';
  ctx.fillRect(0, h * 0.88, w, h * 0.12);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

function makeStrataTexture(seed = 5150) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rand = makeRandom(seed);

  ctx.fillStyle = '#5b5952';
  ctx.fillRect(0, 0, size, size);

  // 一層一層的岩層：每層高度不一，顏色有深有淺，邊界帶一點波浪
  let y = 0;
  while (y < size) {
    const layerH = 10 + rand() * 34;
    const tone = 70 + rand() * 55;
    ctx.fillStyle = `rgb(${tone},${tone - 3},${tone - 10})`;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= size; x += 32) {
      ctx.lineTo(x, y + Math.sin(x * 0.03 + y) * 3.5);
    }
    ctx.lineTo(size, y + layerH);
    for (let x = size; x >= 0; x -= 32) {
      ctx.lineTo(x, y + layerH + Math.sin(x * 0.026 + y * 1.7) * 4.0);
    }
    ctx.closePath();
    ctx.fill();

    // 層與層之間的暗線
    ctx.strokeStyle = 'rgba(28,27,24,0.55)';
    ctx.lineWidth = 1.2 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= size; x += 32) ctx.lineTo(x, y + Math.sin(x * 0.03 + y) * 3.5);
    ctx.stroke();

    y += layerH;
  }

  // 垂直裂縫
  for (let i = 0; i < 14; i++) {
    const x = rand() * size;
    ctx.strokeStyle = 'rgba(22,21,19,0.5)';
    ctx.lineWidth = 0.8 + rand() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x, rand() * size);
    let cx = x;
    let cy = 0;
    for (let j = 0; j < 6; j++) {
      cx += (rand() - 0.5) * 26;
      cy += 26 + rand() * 40;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  // 剝落碎屑
  for (let i = 0; i < 700; i++) {
    const v = 60 + rand() * 80;
    ctx.fillStyle = `rgba(${v},${v - 4},${v - 12},${0.10 + rand() * 0.24})`;
    ctx.fillRect(rand() * size, rand() * size, 1 + rand() * 4, 1 + rand() * 3);
  }

  // 越靠下越暗：模擬岩壁底部的遮蔽陰影
  const grad = ctx.createLinearGradient(0, size * 0.45, 0, size);
  grad.addColorStop(0, 'rgba(16,16,14,0)');
  grad.addColorStop(1, 'rgba(16,16,14,0.5)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, size * 0.45, size, size * 0.55);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.6, 1.6);
  tex.anisotropy = 4;
  return tex;
}

/** 以可重現的隨機半徑製作不規則地表斑塊，避免草墊／液池像幾何圓片。 */
function makeBlobGeometry(radiusX, radiusZ, rand, count = 13, variation = 0.26) {
  const shape = new THREE.Shape();
  const phase = rand() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const a = phase + (i / count) * Math.PI * 2;
    const wave = 1 + Math.sin(a * 3 + phase) * variation * 0.45 + (rand() - 0.5) * variation;
    const x = Math.cos(a) * radiusX * wave;
    const y = Math.sin(a) * radiusZ * wave;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 2);
}

function makeGrassCoverTexture(seed = 7821) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const rand = makeRandom(seed);
  ctx.fillStyle = '#748259';
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 1250; i++) {
    const shade = Math.floor(34 + rand() * 52);
    ctx.fillStyle = `rgba(${shade + 15},${shade + 25},${shade},${0.12 + rand() * 0.30})`;
    ctx.beginPath();
    ctx.ellipse(rand() * 128, rand() * 128, 1 + rand() * 5, 1 + rand() * 3, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * 動畫三層廢墟場景（混合式：遠景視差剪影 ＋ 中景精簡 3D ＋ 近景合批碎石草叢）。
 *
 * 將原本四五百個獨立 Mesh 濃縮為不到 30 個 Draw Call：
 *   1. 遠景層（Far）：2 張帶透明通道的霧化城市剪影平面，左右移動時有動畫視差。
 *   2. 中景層（Mid）：斷橋、冷卻塔、塔式吊車與樓房空殼，保留真實 3D 光影與體積感。
 *   3. 近景層（Near）：場地邊緣碎石與雜草用 InstancedMesh 合批，單次繪製完成。
 */
export class Ruins {
  constructor({ seed = 20261112, envTexture = null } = {}) {
    this.group = new THREE.Group();
    this.envTexture = envTexture;
    const rand = makeRandom(seed);

    const concreteMap = makeConcreteTexture(11);
    concreteMap.repeat.set(2, 2);
    const facadeMap = makeWindowStripTexture(23);
    facadeMap.repeat.set(3, 1);
    this._groundShade = {
      geo: new THREE.PlaneGeometry(1, 1),
      mat: new THREE.MeshBasicMaterial({
        map: makeGroundShadeTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.68,
      }),
    };
    const rustMap = makeRustTexture(37);
    rustMap.repeat.set(2, 2);
    const soilMap = makeSoilTexture(53);
    soilMap.repeat.set(2, 2);

    // 保留 materials 供 FloatingDebris 共用
    this.materials = {
      concrete: new THREE.MeshStandardMaterial({
        color: 0x7c7972,
        map: concreteMap,
        roughness: 0.95,
        metalness: 0.05,
        flatShading: true,
      }),
      facade: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: facadeMap,
        roughness: 0.92,
        metalness: 0.05,
        flatShading: true,
      }),
      charred: new THREE.MeshStandardMaterial({
        color: 0x3c3b3a,
        roughness: 0.98,
        metalness: 0.03,
        flatShading: true,
      }),
      metal: new THREE.MeshPhysicalMaterial({
        color: 0x7c858d,
        roughness: 0.3,
        metalness: 0.82,
        clearcoat: 0.52,
        clearcoatRoughness: 0.22,
        envMap: envTexture,
        envMapIntensity: 0.65,
        flatShading: true,
      }),
      rust: new THREE.MeshStandardMaterial({
        color: 0xa06a46,
        map: rustMap,
        roughness: 0.86,
        metalness: 0.35,
        envMap: envTexture,
        envMapIntensity: 0.20,
        flatShading: true,
      }),
      soil: new THREE.MeshStandardMaterial({
        color: 0x8a7258,
        map: soilMap,
        roughness: 1.0,
        metalness: 0.0,
        flatShading: true,
      }),
    };

    this.grassTexture = null;
    // 草地改由 js/grass.js 的實例化草叢著色器負責（多葉叢 + 風場 + 角色推草）
    this.grassUniforms = { uGrassTime: { value: 0 } };
    this._grassPatches = [];
    this._weedSpots = [];
    this.grassField = null;

    // 分成「會投影的中景 3D 結構」與「不投影的近景碎石草叢」兩個合批器
    const midBatch = new BatchBuilder();
    const nearBatch = new BatchBuilder();

    // 1. 遠景層：動畫剪影圖層（2 個平面）
    this._farSkylineLayers(rand);
    this._naturalRidges(rand);
    this._orbitalMegastructures(rand);

    // 2. 中景層：地標結構 + 合批斷牆/空殼/車輛/吊車
    this._megastructures(rand, midBatch);
    this._brokenWallsAndColumns(rand, midBatch);
    this._buildingShells(rand, midBatch);
    this._vehicles(rand, midBatch);
    this._crane(rand, midBatch);
    this._cablesAndBanners(rand);

    // 3. 近景層：場地邊緣殘骸、碎石與雜草（全部合批）
    this._nearDebrisAndRubble(rand, nearBatch);
    this._weeds(rand, nearBatch);
    this._groundEcology(rand, nearBatch);

    midBatch.buildInto(this.group, {
      castShadow: true,
      receiveShadow: true,
      shadowTag: 'keepShadow',
    });
    nearBatch.buildInto(this.group, {
      castShadow: false,
      receiveShadow: true,
      shadowTag: 'keepShadow',
    });

    // 4. 草地：獨立的實例化草叢（多葉叢 + 風場 + 被主生物推開）
    this.grassField = createGrassField({
      patches: this._grassPatches,
      weeds: this._weedSpots,
      seed: seed ^ 0x9e37,
      sunDirection: new THREE.Vector3(-56, 19, 16).normalize(),
    });
    this.grassUniforms = this.grassField.uniforms;
    this.group.add(this.grassField.mesh);
  }

  /** 在物件底下補一片柔邊接觸陰影，讓矮塊、車輛看起來真的壓在地上。 */
  _contactShade(x, z, sx, sz) {
    const shade = new THREE.Mesh(this._groundShade.geo, this._groundShade.mat);
    shade.rotation.x = -Math.PI / 2;
    shade.position.set(x, 0.019, z);
    shade.scale.set(sx, sz, 1);
    shade.renderOrder = 1;
    this.group.add(shade);
    return shade;
  }

  /** 由 main.js 每幀呼叫：推進草風並把主角附近的草壓開。 */
  updateGrass(time, pushPos, pushStrength = 0, radius = 3.4) {
    this.grassField?.update(time, pushPos, pushStrength, radius);
    if (this.orbitalUniforms) this.orbitalUniforms.uTime.value = time;
  }

  /** 風化山脊與斷層峭壁：以重疊岩層形成有坡度的輪廓，不用單一幾何假裝地形。 */
  _naturalRidges(rand) {
    // 參考 Three.js terrain 範例：先建高度網格，再依高度著色，形成連續山脊輪廓。
    const terrain = new THREE.PlaneGeometry(148, 42, 148, 42);
    const pos = terrain.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const peaks = [
      [-65, 11, 13], [-45, 17, 12], [-24, 10, 15], [-3, 16, 13],
      [20, 12, 16], [43, 17, 13], [65, 10, 14],
    ];
    const lowStone = new THREE.Color(0x383a34);
    const highStone = new THREE.Color(0x777164);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const across = pos.getY(i);
      let ridge = 0;
      for (let p = 0; p < peaks.length; p++) {
        const [px, height, width] = peaks[p];
        const dx = (x - px) / width;
        const dy = across / (15 + (p % 3) * 2);
        ridge = Math.max(ridge, height * Math.exp(-(dx * dx + dy * dy) * 0.72));
      }
      const edgeFade = THREE.MathUtils.smoothstep(74 - Math.abs(x), 0, 12);
      const height = Math.max(0, ridge * edgeFade + Math.max(0, Math.sin(x * 0.24 + across * 0.09)) * 0.55);
      pos.setZ(i, height);
      const layer = THREE.MathUtils.clamp(height / 18 + Math.sin(height * 2.8 + x * 0.05) * 0.035, 0, 1);
      const color = lowStone.clone().lerp(highStone, layer);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    terrain.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    terrain.computeVertexNormals();
    terrain.computeBoundingBox();
    terrain.computeBoundingSphere();
    const ridgeMesh = new THREE.Mesh(terrain, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.98, metalness: 0, flatShading: false }));
    ridgeMesh.position.set(0, -2.8, -102);
    ridgeMesh.rotation.x = -Math.PI / 2;
    ridgeMesh.receiveShadow = true;
    ridgeMesh.castShadow = false;
    this.group.add(ridgeMesh);

    const strataMap = makeStrataTexture(5150);
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: 0xa9a294, map: strataMap, roughness: 0.99, metalness: 0.0, flatShading: true,
    });
    const strataMat = new THREE.MeshStandardMaterial({
      color: 0x8c857a, map: strataMap, roughness: 0.97, metalness: 0.0, flatShading: true,
    });
    const cliffGeo = makeBeveledBoxGeometry(0.05);

    // 左右近景斷崖：往外推到鏡頭邊緣（z 也退後），只當構圖框，
    // 不再用一大片素色多邊形擋住後面的巨構。
    for (const side of [-1, 1]) {
      const cliff = new THREE.Group();
      cliff.position.set(side * 29, 0, -38);
      cliff.scale.x = side;
      for (let tier = 0; tier < 5; tier++) {
        const width = 5.4 - tier * 0.58;
        const slab = new THREE.Mesh(cliffGeo, tier % 2 ? strataMat : ridgeMat);
        slab.position.set(tier * 0.24, tier * 1.12 + 0.75, 0.25 - tier * 0.14);
        slab.scale.set(width, 1.32 + (tier % 2) * 0.32, 3.4 - tier * 0.28);
        slab.rotation.set(0, (tier % 2 ? 1 : -1) * 0.05, (tier % 2 ? -1 : 1) * 0.07);
        slab.castShadow = true;
        slab.receiveShadow = true;
        cliff.add(slab);
      }
      // 水蝕後留下的垂直裂溝，以暗色窄岩片強化斷面深度。
      for (let seam = 0; seam < 4; seam++) {
        const face = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4.2, 0.12), strataMat);
        face.position.set(-3.2 + seam * 1.85, 2.2 + (seam % 2) * 0.35, 3.1);
        face.rotation.z = (seam - 1.5) * 0.035;
        face.castShadow = true;
        cliff.add(face);
      }
      this.group.add(cliff);
    }
  }

  /**
   * 後人類時代的天空：不再只有方盒子。
   *
   * 五千年後，地球軌道上的巨型建設（軌道環、戴森式球殼、圓柱狀生態艙）
   * 已經崩解，只剩巨大的曲面殘片掛在天上。這裡用三種曲面：
   *   1. 弧形的軌道環殘段（Torus 圓弧，斷斷續續）
   *   2. 球殼殘片（SphereGeometry 的局部球面，帶發光板格）
   *   3. 圓柱狀生態艙的裂片（CylinderGeometry 的開口側面）
   * 全部用冷色微光，和地面上暖色的廢墟、橘雨形成對比：
   * 「科技走到盡頭」的天空 vs「自然正在長回來」的地面。
   */
  _orbitalMegastructures(rand) {
    const uniforms = {
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(0xd9c8ad) },
      uFogDensity: { value: 0.0046 },
      uCool: { value: new THREE.Color(0x2c8a8a) },
      uWarm: { value: new THREE.Color(0xffa04a) },
    };
    this.orbitalUniforms = uniforms;

    const panelMaterial = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vW;
        varying vec3 vN;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vW = wp.xyz;
          vN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform vec3 uCool;
        uniform vec3 uWarm;
        varying vec2 vUv;
        varying vec3 vW;
        varying vec3 vN;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        void main() {
          // 板格接縫：把 UV 切成格子，靠近格線就亮起來
          vec2 cells = vec2(30.0, 20.0);
          vec2 f = abs(fract(vUv * cells) - 0.5) * 2.0;
          float seam = smoothstep(0.90, 1.0, max(f.x, f.y));

          // 隨機點亮的板塊（像還在運轉的居住層）
          vec2 cellId = floor(vUv * cells);
          float lit = step(0.72, hash(cellId)) * (0.4 + 0.6 * hash(cellId + 7.0));
          lit *= smoothstep(0.02, 0.4, vUv.y);

          // 緩慢掃過整片結構的能量帶
          float scan = smoothstep(0.72, 1.0, sin(vUv.y * 40.0 - uTime * 0.55) * 0.5 + 0.5);

          vec3 base = mix(vec3(0.035, 0.05, 0.06), vec3(0.08, 0.11, 0.12), vUv.y);
          vec3 col = base;
          col += uCool * seam * 0.85;
          col += uWarm * lit * 0.34;
          col += uCool * scan * 0.12;

          // 邊緣羽化，讓巨大曲面溶進天空
          float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x)
                     * smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
          float alpha = (0.44 + seam * 0.40 + lit * 0.12) * edge;

          float dist = length(cameraPosition - vW);
          float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fog, 0.0, 1.0) * 0.9);
          alpha *= 1.0 - clamp(fog, 0.0, 1.0) * 0.55;

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    // ── 1. 球殼殘片：斜掛在右後方天空，像被撕開的軌道城市外殼 ──────────
    const domeGeo = new THREE.SphereGeometry(58, 30, 20, Math.PI * 0.05, Math.PI * 0.72, Math.PI * 0.32, Math.PI * 0.46);
    const dome = new THREE.Mesh(domeGeo, panelMaterial);
    dome.position.set(56, 12, -128);
    dome.rotation.set(0.12, -0.5, -0.28);
    dome.renderOrder = 0;
    dome.userData.keepShadow = true;
    this.group.add(dome);

    // ── 2. 圓柱生態艙裂片：橫躺在左後方，破掉的側面露出板格 ──────────
    const habitatGeo = new THREE.CylinderGeometry(27, 27, 74, 34, 1, true, Math.PI * 0.1, Math.PI * 0.72);
    const habitat = new THREE.Mesh(habitatGeo, panelMaterial);
    habitat.position.set(-66, 14, -114);
    habitat.rotation.set(0.1, 0.9, 1.18);
    habitat.userData.keepShadow = true;
    this.group.add(habitat);

    // 破裂的環形支撐：沿著圓柱的直徑套幾圈，強調「這是巨大載具的殘骸」
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x3f4a4e,
      emissive: 0x123c3c,
      emissiveIntensity: 0.8,
      metalness: 0.8,
      roughness: 0.45,
      envMap: this.envTexture,
      envMapIntensity: 0.9,
    });
    for (let i = 0; i < 2; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(28.4, 0.78, 6, 36, Math.PI * 1.5), ringMat);
      ring.position.set(-66, 14, -114 + (i - 1) * 19);
      ring.rotation.set(0.1, 0.9, 1.18 + Math.PI / 2);
      ring.userData.keepShadow = true;
      this.group.add(ring);
    }

    // ── 3. 軌道環殘段：幾段巨大圓弧橫過天空，斷裂處留白 ────────────────
    const arcMat = new THREE.MeshStandardMaterial({
      color: 0x2d3a3f,
      emissive: 0x0b3d40,
      emissiveIntensity: 0.85,
      metalness: 0.85,
      roughness: 0.42,
      envMap: this.envTexture,
      envMapIntensity: 0.85,
    });
    const arcGlowMat = new THREE.MeshBasicMaterial({
      color: 0x5fe8dc,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // 主拱：一整段軌道環從城市背後升起、橫過半個天空。
    // 半徑與高度刻意配合鏡頭：頂端落在畫面頂緣附近，兩端沉進廢墟裡。
    // 天空只留一道主拱，其餘弧線拿掉：視覺重心集中在中央，不和左右巨構搶戲。
    const arcs = [
      { r: 96, tube: 1.9, arc: Math.PI * 0.5, pos: [-2, -76, -112], rot: [0.06, 0.04, 0.94] },
    ];
    for (const a of arcs) {
      const torus = new THREE.Mesh(new THREE.TorusGeometry(a.r, a.tube, 7, 60, a.arc), arcMat);
      torus.position.set(...a.pos);
      torus.rotation.set(...a.rot);
      torus.userData.keepShadow = true;
      this.group.add(torus);

      const glow = new THREE.Mesh(new THREE.TorusGeometry(a.r, a.tube * 0.22, 5, 60, a.arc), arcGlowMat);
      glow.position.copy(torus.position);
      glow.rotation.copy(torus.rotation);
      glow.userData.keepShadow = true;
      this.group.add(glow);
    }

    // ── 4.5 破碎的巨球殼：從地平線後方升起的巨大球面殘壁 ─────────────
    // 用地球半徑等級的球面切一塊，讓「天空」本身就是一個壞掉的結構，
    // 而不是幾棟樓疊起來的背景。頂緣刻意落在遠景剪影上方一點點。
    const shellRadius = 106;
    const shellCenterY = -71;
    const thetaStart = Math.PI * 0.18;
    const thetaLength = Math.PI * 0.32;
    const shellGeo = new THREE.SphereGeometry(
      shellRadius, 44, 18,
      Math.PI * 0.12, Math.PI * 0.76,
      thetaStart, thetaLength
    );
    const shell = new THREE.Mesh(shellGeo, panelMaterial);
    shell.position.set(0, shellCenterY, -198);
    shell.rotation.y = -0.12;
    shell.userData.keepShadow = true;
    shell.renderOrder = 0;
    this.group.add(shell);

    // 球殼頂緣的斷裂環：一圈發光細環，標出「這裡本來是完整的球」
    const rimRadius = shellRadius * Math.sin(thetaStart);
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(rimRadius, 0.82, 5, 64, Math.PI * 1.55),
      new THREE.MeshBasicMaterial({
        color: 0x5ff2de,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    rim.rotation.x = Math.PI / 2;
    rim.rotation.z = 0.4;
    rim.position.set(0, shellCenterY + shellRadius * Math.cos(thetaStart), -198);
    rim.userData.keepShadow = true;
    this.group.add(rim);

    // ── 6. 巨構層：天空裡的飛行母艦、沖天高塔與巨大軌道環 ──────────────
    // 這一層的用途是「尺度對比」：鏡頭裡看到幾十層樓高的東西，
    // 腳邊的主生物就自然顯得像這座城市裡的一隻小蟲。
    const giantHullMat = new THREE.MeshStandardMaterial({
      color: 0x3a464e,
      emissive: 0x071c1e,
      emissiveIntensity: 0.5,
      metalness: 0.82,
      roughness: 0.46,
      envMap: this.envTexture,
      envMapIntensity: 1.05,
      flatShading: true,
    });
    const giantDarkMat = new THREE.MeshStandardMaterial({
      color: 0x222c32,
      metalness: 0.82,
      roughness: 0.58,
      envMap: this.envTexture,
      envMapIntensity: 0.9,
      flatShading: true,
    });
    const giantGlowMat = new THREE.MeshBasicMaterial({
      color: 0x8dfff1,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const engineGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff7a33,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    // 6-1 飛行母艦：橫越左後方天空的長條艦體，腹部有肋骨與引擎光
    const carrier = new THREE.Group();
    const carrierHull = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 14), giantHullMat);
    carrierHull.scale.set(24, 3.2, 5.6);
    carrierHull.userData.keepShadow = true;
    carrier.add(carrierHull);

    // 艦艏：斜切的尖頭，指向左方
    const prow = new THREE.Mesh(new THREE.ConeGeometry(3.0, 9.5, 12), giantHullMat);
    prow.position.x = -26;
    prow.rotation.z = Math.PI / 2;
    prow.userData.keepShadow = true;
    carrier.add(prow);

    // 肋骨：沿著艦身一圈一圈的結構環
    for (let i = 0; i < 5; i++) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 4, 20), giantDarkMat);
      rib.position.x = -16 + i * 8;
      const k = Math.sqrt(Math.max(0.16, 1 - (rib.position.x / 24) ** 2));
      rib.scale.set(k * 5.6, k * 3.2, 1);
      rib.rotation.y = Math.PI / 2;
      rib.userData.keepShadow = true;
      carrier.add(rib);
    }

    // 艦橋與腹龍骨
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.0, 3.4), giantHullMat);
    bridge.position.set(-6, 2.6, 0);
    bridge.rotation.z = 0.06;
    bridge.userData.keepShadow = true;
    carrier.add(bridge);

    const keel = new THREE.Mesh(new THREE.BoxGeometry(34, 1.1, 1.9), giantDarkMat);
    keel.position.y = -2.6;
    keel.userData.keepShadow = true;
    carrier.add(keel);

    // 艦身發光窗帶：遠看是一條亮線，讓巨艦不像一塊漂浮的石頭
    for (const sideZ of [5.0, -5.0]) {
      const windowStrip = new THREE.Mesh(new THREE.BoxGeometry(30, 0.5, 0.26), giantGlowMat);
      windowStrip.position.set(0, 0.5, sideZ);
      carrier.add(windowStrip);
    }
    // 腹部長燈：從地面往上看時，這是辨認「這是一艘船」的關鍵線條。
    const keelLight = new THREE.Mesh(new THREE.BoxGeometry(26, 0.22, 0.5), engineGlowMat);
    keelLight.position.set(0, -3.35, 0);
    carrier.add(keelLight);

    // 尾部引擎：三顆橘色光球
    for (let i = 0; i < 3; i++) {
      const engine = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), engineGlowMat);
      engine.position.set(22.5, (i - 1) * 1.05, -1.6);
      engine.scale.set(1.7, 0.7, 0.7);
      carrier.add(engine);
    }

    // 位置刻意壓在「地平線上方一點點」：鏡頭俯視角度很斜，
    // 放太高會整個出畫，這裡讓艦體下緣壓在剪影上方、上緣切出畫面，
    // 看起來就是一台橫越天空的巨艦。
    // 母艦移到畫面左上緣：艦艏朝左、部分切出畫面，當成左側的收邊地標；
    // 中央天空刻意留空，給主拱與亂碼一點呼吸空間。
    carrier.position.set(-46, 24.0, -86);
    carrier.rotation.set(0.04, 0.30, 0.06);
    carrier.scale.setScalar(1.55);
    this.group.add(carrier);

    // 護航的小型艦：拉出距離感
    for (const [sx, sy, sz, s] of [[-8, 28.5, -100, 0.68], [-88, 32.0, -112, 0.56]]) {
      const escort = new THREE.Group();
      const body = new THREE.Mesh(new THREE.ConeGeometry(1.6, 6.0, 8), giantHullMat);
      body.rotation.z = Math.PI / 2;
      body.userData.keepShadow = true;
      escort.add(body);
      const tail = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 6), engineGlowMat);
      tail.position.x = 3.4;
      escort.add(tail);
      escort.position.set(sx, sy, sz);
      escort.scale.setScalar(s);
      escort.rotation.y = -0.2;
      this.group.add(escort);
    }

    // 6-2 沖天高塔：右後方一根插進雲裡的塔，塔身一段一段收窄
    const spire = new THREE.Group();
    const segments = [
      { y: 6, r: 5.4, h: 12 },
      { y: 17, r: 4.5, h: 10 },
      { y: 27, r: 3.6, h: 10 },
      { y: 37, r: 2.7, h: 10 },
      { y: 47, r: 1.9, h: 10 },
      { y: 57, r: 1.2, h: 10 },
    ];
    for (const seg of segments) {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(seg.r * 0.86, seg.r, seg.h, 8, 1), giantHullMat);
      tower.position.y = seg.y;
      tower.userData.keepShadow = true;
      spire.add(tower);

      // 樓層接縫的環形平台
      const platform = new THREE.Mesh(new THREE.CylinderGeometry(seg.r * 1.28, seg.r * 1.18, 0.55, 10), giantDarkMat);
      platform.position.y = seg.y - seg.h * 0.5 + 0.3;
      platform.userData.keepShadow = true;
      spire.add(platform);
    }

    // 塔身發光窗帶
    for (let i = 0; i < 10; i++) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(3.9 - i * 0.28, 3.9 - i * 0.28, 0.3, 8, 1, true), giantGlowMat);
      band.position.y = 9 + i * 4.6;
      spire.add(band);
    }

    // 塔頂天線與信標
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.35, 16, 5), giantDarkMat);
    antenna.position.y = 70;
    antenna.userData.keepShadow = true;
    spire.add(antenna);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), engineGlowMat);
    beacon.position.y = 78;
    spire.add(beacon);

    spire.scale.setScalar(1.16);
    spire.position.set(48, 0, -82);
    this.group.add(spire);

    // 6-3 巨大圓環：斜掛在高塔後方天空，像城市上空的軌道閘門
    const giantRing = (radius, tube, pos, rot, glowOpacity) => {
      const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 8, 72), giantHullMat);
      ringMesh.position.set(...pos);
      ringMesh.rotation.set(...rot);
      ringMesh.userData.keepShadow = true;
      this.group.add(ringMesh);

      const glowMesh = new THREE.Mesh(new THREE.TorusGeometry(radius, tube * 0.34, 6, 72), giantGlowMat.clone());
      glowMesh.material.opacity = glowOpacity;
      glowMesh.position.copy(ringMesh.position);
      glowMesh.rotation.copy(ringMesh.rotation);
      glowMesh.userData.keepShadow = true;
      this.group.add(glowMesh);
    };

    // 套在塔上的兩圈（半徑不同、傾角不同，互相切出破損感）
    giantRing(15.5, 0.78, [48, 8.6, -82], [1.2, 0.1, 0.24], 0.34);
    giantRing(21.5, 0.6, [48, 6.8, -82], [1.42, -0.06, -0.16], 0.26);
  }

  /** 橘雨養分池、被同化的舊零件與耐候菌花，集中在活動區可辨識的地面上。 */
  _groundEcology(rand, batch) {
    // 橘雨沿地表凹槽連成不規則水窪，大小、方向、邊緣都不相同。
    for (let i = 0; i < 18; i++) {
      const x = range(rand, -23, 23);
      const z = range(rand, -19, 2);
      const rx = range(rand, 0.55, 1.7);
      const rz = range(rand, 0.35, 0.92);
      const liquidMat = new THREE.MeshPhysicalMaterial({
        color: 0x8e3c16, emissive: 0x511d08, emissiveIntensity: 0.42,
        roughness: 0.10, metalness: 0.14, clearcoat: 0.95, clearcoatRoughness: 0.07,
        transparent: true, opacity: 0.78,
        envMap: this.envTexture, envMapIntensity: 0.18,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const pool = new THREE.Group();
      const lobes = 1 + Math.floor(rand() * 3);
      for (let lobe = 0; lobe < lobes; lobe++) {
        const shrink = lobe === 0 ? 1 : range(rand, 0.34, 0.62);
        const mesh = new THREE.Mesh(makeBlobGeometry(rx * shrink, rz * shrink, rand, 11 + Math.floor(rand() * 6), 0.46), liquidMat);
        mesh.position.set(lobe === 0 ? 0 : range(rand, -rx * 0.62, rx * 0.62), 0, lobe === 0 ? 0 : range(rand, -rz * 0.5, rz * 0.5));
        pool.add(mesh);
      }
      pool.rotation.x = -Math.PI / 2;
      pool.rotation.z = rand() * Math.PI;
      pool.position.set(x, 0.018 + i * 0.00015, z);
      this.group.add(pool);
      const glintMat = new THREE.MeshBasicMaterial({ color: 0xffb25c, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide });
      const glint = new THREE.Mesh(makeBlobGeometry(rx * 0.47, rz * 0.15, rand, 8, 0.36), glintMat);
      glint.rotation.x = -Math.PI / 2;
      glint.rotation.z = pool.rotation.z - 0.2;
      glint.position.set(x - rx * 0.16, 0.025 + i * 0.00015, z - rz * 0.08);
      this.group.add(glint);
    }

    // 遊戲地表參考做法：大片地被斑塊先建立連續色塊，再在斑塊內長出草簇，裸土自然留白。
    const coverTexture = makeGrassCoverTexture(7821);
    const coverMats = [0xd2d7ba, 0xbac59b, 0xe0ca98].map((color) => new THREE.MeshStandardMaterial({ map: coverTexture, color, roughness: 0.98, metalness: 0, side: THREE.DoubleSide }));
    for (let i = 0; i < 25; i++) {
      const x = range(rand, -23, 23), z = range(rand, -19, 2);
      const rx = range(rand, 1.05, 2.45), rz = range(rand, 0.65, 1.75);
      const patch = new THREE.Mesh(makeBlobGeometry(rx, rz, rand, 12 + Math.floor(rand() * 7), 0.36), coverMats[i % coverMats.length]);
      patch.rotation.x = -Math.PI / 2;
      patch.rotation.z = rand() * Math.PI;
      patch.position.set(x, 0.028 + (i % 5) * 0.0003, z);
      patch.receiveShadow = true;
      this.group.add(patch);

      // 記錄草地分佈，交給 js/grass.js 的實例化草叢模組統一生成。
      this._grassPatches.push({ x, z, rx, rz });
      if (i % 4 === 0) {
        const fx = x + range(rand, -rx * 0.55, rx * 0.55), fz = z + range(rand, -rz * 0.5, rz * 0.5), h = range(rand, 0.4, 0.72);
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.045, h * 0.62, 5), new THREE.MeshStandardMaterial({ color: 0x343d2a, roughness: 0.9 }));
        stem.position.set(fx, h * 0.31, fz);
        this.group.add(stem);
        const bloom = new THREE.Mesh(new THREE.IcosahedronGeometry(h * 0.16, 1), new THREE.MeshStandardMaterial({ color: i % 2 ? 0xc78254 : 0xb8a76a, emissive: 0x382010, emissiveIntensity: 0.15, roughness: 0.62 }));
        bloom.position.set(fx, h * 0.66, fz);
        this.group.add(bloom);
        for (let petal = 0; petal < 5; petal++) {
          const p = new THREE.Mesh(new THREE.SphereGeometry(h * 0.085, 7, 5), bloom.material);
          const a = petal * Math.PI * 2 / 5;
          p.position.set(fx + Math.cos(a) * h * 0.15, h * 0.64, fz + Math.sin(a) * h * 0.15);
          this.group.add(p);
        }
      }
    }

    // 舊電路與齒輪被橘雨沖刷後散落，仍能看見齒形和導線。
    const scrapMat = new THREE.MeshStandardMaterial({
      color: 0x596166, metalness: 0.86, roughness: 0.34,
      envMap: this.envTexture, envMapIntensity: 0.9,
    });
    for (let i = 0; i < 18; i++) {
      const x = range(rand, -20, 20), z = range(rand, -18, 1);
      const gear = new THREE.Mesh(new THREE.TorusGeometry(range(rand, 0.13, 0.28), 0.045, 5, 12), scrapMat);
      gear.position.set(x, 0.10, z);
      gear.rotation.set(Math.PI / 2 + range(rand, -0.2, 0.2), rand() * Math.PI, rand() * Math.PI);
      this.group.add(gear);
      if (i % 2 === 0) {
        const plate = new THREE.Mesh(new THREE.BoxGeometry(range(rand, 0.28, 0.75), 0.055, range(rand, 0.18, 0.48)), this.materials.rust);
        plate.position.set(x + range(rand, -0.32, 0.32), 0.055, z + range(rand, -0.3, 0.3));
        plate.rotation.y = rand() * Math.PI;
        this.group.add(plate);
      }
    }
  }

  /** 第 1 層（遠景）：兩層動畫式城市剪影平面 */
  _farSkylineLayers(rand) {
    const layers = [
      { z: -138, w: 400, h: 104, y: 38, seed: 101, far: true, opacity: 0.76 },
      { z: -94, w: 310, h: 80, y: 29, seed: 202, far: false, opacity: 0.9 },
    ];

    for (const l of layers) {
      const tex = makeSkylineLayerTexture(l.seed, { far: l.far });
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: l.opacity,
        depthWrite: false,
        fog: true,
      });
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(l.w, l.h), mat);
      plane.position.set(range(rand, -4, 4), l.y, l.z);
      plane.castShadow = false;
      plane.receiveShadow = false;
      plane.userData.keepShadow = true;
      this.group.add(plane);
    }
  }

  /** 第 2 層（中景）：斷裂高架橋、兩座冷卻塔、斜倒巨環與貨櫃 */
  _megastructures(rand, batch) {
    // 斷成兩截的高架橋：只留在畫面左側當前景框，
    // 不再讓橋面橫切整個天空（那是先前「背景很雜」的主因之一）。
    const deckY = 8.0;
    for (let seg = 0; seg < 2; seg++) {
      const len = range(rand, 24, 32);
      const x = -58 + seg * 30;
      const z = -52 - seg * 2;
      batch.push('concrete', 'box', this.materials.concrete, {
        x,
        y: deckY + range(rand, -0.5, 0.6),
        z,
        sx: len,
        sy: 0.9,
        sz: 7.5,
        rx: range(rand, -0.03, 0.03),
        ry: range(rand, -0.06, 0.06),
        rz: range(rand, -0.09, 0.09),
      });

      for (let i = 0; i < 2; i++) {
        batch.push('charred', 'box', this.materials.charred, {
          x: x + (i === 0 ? -len * 0.3 : len * 0.3),
          y: deckY / 2,
          z,
          sx: 2.4,
          sy: deckY,
          sz: 2.4,
        });
      }
    }

    // 兩座冷卻塔（保留曲面輪廓）
    for (const [cx, cz, h] of [
      [-44, -56, 24],
      [49, -62, 30],
    ]) {
      const tower = new THREE.Mesh(
        new THREE.CylinderGeometry(5.0, 8.0, h, 18, 1, true),
        this.materials.concrete
      );
      tower.position.set(cx, h / 2 - 0.8, cz);
      tower.castShadow = false;
      tower.receiveShadow = true;
      tower.userData.keepShadow = true;
      this.group.add(tower);
    }

    // 倒在半空的巨環
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(13.5, 0.76, 7, 32, Math.PI * 1.35),
      this.materials.metal
    );
    ring.position.set(-30, 5.8, -58);
    ring.rotation.set(-1.05, 0.35, -0.24);
    ring.castShadow = true;
    ring.receiveShadow = true;
    ring.userData.keepShadow = true;
    this.group.add(ring);

    // 鏽鐵貨櫃
    for (let i = 0; i < 6; i++) {
      const w = range(rand, 4.4, 10.2);
      const h = range(rand, 2.8, 4.8);
      const d = range(rand, 3.0, 6.0);
      const cx = range(rand, -50, 50);
      const cz = range(rand, -42, -56);
      const matKey = rand() > 0.55 ? 'rust' : 'metal';
      batch.push(matKey, 'box', this.materials[matKey], {
        x: cx,
        y: h / 2 - 0.2,
        z: cz,
        sx: w,
        sy: h,
        sz: d,
        ry: range(rand, -0.4, 0.4),
        rz: range(rand, -0.06, 0.06),
      });
      if (cz > -46) this._contactShade(cx, cz, w * 1.5, d * 2.0);
    }
  }

  /** 第 2 層（中景）：斷牆、傾斜柱子與彎曲型鋼 */
  _brokenWallsAndColumns(rand, batch) {
    for (let i = 0; i < 8; i++) {
      const x = range(rand, -48, 48);
      const z = range(rand, -40, -25);
      const w = range(rand, 3.6, 9.2);
      const h = range(rand, 1.8, 5.4);
      const matKey = rand() > 0.6 ? 'charred' : 'concrete';
      batch.push(matKey, 'box', this.materials[matKey], {
        x,
        y: h / 2 - 0.15,
        z,
        sx: w,
        sy: h,
        sz: range(rand, 0.45, 1.1),
        rx: range(rand, -0.08, 0.08),
        ry: range(rand, -0.9, 0.9),
        rz: range(rand, -0.16, 0.16),
      });

      // 牆頂補一小塊歪斜碎塊，讓斷面不是一條水平直線。
      if (rand() < 0.62) {
        batch.push(matKey, 'box', this.materials[matKey], {
          x: x + range(rand, -w * 0.32, w * 0.32),
          y: h + range(rand, 0.1, 0.5),
          z: z + range(rand, -0.15, 0.15),
          sx: range(rand, w * 0.22, w * 0.55),
          sy: range(rand, 0.3, 1.1),
          sz: range(rand, 0.35, 0.85),
          ry: range(rand, -0.3, 0.3),
          rz: range(rand, -0.12, 0.12),
        });
      }

      if (rand() < 0.65) {
        batch.push('concrete', 'box', this.materials.concrete, {
          x: x + range(rand, -w * 0.6, w * 0.6),
          y: range(rand, 0.12, 1.2),
          z: z + range(rand, -2.2, 2.2),
          sx: w * range(rand, 0.5, 1.0),
          sy: 0.34,
          sz: range(rand, 2.8, 6.6),
          rx: range(rand, -0.4, 0.4),
          ry: range(rand, 0, Math.PI),
          rz: range(rand, -0.25, 0.25),
        });
      }
    }

    for (let i = 0; i < 12; i++) {
      const h = range(rand, 2.6, 6.4);
      const r = range(rand, 0.36, 0.75);
      batch.push('concrete', 'cyl', this.materials.concrete, {
        x: range(rand, -40, 40),
        y: h / 2 - 0.2,
        z: range(rand, -32, -14),
        sx: r,
        sy: h,
        sz: r,
        rx: range(rand, -0.16, 0.16),
        ry: range(rand, 0, Math.PI),
        rz: range(rand, -0.34, 0.34),
      });
    }

    for (let i = 0; i < 14; i++) {
      const len = range(rand, 2.8, 7.8);
      const thick = range(rand, 0.09, 0.22);
      batch.push('metal', 'box', this.materials.metal, {
        x: range(rand, -40, 40),
        y: len * 0.32,
        z: range(rand, -36, -10),
        sx: thick,
        sy: len,
        sz: thick,
        rx: range(rand, -1.1, 1.1),
        ry: range(rand, 0, Math.PI),
        rz: range(rand, -1.0, 1.0),
      });
    }
  }

  /** 第 2 層（中景）：樓房空殼 */
  _buildingShells(rand, batch) {
    // 空殼大樓：先用四角柱撐出骨架，再一層一層補上「只有一層樓高」的牆板。
    // 牆板直接貼窗帶貼圖，窗戶比例才不會被大面積拉長成模糊色塊；
    // 隨機缺一整片牆，就變成被炸開的斷面。
    const spots = [
      [-41, -34, 12.6, 9.6, 5],
      [-24, -49, 11.6, 9.0, 6],
      [23, -53, 11.6, 9.0, 6],
      [41, -39, 13.2, 9.8, 5],
      [-56, -61, 11.6, 9.0, 4],
      [57, -65, 12.6, 9.6, 5],
    ];
    const floorH = 3.2;

    for (const [cx, cz, w, d, floors] of spots) {
      const h = floors * floorH;

      // 四角柱：樓層之間唯一連續的垂直線，讓量體有重量感。
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          batch.push('concrete', 'box', this.materials.concrete, {
            x: cx + sx * (w / 2 - 0.5),
            y: h / 2 - 0.2,
            z: cz + sz * (d / 2 - 0.5),
            sx: 0.92,
            sy: h,
            sz: 0.92,
            rz: range(rand, -0.03, 0.03),
          });
        }
      }

      for (let f = 0; f < floors; f++) {
        const y = f * floorH + floorH / 2 - 0.2;

        // 樓板：比牆面稍微凸出，形成一圈樓層線。
        batch.push('concrete', 'box', this.materials.concrete, {
          x: cx,
          y: f * floorH - 0.1,
          z: cz,
          sx: w + 0.34,
          sy: 0.32,
          sz: d + 0.34,
          ry: range(rand, -0.016, 0.016),
          rz: range(rand, -0.016, 0.016),
        });

        // 四面牆板，每一片都是「一層樓高」，可以整片消失。
        const sides = [
          { x: cx, z: cz + d / 2, along: 'x', len: w },
          { x: cx, z: cz - d / 2, along: 'x', len: w },
          { x: cx + w / 2, z: cz, along: 'z', len: d },
          { x: cx - w / 2, z: cz, along: 'z', len: d },
        ];
        for (const sd of sides) {
          if (rand() < 0.16) continue;
          const seg = rand() < 0.55 ? 1 : range(rand, 0.42, 0.9);
          const off = (rand() - 0.5) * (1 - seg) * sd.len * 0.8;
          batch.push('facade', 'box', this.materials.facade, {
            x: sd.x + (sd.along === 'x' ? off : 0),
            z: sd.z + (sd.along === 'z' ? off : 0),
            y,
            sx: sd.along === 'x' ? sd.len * seg : 0.46,
            sy: floorH - 0.2,
            sz: sd.along === 'x' ? 0.46 : sd.len * seg,
            ry: range(rand, -0.01, 0.01),
          });
        }
      }

      // 屋頂女兒牆斷片：把平屋頂打斷，輪廓比較像廢墟。
      for (let k = 0; k < 4; k++) {
        const alongX = k % 2 === 0;
        batch.push('concrete', 'box', this.materials.concrete, {
          x: cx + (alongX ? range(rand, -w * 0.4, w * 0.4) : (rand() > 0.5 ? 1 : -1) * (w / 2 - 0.28)),
          z: cz + (alongX ? (rand() > 0.5 ? 1 : -1) * (d / 2 - 0.28) : range(rand, -d * 0.4, d * 0.4)),
          y: h + range(rand, 0.2, 0.65),
          sx: alongX ? range(rand, 1.8, 4.8) : 0.46,
          sy: range(rand, 0.45, 1.25),
          sz: alongX ? 0.46 : range(rand, 1.8, 4.8),
          rz: range(rand, -0.05, 0.05),
        });
      }

      const shade = new THREE.Mesh(this._groundShade.geo, this._groundShade.mat);
      shade.rotation.x = -Math.PI / 2;
      shade.position.set(cx, 0.021, cz);
      shade.scale.set(w * 1.7, d * 1.7, 1);
      shade.renderOrder = 1;
      this.group.add(shade);

      // 外牆管線與空調箱：小尺度細節，遠看是線，近看有東西。
      for (let k = 0; k < 2; k++) {
        batch.push('rust', 'cyl', this.materials.rust, {
          x: cx + (k ? 1 : -1) * (w / 2 + 0.18),
          y: h * 0.42,
          z: cz + range(rand, -d * 0.32, d * 0.32),
          sx: 0.09,
          sy: h * range(rand, 0.5, 0.85),
          sz: 0.09,
        });
        batch.push('metal', 'box', this.materials.metal, {
          x: cx + range(rand, -w * 0.3, w * 0.3),
          y: range(rand, floorH * 0.9, Math.max(floorH * 1.2, h - 2.2)),
          z: cz + d / 2 + 0.42,
          sx: range(rand, 1.0, 2.1),
          sy: range(rand, 0.7, 1.4),
          sz: 0.56,
          rz: range(rand, -0.04, 0.04),
        });
      }
    }
  }

  /** 第 2 層（中景）：報廢車輛剪影 */
  _vehicles(rand, batch) {
    for (let i = 0; i < 6; i++) {
      const truck = i === 2 || i === 5;
      const x = (i % 2 === 0 ? -1 : 1) * range(rand, 6.2, 16.5);
      const z = range(rand, -17.5, -7.8);
      const len = truck ? range(rand, 5.2, 6.6) : range(rand, 2.6, 3.6);
      const wid = truck ? 2.1 : 1.6;
      const bodyH = truck ? 1.8 : 0.88;
      const ry = range(rand, 0, Math.PI);

      batch.push('rust', 'box', this.materials.rust, {
        x,
        y: bodyH / 2 + 0.22,
        z,
        sx: len,
        sy: bodyH,
        sz: wid,
        ry,
        rz: range(rand, -0.05, 0.05),
      });

      const topMat = truck ? 'charred' : 'metal';
      batch.push(topMat, 'box', this.materials[topMat], {
        x: x + Math.cos(ry) * (truck ? len * 0.16 : -len * 0.05),
        y: bodyH + 0.30,
        z: z - Math.sin(ry) * (truck ? len * 0.16 : -len * 0.05),
        sx: truck ? len * 0.62 : len * 0.44,
        sy: 0.72,
        sz: truck ? wid * 1.02 : wid * 0.92,
        ry,
      });
      this._contactShade(x, z, len * 1.65, wid * 2.7);
    }
  }

  /** 第 2 層（中景）：塔式吊車 */
  _crane(rand, batch) {
    const x = -42;
    const z = -52;
    const mastH = 27;

    for (const sx of [-1.0, 1.0]) {
      for (const sz of [-1.0, 1.0]) {
        batch.push('rust', 'box', this.materials.rust, {
          x: x + sx,
          y: mastH / 2,
          z: z + sz,
          sx: 0.3,
          sy: mastH,
          sz: 0.3,
        });
      }
    }

    for (let y = 2.5; y < mastH; y += 3.4) {
      batch.push('rust', 'box', this.materials.rust, { x, y, z: z + 1.0, sx: 2.3, sy: 0.16, sz: 0.16 });
      batch.push('rust', 'box', this.materials.rust, { x, y, z: z - 1.0, sx: 2.3, sy: 0.16, sz: 0.16 });
    }

    const jibLen = 29;
    batch.push('metal', 'box', this.materials.metal, {
      x: x + jibLen * 0.34,
      y: mastH,
      z,
      sx: jibLen,
      sy: 0.68,
      sz: 0.9,
      rz: -0.04,
    });
    batch.push('concrete', 'box', this.materials.concrete, {
      x: x - 6.8,
      y: mastH - 1.3,
      z,
      sx: 3.4,
      sy: 2.1,
      sz: 2.2,
    });

    const dropLen = range(rand, 10, 15);
    batch.push('metal', 'cyl', this.materials.metal, {
      x: x + jibLen * 0.72,
      y: mastH - dropLen / 2,
      z,
      sx: 0.07,
      sy: dropLen,
      sz: 0.07,
    });
    batch.push('rust', 'box', this.materials.rust, {
      x: x + jibLen * 0.72,
      y: mastH - dropLen,
      z,
      sx: 0.8,
      sy: 0.8,
      sz: 0.5,
    });
  }

  /** 第 2 層（中景）：少數高空垂掛電纜與彩色破布條 */
  _cablesAndBanners(rand) {
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x2a2a28 });
    // 垂落的電纜只留兩條、集中在左側取景框，不再橫切中央的建築群
    for (let i = 0; i < 2; i++) {
      const x1 = range(rand, -46, -28);
      const x2 = x1 + range(rand, 18, 34);
      const z = range(rand, -32, -12);
      const y = range(rand, 6.5, 11.5);
      const sag = range(rand, 1.2, 3.6);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x1, y, z),
        new THREE.Vector3((x1 + x2) / 2, y - sag, z + range(rand, -1.2, 1.2)),
        new THREE.Vector3(x2, y + range(rand, -0.6, 0.8), z + range(rand, -2, 2)),
      ]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.065, 4, false), cableMat);
      tube.castShadow = false;
      tube.receiveShadow = false;
      tube.userData.keepShadow = true;
      this.group.add(tube);
    }

    // 破布條：用 Canvas 畫出直向摺痕的明暗，讓它們像布而不是彩色紙片。
    const foldCanvas = document.createElement('canvas');
    foldCanvas.width = 64;
    foldCanvas.height = 128;
    const fctx = foldCanvas.getContext('2d');
    fctx.fillStyle = '#ffffff';
    fctx.fillRect(0, 0, 64, 128);
    for (let x = 0; x < 64; x++) {
      const fold = Math.sin(x * 0.42) * 0.5 + Math.sin(x * 0.19 + 1.3) * 0.5;
      const shade = 0.68 + fold * 0.28;
      fctx.fillStyle = `rgba(24,20,16,${(1 - shade) * 0.9})`;
      fctx.fillRect(x, 0, 1, 128);
    }
    // 下襬破掉的不規則缺口
    fctx.globalCompositeOperation = 'destination-out';
    for (let x = 0; x < 64; x += 4) {
      const notch = 4 + Math.abs(Math.sin(x * 0.7)) * 18;
      fctx.fillRect(x, 128 - notch, 5, notch);
    }
    const foldTex = new THREE.CanvasTexture(foldCanvas);
    foldTex.colorSpace = THREE.SRGBColorSpace;

    const colors = [0xcdbb94, 0xd9aa5e, 0x9fbfd0, 0xc4a98a];
    for (let i = 0; i < 4; i++) {
      const banner = new THREE.Mesh(
        new THREE.PlaneGeometry(range(rand, 1.0, 1.8), range(rand, 1.8, 3.6), 1, 2),
        new THREE.MeshStandardMaterial({
          color: colors[i % colors.length],
          map: foldTex,
          roughness: 0.95,
          metalness: 0.0,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.68,
          alphaTest: 0.02,
        })
      );
      banner.position.set(range(rand, -28, 28), range(rand, 4.2, 8.2), range(rand, -28, -14));
      banner.rotation.y = range(rand, -0.6, 0.6);
      banner.rotation.z = range(rand, -0.08, 0.08);
      banner.castShadow = false;
      banner.receiveShadow = false;
      banner.userData.keepShadow = true;
      this.group.add(banner);
    }
  }

  /** 第 3 層（近景）：邊緣掩體、活動區低矮殘骸與合批碎石 */
  _nearDebrisAndRubble(rand, batch) {
    // 畫面左右構圖框邊的矮塊
    for (let i = 0; i < 10; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const h = range(rand, 1.2, 4.0);
      const bx = side * range(rand, 14.0, 28.0);
      const bz = range(rand, -21, -6);
      const bsx = range(rand, 1.5, 3.8);
      const bsz = range(rand, 1.5, 3.6);
      batch.push('charred', 'box', this.materials.charred, {
        x: bx,
        y: h / 2 - 0.2,
        z: bz,
        sx: bsx,
        sy: h,
        sz: bsz,
        rx: range(rand, -0.22, 0.22),
        ry: range(rand, 0, Math.PI),
        rz: range(rand, -0.4, 0.4),
      });
      if (bz > -16) this._contactShade(bx, bz, bsx * 2.4, bsz * 2.4);
    }

    // 深處場地裡可被黏液直接滑過的低矮斷牆基座與鏽鋼樑
    for (let i = 0; i < 5; i++) {
      const h = range(rand, 0.35, 0.95);
      batch.push('concrete', 'box', this.materials.concrete, {
        x: range(rand, -11, 11),
        y: h * 0.5,
        z: range(rand, -10.5, -6.0),
        sx: range(rand, 2.6, 5.8),
        sy: h,
        sz: range(rand, 0.5, 1.1),
        ry: range(rand, -0.55, 0.55),
        rz: range(rand, -0.03, 0.03),
      });
    }
    for (let i = 0; i < 4; i++) {
      batch.push('rust', 'box', this.materials.rust, {
        x: range(rand, -12, 12),
        y: 0.11,
        z: range(rand, -10.5, -5.5),
        sx: range(rand, 3.0, 6.8),
        sy: 0.22,
        sz: 0.34,
        ry: range(rand, 0, Math.PI),
        rz: range(rand, -0.05, 0.05),
      });
    }

    // 140 顆碎石全部合批成 1~2 次 Draw Call
    for (let i = 0; i < 140; i++) {
      const a = rand() * Math.PI * 2;
      const dist = range(rand, 8, 46);
      const s = range(rand, 0.20, 1.25);
      const matKey = rand() > 0.84 ? 'rust' : 'concrete';
      batch.push(matKey, 'rock', this.materials[matKey], {
        x: Math.cos(a) * dist,
        y: s * 0.22,
        z: -4 - Math.abs(Math.sin(a)) * dist,
        sx: s,
        sy: s * range(rand, 0.3, 0.62),
        sz: s * range(rand, 0.7, 1.1),
        rx: rand() * Math.PI,
        ry: rand() * Math.PI,
        rz: rand() * Math.PI,
      });
    }
  }

  /** 第 3 層（近景）：合批雜草叢 */
  _weeds(rand, batch) {
    for (let i = 0; i < 44; i++) {
      this._weedSpots.push({
        x: range(rand, -26, 26),
        z: range(rand, -20, 1.5),
      });
    }
  }
}
