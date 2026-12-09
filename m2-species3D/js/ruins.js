import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';
import {
  makeConcreteTexture,
  makeFacadeTexture,
  makeRustTexture,
  makeSoilTexture,
  makeGrassTexture,
} from './textures.js';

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

  const baseColor = far ? 'rgba(134, 146, 154, 0.72)' : 'rgba(92, 102, 110, 0.90)';
  const rimColor = far ? 'rgba(235, 224, 198, 0.35)' : 'rgba(238, 220, 184, 0.45)';
  const darkColor = far ? 'rgba(108, 120, 128, 0.65)' : 'rgba(64, 72, 78, 0.92)';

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

  // 底部柔化進地平線霧氣
  const fadeGrad = ctx.createLinearGradient(0, height * 0.65, 0, height);
  fadeGrad.addColorStop(0, 'rgba(220, 230, 232, 0)');
  fadeGrad.addColorStop(1, far ? 'rgba(220, 230, 232, 0.78)' : 'rgba(220, 230, 232, 0.45)');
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
      box: new THREE.BoxGeometry(1, 1, 1),
      cyl: new THREE.CylinderGeometry(1, 1, 1, 8),
      rock: new THREE.DodecahedronGeometry(1, 0),
      plane: new THREE.PlaneGeometry(1, 1.4),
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

/**
 * 動畫三層廢墟場景（混合式：遠景視差剪影 ＋ 中景精簡 3D ＋ 近景合批碎石草叢）。
 *
 * 將原本四五百個獨立 Mesh 濃縮為不到 30 個 Draw Call：
 *   1. 遠景層（Far）：2 張帶透明通道的霧化城市剪影平面，左右移動時有動畫視差。
 *   2. 中景層（Mid）：斷橋、冷卻塔、塔式吊車與樓房空殼，保留真實 3D 光影與體積感。
 *   3. 近景層（Near）：場地邊緣碎石與雜草用 InstancedMesh 合批，單次繪製完成。
 */
export class Ruins {
  constructor({ seed = 20261112 } = {}) {
    this.group = new THREE.Group();
    const rand = makeRandom(seed);

    const concreteMap = makeConcreteTexture(11);
    concreteMap.repeat.set(2, 2);
    const facadeMap = makeFacadeTexture(23);
    const rustMap = makeRustTexture(37);
    rustMap.repeat.set(2, 2);
    const soilMap = makeSoilTexture(53);
    soilMap.repeat.set(2, 2);
    const grassTexture = makeGrassTexture(71);

    // 保留 materials 供 FloatingDebris 共用
    this.materials = {
      concrete: new THREE.MeshStandardMaterial({
        color: 0x9aa0a6,
        map: concreteMap,
        roughness: 0.95,
        metalness: 0.05,
        flatShading: true,
      }),
      facade: new THREE.MeshStandardMaterial({
        color: 0x9aa0a6,
        map: facadeMap,
        roughness: 0.92,
        metalness: 0.05,
        flatShading: true,
      }),
      charred: new THREE.MeshStandardMaterial({
        color: 0x545b62,
        roughness: 0.98,
        metalness: 0.03,
        flatShading: true,
      }),
      metal: new THREE.MeshStandardMaterial({
        color: 0x7c858d,
        roughness: 0.48,
        metalness: 0.82,
        flatShading: true,
      }),
      rust: new THREE.MeshStandardMaterial({
        color: 0xa06a46,
        map: rustMap,
        roughness: 0.86,
        metalness: 0.35,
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

    this.grassTexture = grassTexture;

    // 分成「會投影的中景 3D 結構」與「不投影的近景碎石草叢」兩個合批器
    const midBatch = new BatchBuilder();
    const nearBatch = new BatchBuilder();

    // 1. 遠景層：動畫剪影圖層（2 個平面）
    this._farSkylineLayers(rand);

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
  }

  /** 第 1 層（遠景）：兩層動畫式城市剪影平面 */
  _farSkylineLayers(rand) {
    const layers = [
      { z: -116, w: 310, h: 66, y: 26, seed: 101, far: true, opacity: 0.88 },
      { z: -76, w: 230, h: 50, y: 20, seed: 202, far: false, opacity: 0.96 },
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
    // 斷成三截的高架橋
    const deckY = 7.4;
    for (let seg = 0; seg < 3; seg++) {
      const len = range(rand, 26, 38);
      const x = -56 + seg * 40;
      const z = -40 - seg * 2;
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
      [-44, -56, 18],
      [49, -62, 22],
    ]) {
      const tower = new THREE.Mesh(
        new THREE.CylinderGeometry(4.6, 7.4, h, 18, 1, true),
        this.materials.concrete
      );
      tower.position.set(cx, h / 2 - 1, cz);
      tower.castShadow = false;
      tower.receiveShadow = true;
      tower.userData.keepShadow = true;
      this.group.add(tower);
    }

    // 倒在半空的巨環
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(10.5, 0.62, 7, 32, Math.PI * 1.35),
      this.materials.metal
    );
    ring.position.set(-30, 4.5, -50);
    ring.rotation.set(-1.05, 0.35, -0.24);
    ring.castShadow = true;
    ring.receiveShadow = true;
    ring.userData.keepShadow = true;
    this.group.add(ring);

    // 鏽鐵貨櫃
    for (let i = 0; i < 9; i++) {
      const w = range(rand, 4, 10);
      const h = range(rand, 2.4, 4.0);
      const d = range(rand, 2.6, 5.0);
      const matKey = rand() > 0.55 ? 'rust' : 'metal';
      batch.push(matKey, 'box', this.materials[matKey], {
        x: range(rand, -48, 48),
        y: h / 2 - 0.2,
        z: range(rand, -36, -50),
        sx: w,
        sy: h,
        sz: d,
        ry: range(rand, -0.4, 0.4),
        rz: range(rand, -0.06, 0.06),
      });
    }
  }

  /** 第 2 層（中景）：斷牆、傾斜柱子與彎曲型鋼 */
  _brokenWallsAndColumns(rand, batch) {
    for (let i = 0; i < 14; i++) {
      const x = range(rand, -44, 44);
      const z = range(rand, -34, -17);
      const w = range(rand, 3.5, 11);
      const h = range(rand, 1.8, 7.2);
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

      if (rand() < 0.65) {
        batch.push('concrete', 'box', this.materials.concrete, {
          x: x + range(rand, -w * 0.6, w * 0.6),
          y: range(rand, 0.12, 1.2),
          z: z + range(rand, -2.2, 2.2),
          sx: w * range(rand, 0.5, 1.0),
          sy: 0.26,
          sz: range(rand, 2.0, 5.0),
          rx: range(rand, -0.4, 0.4),
          ry: range(rand, 0, Math.PI),
          rz: range(rand, -0.25, 0.25),
        });
      }
    }

    for (let i = 0; i < 12; i++) {
      const h = range(rand, 2.8, 8.8);
      const r = range(rand, 0.32, 0.72);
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
      const len = range(rand, 2.5, 7.5);
      const thick = range(rand, 0.08, 0.18);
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
    const spots = [
      [-31, -25, 10, 7, 5],
      [-15, -33, 8, 6, 4],
      [17, -28, 9, 7, 5],
      [31, -35, 11, 8, 6],
    ];

    for (const [cx, cz, w, d, floors] of spots) {
      const h = floors * 3.0;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          batch.push('concrete', 'box', this.materials.concrete, {
            x: cx + sx * (w / 2 - 0.45),
            y: h / 2 - 0.2,
            z: cz + sz * (d / 2 - 0.45),
            sx: 0.9,
            sy: h,
            sz: 0.9,
            rz: range(rand, -0.045, 0.045),
          });
        }
      }

      for (let f = 1; f <= floors; f++) {
        if (rand() > 0.85) continue;
        const sw = w * range(rand, 0.35, 0.9);
        const sd = d * range(rand, 0.35, 0.9);
        const sx = cx + range(rand, -w * 0.28, w * 0.28);
        const sy = f * 3.0 - 0.2;
        const sz = cz + range(rand, -d * 0.28, d * 0.28);
        batch.push('concrete', 'box', this.materials.concrete, {
          x: sx,
          y: sy,
          z: sz,
          sx: sw,
          sy: 0.28,
          sz: sd,
          rx: range(rand, -0.025, 0.025),
          ry: range(rand, -0.3, 0.3),
          rz: range(rand, -0.035, 0.035),
        });

        if (rand() < 0.65) {
          batch.push('facade', 'box', this.materials.facade, {
            x: sx + range(rand, -sw * 0.25, sw * 0.25),
            y: sy + range(rand, 0.45, 1.0),
            z: sz + sd * 0.5,
            sx: sw * range(rand, 0.45, 0.95),
            sy: range(rand, 0.8, 1.9),
            sz: 0.22,
            ry: range(rand, -0.2, 0.2),
          });
        }
      }
    }
  }

  /** 第 2 層（中景）：報廢車輛剪影 */
  _vehicles(rand, batch) {
    for (let i = 0; i < 6; i++) {
      const truck = i === 2 || i === 5;
      const x = (i % 2 === 0 ? -1 : 1) * range(rand, 6.2, 16.5);
      const z = range(rand, -17.5, -7.8);
      const len = truck ? range(rand, 4.5, 5.8) : range(rand, 2.2, 3.2);
      const wid = truck ? 1.95 : 1.5;
      const bodyH = truck ? 1.65 : 0.75;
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
        sy: 0.55,
        sz: truck ? wid * 1.02 : wid * 0.92,
        ry,
      });
    }
  }

  /** 第 2 層（中景）：塔式吊車 */
  _crane(rand, batch) {
    const x = -38;
    const z = -44;
    const mastH = 26;

    for (const sx of [-0.7, 0.7]) {
      for (const sz of [-0.7, 0.7]) {
        batch.push('rust', 'box', this.materials.rust, {
          x: x + sx,
          y: mastH / 2,
          z: z + sz,
          sx: 0.22,
          sy: mastH,
          sz: 0.22,
        });
      }
    }

    for (let y = 2; y < mastH; y += 2.6) {
      batch.push('rust', 'box', this.materials.rust, { x, y, z: z + 0.7, sx: 1.6, sy: 0.12, sz: 0.12 });
      batch.push('rust', 'box', this.materials.rust, { x, y, z: z - 0.7, sx: 1.6, sy: 0.12, sz: 0.12 });
    }

    const jibLen = 27;
    batch.push('metal', 'box', this.materials.metal, {
      x: x + jibLen * 0.34,
      y: mastH,
      z,
      sx: jibLen,
      sy: 0.45,
      sz: 0.6,
      rz: -0.045,
    });
    batch.push('concrete', 'box', this.materials.concrete, {
      x: x - 4.6,
      y: mastH - 0.9,
      z,
      sx: 2.4,
      sy: 1.5,
      sz: 1.6,
    });

    const dropLen = range(rand, 9, 14);
    batch.push('metal', 'cyl', this.materials.metal, {
      x: x + jibLen * 0.72,
      y: mastH - dropLen / 2,
      z,
      sx: 0.04,
      sy: dropLen,
      sz: 0.04,
    });
    batch.push('rust', 'box', this.materials.rust, {
      x: x + jibLen * 0.72,
      y: mastH - dropLen,
      z,
      sx: 0.5,
      sy: 0.5,
      sz: 0.3,
    });
  }

  /** 第 2 層（中景）：少數高空垂掛電纜與彩色破布條 */
  _cablesAndBanners(rand) {
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x2a2a28 });
    for (let i = 0; i < 6; i++) {
      const x1 = range(rand, -38, -4);
      const x2 = x1 + range(rand, 18, 44);
      const z = range(rand, -32, -12);
      const y = range(rand, 5.2, 10.5);
      const sag = range(rand, 0.8, 2.5);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x1, y, z),
        new THREE.Vector3((x1 + x2) / 2, y - sag, z + range(rand, -1.2, 1.2)),
        new THREE.Vector3(x2, y + range(rand, -0.6, 0.8), z + range(rand, -2, 2)),
      ]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.04, 4, false), cableMat);
      tube.castShadow = false;
      tube.receiveShadow = false;
      tube.userData.keepShadow = true;
      this.group.add(tube);
    }

    const colors = [0xe8d7a8, 0xffd36b, 0xcfefff, 0xf2b4a8];
    for (let i = 0; i < 4; i++) {
      const banner = new THREE.Mesh(
        new THREE.PlaneGeometry(range(rand, 0.8, 1.6), range(rand, 1.4, 3.0), 1, 2),
        new THREE.MeshStandardMaterial({
          color: colors[i % colors.length],
          roughness: 0.95,
          metalness: 0.0,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.82,
        })
      );
      banner.position.set(range(rand, -28, 28), range(rand, 3.2, 7.2), range(rand, -28, -14));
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
      const h = range(rand, 1.0, 4.2);
      batch.push('charred', 'box', this.materials.charred, {
        x: side * range(rand, 13.0, 26.0),
        y: h / 2 - 0.2,
        z: range(rand, -20, -6),
        sx: range(rand, 1.2, 3.8),
        sy: h,
        sz: range(rand, 1.2, 3.5),
        rx: range(rand, -0.22, 0.22),
        ry: range(rand, 0, Math.PI),
        rz: range(rand, -0.4, 0.4),
      });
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
      const s = range(rand, 0.16, 0.95);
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
    const grassMat = new THREE.MeshBasicMaterial({
      map: this.grassTexture,
      transparent: true,
      alphaTest: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    for (let i = 0; i < 24; i++) {
      const x = range(rand, -26, 26);
      const z = range(rand, -20, 1.5);
      const s = range(rand, 0.38, 1.12);
      for (let k = 0; k < 2; k++) {
        batch.push('grass', 'plane', grassMat, {
          x,
          y: s * 0.62,
          z,
          sx: s,
          sy: s * range(rand, 0.8, 1.25),
          sz: 1,
          ry: (k * Math.PI) / 2 + range(rand, -0.25, 0.25),
        });
      }
    }
  }
}
