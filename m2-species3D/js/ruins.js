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
 * 廢墟遠景。
 *
 * 場景設定在一個被電磁風暴掃過的舊觀測場：視線遠方是一整排崩塌的塔樓、
 * 折斷的柱子、倒塌的高架橋、廢棄的冷卻塔、懸在半空的金屬骨架，
 * 地上散落鋼筋、碎石與垂落的電纜。
 *
 * 所有東西都用固定種子擺放，所以每次重新整理都是同一個廢墟。
 * 配色刻意偏冷（灰藍水泥、鏽鐵），靠左後方的暖色太陽打出逆光輪廓，
 * 再讓 fog 把遠景刷成一片灰塵色，做出冷硬結構 vs 暖光的強對比。
 */
export class Ruins {
  constructor({ seed = 20261112 } = {}) {
    this.group = new THREE.Group();
    const rand = makeRandom(seed);

    // 用 Canvas 現畫的貼圖：讓遠景的水泥、窗戶與鏽鐵有真正的污漬與細節，
    // 而不是一大塊一大塊的素面色塊
    const concreteMap = makeConcreteTexture(11);
    concreteMap.repeat.set(2, 2);
    const facadeMap = makeFacadeTexture(23);
    const rustMap = makeRustTexture(37);
    rustMap.repeat.set(2, 2);
    const soilMap = makeSoilTexture(53);
    soilMap.repeat.set(2, 2);
    const grassTexture = makeGrassTexture(71);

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

    // 草的貼圖比較特別：它要保留透明背景，所以不經過 repeat 處理
    this.grassTexture = grassTexture;

    this._skyline(rand);
    this._megastructures(rand);
    this._brokenWalls(rand);
    this._columns(rand);
    this._flankDebris(rand);
    this._rubble(rand);
    this._girders(rand);
    this._cables(rand);
    this._fineDetails(rand);
    this._midground(rand);
    this._buildingShells(rand);
    this._vehicles(rand);
    this._crane(rand);
    this._streetFurniture(rand);
    this._slabsAndRebar(rand);
    this._rubbleClusters(rand);
    this._powerLines(rand);
    this._weeds(rand);
    this._banners(rand);
  }

  /** 最遠處的天際線：一大排高矮不一、頂端崩掉的塔樓 */
  _skyline(rand) {
    const count = 34;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const x = -100 + t * 200 + range(rand, -8, 8);
      const z = range(rand, -66, -102);
      const w = range(rand, 5, 16);
      const d = range(rand, 5, 13);
      // 用 pow 讓大部分是矮樓、少數是特別高的塔
      const h = 6 + Math.pow(rand(), 1.7) * 34;

      const tower = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        rand() > 0.72 ? this.materials.concrete : this.materials.facade
      );
      tower.position.set(x, h / 2 - 1.6, z);
      tower.rotation.y = range(rand, -0.5, 0.5);
      this.group.add(tower);

      // 崩掉的上半段：一小塊歪斜的殘骸卡在樓頂
      if (rand() < 0.6) {
        const sh = range(rand, 1.0, 6.0);
        const sw = w * range(rand, 0.35, 0.7);
        const chunk = new THREE.Mesh(
          new THREE.BoxGeometry(sw, sh, d * range(rand, 0.4, 0.8)),
          this.materials.charred
        );
        chunk.position.set(
          x + range(rand, -w * 0.6, w * 0.6),
          h - 1.6 + range(rand, -1.0, 3.0),
          z + range(rand, -d * 0.4, d * 0.4)
        );
        chunk.rotation.set(range(rand, -0.4, 0.4), range(rand, 0, Math.PI), range(rand, -0.5, 0.5));
        this.group.add(chunk);
      }

      // 有些塔樓還留著退縮的頂層與天線，天際線才不會是一片平掉的方塊
      if (rand() < 0.58) {
        const topW = w * range(rand, 0.42, 0.7);
        const topH = range(rand, 2.0, 8.5);
        const top = new THREE.Mesh(
          new THREE.BoxGeometry(topW, topH, d * range(rand, 0.5, 0.8)),
          this.materials.concrete
        );
        top.position.set(x, h - 1.6 + topH / 2, z);
        top.rotation.y = tower.rotation.y;
        this.group.add(top);

        if (rand() < 0.55) {
          const mastH = range(rand, 4.0, 11.0);
          const mast = new THREE.Mesh(
            new THREE.CylinderGeometry(0.12, 0.22, mastH, 5),
            this.materials.metal
          );
          mast.position.set(x, h - 1.6 + topH + mastH / 2, z);
          this.group.add(mast);

          const crossbar = new THREE.Mesh(
            new THREE.BoxGeometry(range(rand, 1.6, 3.4), 0.1, 0.1),
            this.materials.metal
          );
          crossbar.position.set(x, h - 1.6 + topH + mastH * 0.68, z);
          this.group.add(crossbar);
        }
      }
    }

    // 更遠的一層剪影：只有模糊的形狀，靠霧把天際線往後推
    for (let i = 0; i < 18; i++) {
      const x = range(rand, -130, 130);
      const z = range(rand, -112, -142);
      const w = range(rand, 8, 22);
      const h = range(rand, 12, 44);
      const far = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, w * 0.8),
        this.materials.charred
      );
      far.position.set(x, h / 2 - 2, z);
      far.rotation.y = range(rand, -0.6, 0.6);
      this.group.add(far);
    }
  }

  /** 巨大的工業殘骸：斷掉的高架橋、冷卻塔、懸空的金屬骨架、倒在半空的巨環 */
  _megastructures(rand) {
    // ── 斷成三截的高架橋，橫跨整個遠景 ─────────────────────────────
    const deckY = 7.4;
    for (let seg = 0; seg < 3; seg++) {
      const len = range(rand, 26, 38);
      const x = -56 + seg * 40;
      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.9, 7.5),
        this.materials.concrete
      );
      deck.position.set(x, deckY + range(rand, -0.5, 0.6), -40 - seg * 2);
      deck.rotation.set(range(rand, -0.03, 0.03), range(rand, -0.06, 0.06), range(rand, -0.09, 0.09));
      this.group.add(deck);

      // 橋墩
      for (let i = 0; i < 2; i++) {
        const pier = new THREE.Mesh(
          new THREE.BoxGeometry(2.4, deckY, 2.4),
          this.materials.charred
        );
        pier.position.set(x + (i === 0 ? -len * 0.3 : len * 0.3), deckY / 2, -40 - seg * 2);
        this.group.add(pier);
      }

      // 橋面兩側的護欄：一排細柱 + 一條橫桿
      for (const side of [-1, 1]) {
        const railZ = -40 - seg * 2 + side * 3.65;
        for (let p = 0; p < 9; p++) {
          const post = new THREE.Mesh(
            new THREE.BoxGeometry(0.09, 1.0, 0.09),
            this.materials.metal
          );
          post.position.set(x - len / 2 + (p + 0.5) * (len / 9), deckY + 0.45, railZ);
          post.rotation.z = range(rand, -0.06, 0.06);
          this.group.add(post);
        }
        const rail = new THREE.Mesh(
          new THREE.BoxGeometry(len * 0.98, 0.09, 0.09),
          this.materials.metal
        );
        rail.position.set(x, deckY + 0.92, railZ);
        this.group.add(rail);
      }

      // 斷橋兩端垂掛下來的鋼筋
      for (let i = 0; i < 4; i++) {
        const barLen = range(rand, 0.8, 2.6);
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.03, 0.03, barLen, 4),
          this.materials.metal
        );
        bar.position.set(
          x + (i < 2 ? -len / 2 : len / 2),
          deckY - 0.2,
          -40 - seg * 2 + range(rand, -2, 2)
        );
        bar.rotation.set(range(rand, -0.5, 0.5), 0, range(rand, -0.6, 0.6));
        this.group.add(bar);
      }
    }

    // ── 兩座冷卻塔（上緣崩掉） ─────────────────────────────────────
    for (const [cx, cz, h] of [
      [-44, -58, 18],
      [49, -66, 22],
    ]) {
      const tower = new THREE.Mesh(
        new THREE.CylinderGeometry(4.6, 7.4, h, 22, 1, true),
        this.materials.concrete
      );
      tower.position.set(cx, h / 2 - 1, cz);
      this.group.add(tower);

      // 塔身的水平箍帶：讓巨大的曲面有尺度與層次
      for (let b = 1; b <= 3; b++) {
        const t = b / 4;
        const radius = 7.4 + (4.6 - 7.4) * t;
        const band = new THREE.Mesh(
          new THREE.TorusGeometry(radius, 0.16, 4, 30),
          this.materials.concrete
        );
        band.rotation.x = Math.PI / 2;
        band.position.set(cx, h * t - 1, cz);
        this.group.add(band);
      }
    }

    // ── 懸在半空的巨大金屬骨架（像沒蓋完的廠房） ───────────────────
    this._frame(-26, -48, 14, 15, 10, rand);
    this._frame(18, -55, 12, 12, 9, rand);
    this._frame(42, -44, 8, 9, 7, rand);

    // ── 倒在半空的巨環：半埋在土裡、歪斜地伸向天空 ─────────────────
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(10.5, 0.62, 8, 44, Math.PI * 1.35),
      this.materials.metal
    );
    ring.position.set(-30, 4.5, -52);
    ring.rotation.set(-1.05, 0.35, -0.24);
    this.group.add(ring);

    // ── 倉庫 / 貨櫃：中景一長排低矮的鏽鐵盒 ─────────────────────────
    for (let i = 0; i < 12; i++) {
      const x = range(rand, -52, 52);
      const z = range(rand, -36, -52);
      const w = range(rand, 4, 11);
      const h = range(rand, 2.4, 4.2);
      const d = range(rand, 2.6, 5.5);
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        rand() > 0.55 ? this.materials.rust : this.materials.metal
      );
      box.position.set(x, h / 2 - 0.2, z);
      box.rotation.set(0, range(rand, -0.4, 0.4), range(rand, -0.06, 0.06));
      this.group.add(box);
    }
  }

  /** 用細樑組成的鏤空鋼架（有柱、有橫樑、有斜撐） */
  _frame(x, z, w, h, d, rand) {
    const add = (sx, sy, sz, px, py, pz, rz = 0) => {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), this.materials.metal);
      beam.position.set(px, py, pz);
      beam.rotation.z = rz;
      this.group.add(beam);
    };

    const t = 0.26;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        add(t, h, t, x + sx * w * 0.5, h * 0.5, z + sz * d * 0.5);
      }
    }

    for (const y of [h * 0.36, h * 0.7, h]) {
      add(w, t, t, x, y, z - d * 0.5);
      add(w, t, t, x, y, z + d * 0.5);
      add(t, t, d, x - w * 0.5, y, z);
      add(t, t, d, x + w * 0.5, y, z);
    }

    // 幾根歪掉的斜撐
    for (let i = 0; i < 3; i++) {
      const len = Math.hypot(w, h * range(rand, 0.3, 0.7));
      add(0.18, len, 0.18, x + range(rand, -w * 0.35, w * 0.35), h * 0.5, z - d * 0.5, range(rand, -0.9, 0.9));
    }
  }

  /** 中景的斷牆：倒塌的樓板、剩下半截的牆面 */
  _brokenWalls(rand) {
    for (let i = 0; i < 18; i++) {
      const x = range(rand, -48, 48);
      const z = range(rand, -34, -17);
      const w = range(rand, 3.5, 12);
      const h = range(rand, 1.8, 7.5);
      const d = range(rand, 0.4, 1.2);

      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        rand() > 0.6 ? this.materials.charred : this.materials.concrete
      );
      wall.position.set(x, h / 2 - 0.15, z);
      wall.rotation.set(range(rand, -0.08, 0.08), range(rand, -0.9, 0.9), range(rand, -0.18, 0.18));
      this.group.add(wall);

      // 倒在牆邊的樓板
      if (rand() < 0.7) {
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(w * range(rand, 0.5, 1.1), 0.26, range(rand, 2.0, 5.5)),
          this.materials.concrete
        );
        slab.position.set(
          x + range(rand, -w * 0.7, w * 0.7),
          range(rand, 0.1, 1.4),
          z + range(rand, -2.5, 2.5)
        );
        slab.rotation.set(range(rand, -0.5, 0.5), range(rand, 0, Math.PI), range(rand, -0.3, 0.3));
        this.group.add(slab);
      }
    }
  }

  /** 折斷的柱子：直立、傾斜、倒在地上 */
  _columns(rand) {
    for (let i = 0; i < 14; i++) {
      const x = range(rand, -42, 42);
      const z = range(rand, -32, -14);
      const h = range(rand, 2.6, 9.0);
      const r = range(rand, 0.3, 0.75);

      const column = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 0.8, r, h, 8),
        this.materials.concrete
      );
      column.position.set(x, h / 2 - 0.2, z);
      column.rotation.set(range(rand, -0.16, 0.16), range(rand, 0, Math.PI), range(rand, -0.36, 0.36));
      this.group.add(column);

      // 斷掉的柱頭
      if (rand() < 0.5) {
        const cap = new THREE.Mesh(
          new THREE.BoxGeometry(r * 2.2, r * 0.5, r * 2.2),
          this.materials.concrete
        );
        cap.position.set(x + range(rand, -1.4, 1.4), range(rand, 0.1, 0.6), z + range(rand, -1.4, 1.4));
        cap.rotation.set(range(rand, 0, 1.2), range(rand, 0, 3.1), range(rand, 0, 1.2));
        this.group.add(cap);
      }
    }
  }

  /** 靠近鏡頭、但只在畫面左右邊緣的殘骸，用來框住構圖 */
  _flankDebris(rand) {
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * range(rand, 12.0, 26.0);
      const z = range(rand, -20, -6);
      const h = range(rand, 1.0, 4.6);

      const debris = new THREE.Mesh(
        new THREE.BoxGeometry(range(rand, 1.2, 4.2), h, range(rand, 1.2, 3.8)),
        this.materials.charred
      );
      debris.position.set(x, h / 2 - 0.2, z);
      debris.rotation.set(range(rand, -0.25, 0.25), range(rand, 0, Math.PI), range(rand, -0.45, 0.45));
      this.group.add(debris);
    }
  }

  /** 地上的碎石堆 */
  _rubble(rand) {
    const geo = new THREE.DodecahedronGeometry(1, 0);
    for (let i = 0; i < 170; i++) {
      const a = rand() * Math.PI * 2;
      const dist = range(rand, 9, 52);
      const x = Math.cos(a) * dist;
      const z = -4 - Math.abs(Math.sin(a)) * dist;

      const rock = new THREE.Mesh(
        geo,
        rand() > 0.84 ? this.materials.rust : this.materials.concrete
      );
      const s = range(rand, 0.16, 1.05);
      rock.position.set(x, s * 0.22, z);
      rock.scale.set(s, s * range(rand, 0.3, 0.62), s * range(rand, 0.7, 1.1));
      rock.rotation.set(range(rand, 0, Math.PI), range(rand, 0, Math.PI), range(rand, 0, Math.PI));
      this.group.add(rock);
    }
  }

  /** 插在地上的彎曲鋼筋 / 型鋼 */
  _girders(rand) {
    for (let i = 0; i < 22; i++) {
      const x = range(rand, -44, 44);
      const z = range(rand, -38, -8);
      const len = range(rand, 2.2, 8.0);

      const girder = new THREE.Mesh(
        new THREE.BoxGeometry(range(rand, 0.07, 0.18), len, range(rand, 0.07, 0.18)),
        this.materials.metal
      );
      girder.position.set(x, len * 0.32, z);
      girder.rotation.set(range(rand, -1.2, 1.2), range(rand, 0, Math.PI), range(rand, -1.1, 1.1));
      this.group.add(girder);
    }
  }

  /** 垂在兩根柱子之間、被風扯斷的電纜 */
  _cables(rand) {
    for (let i = 0; i < 7; i++) {
      const x1 = range(rand, -38, 20);
      const x2 = x1 + range(rand, 8, 26);
      const z1 = range(rand, -36, -12);
      const z2 = z1 + range(rand, -6, 6);
      const y1 = range(rand, 3.0, 8.0);
      const y2 = y1 + range(rand, -2.0, 2.0);
      const sag = range(rand, 1.0, 3.6);

      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x1, y1, z1),
        new THREE.Vector3((x1 + x2) / 2, Math.min(y1, y2) - sag, (z1 + z2) / 2),
        new THREE.Vector3(x2, Math.max(0.4, y2), z2),
      ]);

      const cable = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 18, range(rand, 0.035, 0.075), 4, false),
        this.materials.metal
      );
      this.group.add(cable);
    }
  }

  /** 近景的細節：樓層橫帶、外露鋼筋、沙土堆、倒塌的看板 */
  _fineDetails(rand) {
    // 斷牆上的樓層橫帶（讓牆有「蓋了好幾層」的尺度感）
    for (let i = 0; i < 14; i++) {
      const x = range(rand, -46, 46);
      const z = range(rand, -36, -17);
      const w = range(rand, 3.0, 9.0);
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(w, 0.18, 0.2),
        this.materials.charred
      );
      band.position.set(x, range(rand, 1.5, 6.5), z);
      band.rotation.y = range(rand, -0.7, 0.7);
      this.group.add(band);
    }

    // 從斷面伸出來的鋼筋
    for (let i = 0; i < 28; i++) {
      const len = range(rand, 0.5, 1.9);
      const bar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, len, 4),
        this.materials.metal
      );
      bar.position.set(range(rand, -42, 42), range(rand, 0.35, 3.4), range(rand, -36, -10));
      bar.rotation.set(range(rand, -1.3, 1.3), range(rand, 0, Math.PI), range(rand, -1.3, 1.3));
      this.group.add(bar);
    }

    // 堆在牆角和路邊的沙土
    for (let i = 0; i < 22; i++) {
      const pile = new THREE.Mesh(
        new THREE.ConeGeometry(range(rand, 0.8, 2.8), range(rand, 0.18, 0.6), 7),
        this.materials.concrete
      );
      pile.position.set(range(rand, -42, 42), 0.14, range(rand, -30, -5));
      pile.scale.z = range(rand, 0.55, 0.9);
      this.group.add(pile);
    }

    // 兩座倒塌的看板骨架
    for (const [bx, bz, tilt] of [
      [-17, -23, 0.22],
      [24, -27, -0.18],
    ]) {
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(7.5, 3.4, 0.22),
        this.materials.metal
      );
      panel.position.set(bx, 4.2, bz);
      panel.rotation.set(0.04, tilt, tilt * 0.7);
      this.group.add(panel);

      for (const dx of [-2.8, 2.8]) {
        const post = new THREE.Mesh(
          new THREE.BoxGeometry(0.28, 5.6, 0.28),
          this.materials.metal
        );
        post.position.set(bx + dx, 2.6, bz + 0.14);
        this.group.add(post);
      }
    }
  }

  /**
   * 加大的活動範圍（z 到 -9）裡不能空空的，否則往深處走會像走進一片空白。
   * 這裡只放「貼地、低矮」的東西：斷牆基座、半埋的鋼樑、碎石堆。
   * 生物是一坨黏液，可以直接從上面流過去，所以不需要碰撞。
   */
  _midground(rand) {
    // 貼地的斷牆基座
    for (let i = 0; i < 5; i++) {
      const w = range(rand, 2.6, 6.2);
      const h = range(rand, 0.35, 1.0);
      const d = range(rand, 0.5, 1.2);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        this.materials.concrete
      );
      wall.position.set(range(rand, -11, 11), h * 0.5, range(rand, -10.5, -6.0));
      wall.rotation.y = range(rand, -0.55, 0.55);
      wall.rotation.z = range(rand, -0.03, 0.03);
      this.group.add(wall);
    }

    // 倒在地上的鏽鋼樑
    for (let i = 0; i < 4; i++) {
      const len = range(rand, 3.0, 7.0);
      const beam = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.22, 0.34),
        this.materials.rust
      );
      beam.position.set(range(rand, -12, 12), 0.11, range(rand, -10.5, -5.5));
      beam.rotation.y = range(rand, 0, Math.PI);
      beam.rotation.z = range(rand, -0.05, 0.05);
      this.group.add(beam);
    }

    // 散在深處的碎石堆
    for (let i = 0; i < 11; i++) {
      const r = range(rand, 0.3, 0.95);
      const rock = new THREE.Mesh(
        new THREE.DodecahedronGeometry(r, 0),
        rand() > 0.82 ? this.materials.rust : this.materials.concrete
      );
      rock.position.set(range(rand, -12, 12), r * 0.45, range(rand, -10.8, -5.0));
      rock.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
      rock.scale.y = range(rand, 0.5, 0.9);
      this.group.add(rock);
    }
  }

  /** 中景的樓房殘骸：只剩柱子和樓板的「空殼」，讓廢墟有真正的內部深度 */
  _buildingShells(rand) {
    const spots = [
      [-31, -25, 10, 7, 5],
      [-15, -33, 8, 6, 4],
      [17, -28, 9, 7, 5],
      [31, -35, 11, 8, 6],
    ];

    for (const [cx, cz, w, d, floors] of spots) {
      const h = floors * 3.0;

      // 四根還站著的柱子
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const column = new THREE.Mesh(
            new THREE.BoxGeometry(0.9, h, 0.9),
            this.materials.concrete
          );
          column.position.set(
            cx + sx * (w / 2 - 0.45),
            h / 2 - 0.2,
            cz + sz * (d / 2 - 0.45)
          );
          column.rotation.z = range(rand, -0.045, 0.045);
          this.group.add(column);
        }
      }

      // 一層一層的樓板：大部分已經崩掉，只剩歪斜的一角
      for (let f = 1; f <= floors; f++) {
        if (rand() > 0.86) continue;

        const sw = w * range(rand, 0.35, 0.9);
        const sd = d * range(rand, 0.35, 0.9);
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(sw, 0.28, sd),
          this.materials.concrete
        );
        slab.position.set(
          cx + range(rand, -w * 0.3, w * 0.3),
          f * 3.0 - 0.2,
          cz + range(rand, -d * 0.3, d * 0.3)
        );
        slab.rotation.set(
          range(rand, -0.025, 0.025),
          range(rand, -0.3, 0.3),
          range(rand, -0.035, 0.035)
        );
        this.group.add(slab);

        // 樓板邊緣垂下來的一段牆
        if (rand() < 0.7) {
          const wall = new THREE.Mesh(
            new THREE.BoxGeometry(sw * range(rand, 0.4, 1.0), range(rand, 0.8, 2.0), 0.22),
            this.materials.facade
          );
          wall.position.set(
            slab.position.x + range(rand, -sw * 0.3, sw * 0.3),
            slab.position.y + range(rand, 0.45, 1.1),
            slab.position.z + sd * 0.5
          );
          wall.rotation.y = range(rand, -0.22, 0.22);
          this.group.add(wall);
        }
      }

      // 從斷面伸出來的鋼筋
      const rebarCount = 7 + Math.floor(rand() * 6);
      for (let i = 0; i < rebarCount; i++) {
        const len = range(rand, 0.6, 2.4);
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.028, 0.028, len, 4),
          this.materials.metal
        );
        bar.position.set(
          cx + range(rand, -w * 0.5, w * 0.5),
          range(rand, 1.0, h),
          cz + range(rand, -d * 0.5, d * 0.5)
        );
        bar.rotation.set(range(rand, -1.4, 1.4), rand() * Math.PI, range(rand, -1.4, 1.4));
        this.group.add(bar);
      }
    }
  }

  /** 報廢的車輛：提供尺度感，也讓「這裡以前有人生活」變得可讀 */
  _vehicles(rand) {
    const wheelGeometry = new THREE.CylinderGeometry(0.3, 0.3, 0.24, 10);
    const wheelMaterial = new THREE.MeshStandardMaterial({
      color: 0x1e1c19,
      roughness: 0.96,
      metalness: 0.05,
      flatShading: true,
    });

    for (let i = 0; i < 7; i++) {
      const truck = i === 2 || i === 5;
      const x = (i % 2 === 0 ? -1 : 1) * range(rand, 5.2, 15.5);
      const z = range(rand, -16.5, -6.8);
      const len = truck ? range(rand, 4.6, 6.2) : range(rand, 2.2, 3.3);
      const wid = truck ? 2.0 : 1.5;
      const bodyH = truck ? 1.7 : 0.75;

      const holder = new THREE.Group();

      const body = new THREE.Mesh(
        new THREE.BoxGeometry(len, bodyH, wid),
        this.materials.rust
      );
      body.position.y = bodyH / 2 + 0.3;
      holder.add(body);

      if (truck) {
        const bed = new THREE.Mesh(
          new THREE.BoxGeometry(len * 0.62, 0.55, wid * 1.02),
          this.materials.charred
        );
        bed.position.set(len * 0.16, bodyH + 0.38, 0);
        holder.add(bed);
      } else {
        const cabin = new THREE.Mesh(
          new THREE.BoxGeometry(len * 0.44, 0.55, wid * 0.92),
          this.materials.metal
        );
        cabin.position.set(-len * 0.05, bodyH + 0.32, 0);
        holder.add(cabin);
      }

      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const wheel = new THREE.Mesh(wheelGeometry, wheelMaterial);
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(sx * len * 0.32, 0.3, sz * wid * 0.5);
          holder.add(wheel);
        }
      }

      holder.position.set(x, 0, z);
      holder.rotation.set(0, range(rand, 0, Math.PI), range(rand, -0.06, 0.06));
      this.group.add(holder);
    }
  }

  /** 遠處的塔式吊車：傾斜的剪影，撐起整條天際線 */
  _crane(rand) {
    const x = -38;
    const z = -44;
    const mastH = 26;

    // 四根主樑
    for (const sx of [-0.7, 0.7]) {
      for (const sz of [-0.7, 0.7]) {
        const leg = new THREE.Mesh(
          new THREE.BoxGeometry(0.22, mastH, 0.22),
          this.materials.rust
        );
        leg.position.set(x + sx, mastH / 2, z + sz);
        this.group.add(leg);
      }
    }

    // 橫桿：把塔身變成一格一格的桁架
    for (let y = 2; y < mastH; y += 2.2) {
      const bars = [
        [1.6, 0.12, 0, 0.7],
        [1.6, 0.12, 0, -0.7],
        [0.12, 1.6, 0.7, 0],
        [0.12, 1.6, -0.7, 0],
      ];
      for (const [w, d, dx, dz] of bars) {
        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(w, 0.12, d),
          this.materials.rust
        );
        bar.position.set(x + dx, y, z + dz);
        this.group.add(bar);
      }
    }

    // 歪斜的水平吊臂
    const jibLen = 27;
    const jib = new THREE.Mesh(
      new THREE.BoxGeometry(jibLen, 0.45, 0.6),
      this.materials.metal
    );
    jib.position.set(x + jibLen * 0.34, mastH, z);
    jib.rotation.z = -0.045;
    this.group.add(jib);

    // 吊臂尾端的配重
    const weight = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.5, 1.6), this.materials.concrete);
    weight.position.set(x - 4.6, mastH - 0.9, z);
    this.group.add(weight);

    // 吊臂上的斜拉鋼索
    const cable = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x, mastH + 4.2, z),
      new THREE.Vector3(x + jibLen * 0.5, mastH + 2.0, z),
      new THREE.Vector3(x + jibLen * 0.82, mastH + 0.2, z),
    ]);
    this.group.add(
      new THREE.Mesh(new THREE.TubeGeometry(cable, 12, 0.05, 4, false), this.materials.metal)
    );

    // 從吊臂垂下來的鋼索與吊鉤
    const dropLen = range(rand, 9, 15);
    const drop = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, dropLen, 4),
      this.materials.metal
    );
    drop.position.set(x + jibLen * 0.72, mastH - dropLen / 2, z);
    this.group.add(drop);

    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.3), this.materials.rust);
    hook.position.set(x + jibLen * 0.72, mastH - dropLen, z);
    this.group.add(hook);

    // 塔身上的小型平台
    const platform = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.2, 2.2), this.materials.metal);
    platform.position.set(x, mastH * 0.62, z);
    this.group.add(platform);
  }

  /** 路邊的燈桿與路牌：小而能讀出「城市」的細節 */
  _streetFurniture(rand) {
    for (let i = 0; i < 5; i++) {
      const x = range(rand, -17, 17);
      const z = range(rand, -13.5, -6.4);
      const h = range(rand, 3.2, 5.4);

      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.1, h, 6),
        this.materials.metal
      );
      pole.position.set(x, h / 2, z);
      pole.rotation.z = range(rand, -0.24, 0.24);
      this.group.add(pole);

      const armLen = range(rand, 0.9, 1.8);
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(armLen, 0.09, 0.09),
        this.materials.metal
      );
      arm.position.set(x + armLen * 0.4, h * 0.94, z);
      arm.rotation.z = range(rand, -0.12, 0.12);
      this.group.add(arm);

      const head = new THREE.Mesh(
        new THREE.BoxGeometry(0.55, 0.14, 0.3),
        this.materials.charred
      );
      head.position.set(x + armLen * 0.82, h * 0.92, z);
      this.group.add(head);

      // 折彎的燈桿上偶爾掛著一條斷線
      if (rand() < 0.5) {
        const wire = new THREE.Mesh(
          new THREE.CylinderGeometry(0.02, 0.02, range(rand, 1.0, 2.4), 3),
          this.materials.metal
        );
        wire.position.set(x + armLen * 0.82, h * 0.82, z);
        wire.rotation.z = range(rand, -0.5, 0.5);
        this.group.add(wire);
      }
    }

    // 傾倒的路牌
    for (let i = 0; i < 3; i++) {
      const x = range(rand, -13, 13);
      const z = range(rand, -12, -6.6);
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, 2.4, 5),
        this.materials.metal
      );
      post.position.set(x, 1.2, z);
      post.rotation.z = range(rand, -0.4, 0.4);
      this.group.add(post);

      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.75, 0.06),
        this.materials.facade
      );
      sign.position.set(x + range(rand, -0.3, 0.3), 2.2, z);
      sign.rotation.set(range(rand, -0.1, 0.1), range(rand, -0.5, 0.5), range(rand, -0.45, 0.45));
      this.group.add(sign);
    }
  }

  /** 倒在活動範圍裡的樓板與外露鋼筋：讓深處的地面不是平的 */
  _slabsAndRebar(rand) {
    for (let i = 0; i < 9; i++) {
      const x = range(rand, -11, 11);
      const z = range(rand, -12, -6.2);
      const w = range(rand, 1.8, 4.2);
      const d = range(rand, 1.4, 3.2);

      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(w, range(rand, 0.18, 0.32), d),
        this.materials.concrete
      );
      slab.position.set(x, range(rand, 0.3, 0.9), z);
      slab.rotation.set(
        range(rand, -0.9, 0.9),
        range(rand, 0, Math.PI),
        range(rand, -0.9, 0.9)
      );
      this.group.add(slab);

      // 底下撐著的石塊
      const prop = new THREE.Mesh(
        new THREE.DodecahedronGeometry(range(rand, 0.4, 0.8), 0),
        this.materials.concrete
      );
      prop.position.set(x + range(rand, -0.6, 0.6), 0.25, z + range(rand, -0.6, 0.6));
      this.group.add(prop);

      // 從板子邊緣伸出來的鋼筋
      for (let j = 0; j < 2; j++) {
        const len = range(rand, 0.5, 1.5);
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.024, 0.024, len, 4),
          this.materials.metal
        );
        bar.position.set(
          x + range(rand, -w * 0.5, w * 0.5),
          slab.position.y + range(rand, -0.1, 0.25),
          z + d * 0.5
        );
        bar.rotation.set(range(rand, -0.4, 0.4), rand() * Math.PI, range(rand, -0.4, 0.4));
        this.group.add(bar);
      }
    }
  }

  /** 成堆的碎石：比均勻散落更像真的崩塌過 */
  _rubbleClusters(rand) {
    const geometry = new THREE.DodecahedronGeometry(1, 0);

    for (let c = 0; c < 9; c++) {
      const cx = range(rand, -24, 24);
      const cz = range(rand, -25, -7);
      const count = 4 + Math.floor(rand() * 5);

      for (let i = 0; i < count; i++) {
        const s = range(rand, 0.12, 0.5);
        const rock = new THREE.Mesh(
          geometry,
          rand() > 0.85 ? this.materials.rust : this.materials.concrete
        );
        rock.position.set(
          cx + range(rand, -1.5, 1.5),
          s * 0.3,
          cz + range(rand, -1.5, 1.5)
        );
        rock.scale.set(s, s * range(rand, 0.4, 0.8), s * range(rand, 0.7, 1.2));
        rock.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        this.group.add(rock);
      }

      // 堆裡比較大的一塊
      if (rand() < 0.65) {
        const s = range(rand, 0.6, 1.2);
        const chunk = new THREE.Mesh(geometry, this.materials.concrete);
        chunk.position.set(cx + range(rand, -0.8, 0.8), s * 0.3, cz + range(rand, -0.8, 0.8));
        chunk.scale.set(s, s * 0.55, s * 0.9);
        chunk.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        this.group.add(chunk);
      }
    }
  }

  /** 橫跨廢墟上空的舊電纜：幾條很細的黑線，增加畫面的層次 */
  _powerLines(rand) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x2a2a28 });
    for (let i = 0; i < 10; i++) {
      const x1 = range(rand, -38, -4);
      const x2 = x1 + range(rand, 18, 46);
      const z = range(rand, -32, -10);
      const y = range(rand, 5.5, 11.0);
      const sag = range(rand, 0.5, 2.4);

      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x1, y, z),
        new THREE.Vector3((x1 + x2) / 2, y - sag, z + range(rand, -1.2, 1.2)),
        new THREE.Vector3(x2, y + range(rand, -0.6, 0.8), z + range(rand, -2, 2)),
      ]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.035, 4, false), mat);
      this.group.add(tube);
    }
  }

  /** 陽光照到的地方會長草：一叢一叢插在裂縫和牆角，沖淡末世感 */
  _weeds(rand) {
    const mat = new THREE.MeshBasicMaterial({
      map: this.grassTexture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const plane = new THREE.PlaneGeometry(1, 1.4);

    for (let i = 0; i < 70; i++) {
      const x = range(rand, -28, 28);
      const z = range(rand, -22, 1.5);
      const s = range(rand, 0.35, 1.15);

      const clump = new THREE.Group();
      clump.position.set(x, 0, z);

      // 兩片交叉的平面 = 一叢草（不用真正的 3D 葉片也夠看）
      for (let k = 0; k < 2; k++) {
        const blade = new THREE.Mesh(plane, mat);
        blade.position.y = s * 0.62;
        blade.scale.set(s, s * range(rand, 0.8, 1.25), 1);
        blade.rotation.y = (k * Math.PI) / 2 + range(rand, -0.25, 0.25);
        clump.add(blade);
      }

      // 偶爾再加一小撮黃色乾草
      if (rand() < 0.28) {
        const dry = new THREE.Mesh(plane, mat);
        dry.material = mat.clone();
        dry.material.color = new THREE.Color(0xd6c27a);
        dry.position.y = s * 0.45;
        dry.scale.set(s * 0.7, s * 0.85, 1);
        dry.rotation.y = range(rand, 0, Math.PI);
        clump.add(dry);
      }

      this.group.add(clump);
    }
  }

  /** 破舊但還掛著的布條／旗幟：加一點顏色，讓場景不那麼死氣沉沉 */
  _banners(rand) {
    const colors = [0xe8d7a8, 0xffd36b, 0xcfefff, 0xf2b4a8];
    for (let i = 0; i < 8; i++) {
      const x = range(rand, -30, 30);
      const z = range(rand, -30, -12);
      const w = range(rand, 0.7, 1.8);
      const h = range(rand, 1.2, 3.4);

      const banner = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h, 3, 6),
        new THREE.MeshStandardMaterial({
          color: colors[i % colors.length],
          roughness: 0.95,
          metalness: 0.0,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.82,
        })
      );
      banner.position.set(x, range(rand, 3.0, 7.5), z);
      banner.rotation.y = range(rand, -0.6, 0.6);
      banner.rotation.z = range(rand, -0.08, 0.08);
      this.group.add(banner);
    }
  }
}
