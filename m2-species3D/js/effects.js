import * as THREE from '../vendor/three.module.js';

/**
 * 落地漣漪池。
 * 爪尖著地時在該點生成一圈發光環，向外擴散並淡出。
 * 用固定數量的環重複利用（物件池），避免每一幀都新建幾何體。
 */
export class RipplePool {
  constructor(scene, count = 12) {
    this.items = [];
    const geo = new THREE.RingGeometry(0.92, 1.0, 48);

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x35ffe0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 3;
      scene.add(mesh);
      this.items.push({ mesh, life: 1, duration: 1 });
    }
    this.cursor = 0;
  }

  spawn(pos, color = 0x35ffe0) {
    const item = this.items[this.cursor];
    this.cursor = (this.cursor + 1) % this.items.length;

    item.mesh.position.set(pos.x, 0.03, pos.z);
    item.mesh.material.color.setHex(color);
    item.mesh.material.opacity = 0.7;
    item.mesh.scale.setScalar(0.35);
    item.mesh.visible = true;
    item.life = 0;
    item.duration = 0.85 + Math.random() * 0.25;
  }

  update(dt) {
    for (const item of this.items) {
      if (!item.mesh.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.mesh.visible = false;
        continue;
      }
      const t = item.life;
      const scale = 0.35 + t * 2.1;
      item.mesh.scale.setScalar(scale);
      item.mesh.material.opacity = Math.pow(1 - t, 1.6) * 0.6;
    }
  }
}

/**
 * 放電火花池。
 * 觸手著地時從腳邊炸出幾顆發光小點，往上／往外飛散再淡出。
 * 用物件池重複利用 Sprite，不會每一幀產生垃圾。
 */
export class SparkPool {
  constructor(scene, glowTexture, count = 48) {
    this.items = [];
    for (let i = 0; i < count; i++) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTexture,
          color: 0x35ffe0,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      sprite.visible = false;
      sprite.renderOrder = 8;
      scene.add(sprite);

      this.items.push({
        sprite,
        vel: new THREE.Vector3(),
        life: 1,
        duration: 1,
        baseScale: 0.2,
      });
    }
    this.cursor = 0;
  }

  burst(pos, color = 0x35ffe0, amount = 7) {
    for (let i = 0; i < amount; i++) {
      const item = this.items[this.cursor];
      this.cursor = (this.cursor + 1) % this.items.length;

      const a = Math.random() * Math.PI * 2;
      const spd = 0.8 + Math.random() * 2.0;

      item.sprite.position.set(pos.x, pos.y + 0.06, pos.z);
      item.sprite.material.color.setHex(color);
      item.sprite.material.opacity = 0.95;
      item.baseScale = 0.12 + Math.random() * 0.16;
      item.sprite.scale.setScalar(item.baseScale);
      item.sprite.visible = true;

      item.vel.set(
        Math.cos(a) * spd,
        1.2 + Math.random() * 2.2,
        Math.sin(a) * spd
      );
      item.life = 0;
      item.duration = 0.4 + Math.random() * 0.35;
    }
  }

  update(dt) {
    for (const item of this.items) {
      if (!item.sprite.visible) continue;

      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.sprite.visible = false;
        continue;
      }

      item.vel.y -= 7.5 * dt;
      item.sprite.position.addScaledVector(item.vel, dt);

      const t = item.life;
      item.sprite.material.opacity = Math.pow(1 - t, 1.8);
      item.sprite.scale.setScalar(item.baseScale * (1 - t * 0.45));
    }
  }
}

/** 殘骸落地時的土塵雲；用重複使用的柔邊 Sprite 往外擴散並下沉。 */
export class DustBurst {
  constructor(scene, texture, count = 120) {
    this.items = [];
    this.cursor = 0;
    for (let i = 0; i < count; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: texture ?? null,
        color: 0x806f5c,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        fog: true,
      }));
      sprite.visible = false;
      sprite.renderOrder = 4;
      scene.add(sprite);
      this.items.push({ sprite, velocity: new THREE.Vector3(), life: 1, duration: 1, baseScale: 1 });
    }
  }

  /**
   * @param {THREE.Vector3} position
   * @param {number} amount 粒子數
   * @param {{ scale?: number, radius?: number, lift?: number }} [opts]
   *   scale  粒子放大倍率（大型撞擊用 1.8 以上）
   *   radius 散佈半徑，讓大爆炸的塵團不是全擠在一個點
   *   lift   額外往上抬的高度
   */
  burst(position, amount = 54, { scale = 1, radius = 0.18, lift = 0 } = {}) {
    for (let i = 0; i < amount; i++) {
      const item = this.items[this.cursor];
      this.cursor = (this.cursor + 1) % this.items.length;
      const angle = Math.random() * Math.PI * 2;
      const speed = (1.0 + Math.random() * 3.2) * Math.sqrt(scale);
      const spread = radius * Math.random();
      item.sprite.position.set(
        position.x + Math.cos(angle) * spread,
        0.16 + Math.random() * 0.18 + spread * 0.4 + lift,
        position.z + Math.sin(angle) * spread
      );
      item.baseScale = (0.45 + Math.random() * 0.9) * scale;
      item.sprite.scale.set(item.baseScale, item.baseScale * (0.6 + Math.random() * 0.4), 1);
      item.sprite.material.opacity = 0.32;
      item.sprite.material.rotation = Math.random() * Math.PI;
      item.sprite.visible = true;
      item.velocity.set(Math.cos(angle) * speed, 0.5 + Math.random() * 1.35, Math.sin(angle) * speed);
      item.life = 0;
      item.duration = 1.2 + Math.random() * 0.8;
    }
  }

  update(dt) {
    for (const item of this.items) {
      if (!item.sprite.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.sprite.visible = false;
        continue;
      }
      item.velocity.y -= dt * 1.15;
      item.velocity.x *= Math.exp(-dt * 1.2);
      item.velocity.z *= Math.exp(-dt * 1.2);
      item.sprite.position.addScaledVector(item.velocity, dt);
      const t = item.life;
      const grow = 1 + t * 2.2;
      item.sprite.scale.set(item.baseScale * grow, item.baseScale * grow * 0.72, 1);
      item.sprite.material.opacity = 0.34 * Math.pow(1 - t, 1.25);
    }
  }
}

/**
 * 爬行痕跡池。
 * 史萊姆爬過的地方會留下一圈淡淡的濕亮黏液，慢慢淡出。
 * 讓移動有「走過」的重量，而不是整坨飄著平移。
 */
export class TrailPool {
  constructor(scene, count = 36) {
    this.items = [];
    const geo = new THREE.CircleGeometry(1, 24);

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x0f6f5c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.006;
      mesh.visible = false;
      mesh.renderOrder = 1;
      scene.add(mesh);
      this.items.push({ mesh, life: 1, duration: 1, base: 1 });
    }
    this.cursor = 0;
  }

  spawn(x, z, yaw = 0) {
    const item = this.items[this.cursor];
    this.cursor = (this.cursor + 1) % this.items.length;

    item.mesh.position.set(
      x + (Math.random() - 0.5) * 0.6,
      0.006,
      z + (Math.random() - 0.5) * 0.6
    );
    item.mesh.rotation.z = yaw + Math.random() * 0.6;
    item.base = 0.55 + Math.random() * 0.35;
    item.mesh.scale.set(item.base * 1.2, item.base * 0.8, 1);
    item.mesh.material.opacity = 0.22;
    item.mesh.visible = true;
    item.life = 0;
    item.duration = 2.0 + Math.random() * 1.2;
  }

  update(dt) {
    for (const item of this.items) {
      if (!item.mesh.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.mesh.visible = false;
        continue;
      }
      const t = item.life;
      item.mesh.material.opacity = Math.pow(1 - t, 1.5) * 0.22;
      item.mesh.scale.setScalar(item.base * (1 + t * 0.5));
    }
  }
}

/* ──────────────────────────────────────────────────────────────────
 * R 重置進化「變身」特效台
 *   charge（閃爍蓄光）→ burst（星芒＋光柱＋解體）→ cocoon（懸浮凝聚）
 *   → gather（螺旋吸聚、核心收縮、光柱拉長）→ release（白閃＋衝擊光環）
 *   → done（新個體誕生的餘暉）
 * 所有材質都是加色混合、不寫深度，全部即時由 resetAnim 的相位驅動。
 * ────────────────────────────────────────────────────────────────── */

let _henshinStarTex = null;
function getHenshinStarTexture() {
  if (_henshinStarTex) return _henshinStarTex;
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.translate(size / 2, size / 2);
  // 中心光核
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, 190);
  core.addColorStop(0, 'rgba(255,255,255,0.95)');
  core.addColorStop(0.22, 'rgba(190,255,246,0.5)');
  core.addColorStop(0.52, 'rgba(120,255,236,0.12)');
  core.addColorStop(1, 'rgba(120,255,236,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, 190, 0, Math.PI * 2);
  ctx.fill();
  // 放射星芒（長短交錯）
  const rays = 18;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + (i % 2 ? 0.09 : 0);
    const long = i % 2 === 0;
    const len = long ? 244 : 140 + (i % 3) * 22;
    const w = long ? 7.5 : 3.6;
    ctx.save();
    ctx.rotate(a);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,255,255,0.95)');
    lg.addColorStop(0.35, 'rgba(200,255,247,0.55)');
    lg.addColorStop(1, 'rgba(150,255,236,0)');
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -w);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, w);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  _henshinStarTex = new THREE.CanvasTexture(c);
  _henshinStarTex.colorSpace = THREE.SRGBColorSpace;
  return _henshinStarTex;
}

let _henshinPillarTex = null;
function getHenshinPillarTexture() {
  if (_henshinPillarTex) return _henshinPillarTex;
  const w = 128;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const v = 1 - y / (h - 1); // 0 = 底部（亮）、1 = 頂端（透明）
    const rise = Math.pow(1 - v, 1.5);
    for (let x = 0; x < w; x++) {
      const u = (x / (w - 1)) * 2 - 1;
      const band = Math.pow(Math.max(0, 1 - Math.abs(u)), 2.6);
      const edge = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 4)), 1.5);
      const a = Math.min(1, band * 0.85 * rise + edge * rise * 0.35);
      const idx = (y * w + x) * 4;
      img.data[idx] = 210;
      img.data[idx + 1] = 255;
      img.data[idx + 2] = 248;
      img.data[idx + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  _henshinPillarTex = new THREE.CanvasTexture(c);
  _henshinPillarTex.colorSpace = THREE.SRGBColorSpace;
  return _henshinPillarTex;
}

export class TransformRig {
  constructor(scene, glowTexture) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);

    const starTex = getHenshinStarTexture();

    // 主星芒：解放與變身完成時炸開的放射狀閃光
    this.star = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: starTex,
        color: 0xeaffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        fog: false,
      })
    );
    this.star.renderOrder = 11;
    this.group.add(this.star);

    // 橫向光刃：把星芒壓成一道鏡頭光暈，閃光一瞬劃過
    this.streak = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: starTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        fog: false,
      })
    );
    this.streak.renderOrder = 12;
    this.group.add(this.streak);

    // 斜向小星芒：讓閃光有前後層次
    this.spark = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: starTex,
        color: 0xffe2a8,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        fog: false,
      })
    );
    this.spark.renderOrder = 10;
    this.group.add(this.spark);

    // 垂直閃光柱（兩片十字交叉）
    const pillarGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    pillarGeo.translate(0, 0.5, 0);
    this.pillar = new THREE.Group();
    this.pillarMats = [];
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: getHenshinPillarTexture(),
        color: 0xaafff0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(pillarGeo, mat);
      mesh.rotation.y = i === 0 ? 0 : Math.PI / 2;
      mesh.renderOrder = 8;
      this.pillar.add(mesh);
      this.pillarMats.push(mat);
    }
    this.group.add(this.pillar);

    this._cyan = new THREE.Color(0x8ffff0);
    this._white = new THREE.Color(0xffffff);
    this._gold = new THREE.Color(0xffd58a);
    this._tmpColor = new THREE.Color();
  }

  /**
   * 只有「閃光」的變身光效：星芒、橫向光刃、小星芒與垂直光柱，沒有任何環狀物。
   * @param {object} a resetAnim 狀態（phase、p、flicker、afterP）
   * @param {number} scale 目前視覺體型倍率（feedScale）
   * @param {number} coreY 閃光中心的世界高度
   */
  update(dt, time, a, x, z, scale, coreY) {
    const phase = a.phase;
    if (!phase || phase === 'none') {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.group.position.set(x, 0, z);

    const s = Math.max(0.6, scale);
    const cy = coreY;
    const p = Math.min(1, Math.max(0, a.p ?? 0));
    const flicker = Math.min(1, Math.max(0, a.flicker ?? 0));

    let starOp = 0, starScale = 3 * s, starRot = 0, starWarm = 0.5;
    let streakOp = 0, streakW = 4 * s, streakH = 0.3 * s, streakRot = 0;
    let sparkOp = 0, sparkScale = 2 * s, sparkRot = 0.6;
    let pillarOp = 0, pillarH = 3 * s, pillarW = 0.5 * s, pillarWarm = 0;

    if (phase === 'charge') {
      // 蓄光：星芒與光刃隨高頻閃爍一明一滅，越接近解放越亮越大
      const f = Math.max(flicker, 0.1);
      const ramp = THREE.MathUtils.smoothstep(p, 0.1, 1);
      starOp = (0.18 + 0.62 * ramp) * f;
      starScale = (1.9 + 2.5 * ramp + 0.32 * Math.sin(time * 31)) * s;
      starRot = 0.45 + p * 0.55;
      streakOp = (0.14 + 0.5 * ramp) * f;
      streakW = (3.0 + 3.2 * ramp) * s;
      streakH = (0.22 + 0.12 * ramp) * s;
      streakRot = -0.12 + 0.1 * Math.sin(time * 26);
      sparkOp = 0.5 * flicker * ramp;
      sparkScale = (1.6 + 1.2 * ramp) * s;
      sparkRot = 0.6 + p;
      pillarOp = (0.08 + 0.3 * ramp) * (0.45 + 0.55 * f);
      pillarH = (1.8 + 2.8 * ramp) * s;
      pillarW = (0.34 + 0.22 * ramp) * s;
      pillarWarm = 0.25 + 0.3 * ramp;
    } else if (phase === 'channel') {
      // 能量注入：閃光改為高頻脈動，越來越亮
      const pulse = 0.5 + 0.5 * Math.sin(time * 26);
      starOp = 0.5 + 0.36 * p + 0.12 * pulse;
      starScale = (2.7 + 1.3 * p + 0.25 * pulse) * s;
      starRot = 1.0 + time * 0.5;
      streakOp = 0.3 + 0.3 * p;
      streakW = (4.2 + 1.8 * p) * s;
      streakH = (0.26 + 0.05 * p) * s;
      streakRot = -0.02 + 0.08 * Math.sin(time * 21);
      sparkOp = 0.5 + 0.3 * p + 0.12 * pulse;
      sparkScale = (2.0 + 0.7 * p) * s;
      sparkRot = 0.6 + time * 0.9;
      pillarOp = 0.3 + 0.45 * p;
      pillarH = (3.2 + 3.6 * p) * s;
      pillarW = (0.42 + 0.28 * p) * s;
      pillarWarm = 0.3 + 0.45 * p;
      starWarm = 0.55 + 0.25 * p;
    } else if (phase === 'scatter') {
      // 解放：星芒炸開、光刃橫掃、光柱衝天，接著快速斂去
      const blast = Math.exp(-p * 5.4);
      const first = Math.min(1, p / 0.5);
      starOp = Math.pow(1 - first, 1.5);
      starScale = (3.2 + 11.5 * (1 - Math.pow(1 - Math.min(1, p / 0.35), 2.4))) * s;
      starRot = 0.2 + p * 1.15;
      streakOp = Math.pow(1 - Math.min(1, p / 0.6), 1.4) * 0.9;
      streakW = (5 + 11 * (1 - Math.pow(1 - Math.min(1, p / 0.4), 2))) * s;
      streakH = (0.4 + 0.35 * blast) * s;
      streakRot = 0.12 - p * 0.26;
      sparkOp = Math.max(0, 1 - p * 1.5) * 0.85;
      sparkScale = (2.4 + 2.6 * p) * s;
      sparkRot = 1.2 + p * 1.4;
      pillarOp = Math.pow(1 - p, 1.4) * 0.92;
      pillarH = (3 + 12 * (1 - Math.pow(1 - Math.min(1, p / 0.3), 2))) * s;
      pillarW = (0.7 + 1.2 * blast) * s;
      pillarWarm = 0.25 + 0.5 * blast;
      starWarm = 0.4 + 0.5 * blast;
    } else if (phase === 'reform') {
      const cc = Math.min(1, Math.max(0, a.birthP ?? 0));
      if (cc <= 0.001) {
        // 零件再聚＋能量注入交給 ReproduceRig，這裡先不搶光
        this.star.visible = false;
        this.streak.visible = false;
        this.spark.visible = false;
        this.pillar.visible = false;
        return;
      }
      // 變身完成：碎片吸回、零件塌縮的瞬間白閃炸開
      const eo = 1 - Math.pow(1 - cc, 3);
      starOp = Math.pow(1 - cc, 1.2);
      starScale = (3.4 + 13.5 * (1 - Math.pow(1 - Math.min(1, cc * 2.2), 2.5))) * s;
      starRot = 3.0 + cc * 0.95;
      streakOp = Math.pow(1 - cc, 1.3) * 0.95;
      streakW = (6 + 13 * eo) * s;
      streakH = (0.42 + 0.25 * Math.exp(-cc * 3)) * s;
      streakRot = -0.16 + cc * 0.32;
      sparkOp = Math.pow(1 - cc, 1.2) * 0.9;
      sparkScale = (2.9 + 3.9 * eo) * s;
      sparkRot = 3.0 + cc * 1.5;
      pillarOp = Math.pow(1 - cc, 1.25);
      pillarH = (12.5 - 1.0 * cc) * s;
      pillarW = (0.95 + 1.55 * Math.min(1, cc * 2.4)) * s;
      pillarWarm = 0.85;
      starWarm = 0.85;
    } else if (phase === 'done') {
      // 變身後的餘暉：星芒與光柱淡出，新個體在光裡浮現
      const d = Math.min(1, Math.max(0, a.afterP ?? 1));
      const fade = Math.pow(1 - d, 1.8);
      starOp = 0.5 * fade;
      starScale = (3.2 + 3.2 * (1 - Math.pow(1 - d, 3))) * s;
      starRot = 3.95 + d * 1.2;
      streakOp = 0.32 * fade;
      streakW = (5.5 + 3.0 * d) * s;
      streakH = 0.3 * s;
      streakRot = 0.16 + d * 0.2;
      sparkOp = 0.3 * fade;
      sparkScale = (2.6 + 1.6 * d) * s;
      sparkRot = 3.6 + d * 1.1;
      pillarOp = 0.35 * Math.pow(1 - d, 2.0);
      pillarH = (11.5 + 1.5 * d) * s;
      pillarW = (0.9 + 0.9 * d) * s;
      pillarWarm = 0.8;
      starWarm = 0.8;
    }

    // 主星芒
    if (starOp > 0.003) {
      this.star.visible = true;
      this.star.position.set(0, cy, 0.05);
      this.star.scale.set(starScale * 2.0, starScale * 2.0, 1);
      this.star.material.opacity = Math.min(1, starOp);
      this.star.material.rotation = starRot;
      this._tmpColor.copy(this._cyan).lerp(this._white, Math.min(1, Math.max(0, starWarm)));
      this.star.material.color.copy(this._tmpColor);
    } else {
      this.star.visible = false;
    }

    // 橫向光刃
    if (streakOp > 0.003) {
      this.streak.visible = true;
      this.streak.position.set(0, cy, 0.07);
      this.streak.scale.set(streakW * 2.0, streakH * 2.0, 1);
      this.streak.material.opacity = Math.min(1, streakOp);
      this.streak.material.rotation = streakRot;
      this._tmpColor.copy(this._cyan).lerp(this._white, 0.82);
      this.streak.material.color.copy(this._tmpColor);
    } else {
      this.streak.visible = false;
    }

    // 斜向小星芒
    if (sparkOp > 0.003) {
      this.spark.visible = true;
      this.spark.position.set(0, cy, 0.06);
      this.spark.scale.set(sparkScale * 2.0, sparkScale * 2.0, 1);
      this.spark.material.opacity = Math.min(1, sparkOp);
      this.spark.material.rotation = sparkRot;
      this._tmpColor.copy(this._gold).lerp(this._white, 0.35);
      this.spark.material.color.copy(this._tmpColor);
    } else {
      this.spark.visible = false;
    }

    // 垂直閃光柱
    if (pillarOp > 0.003) {
      this.pillar.visible = true;
      this.pillar.position.set(0, 0.03, 0);
      this.pillar.scale.set(pillarW, pillarH, pillarW);
      this.pillar.rotation.y = time * 0.25;
      this.pillarMats[0].opacity = Math.min(1, pillarOp);
      this.pillarMats[1].opacity = Math.min(1, pillarOp);
      this._tmpColor.copy(this._cyan).lerp(this._white, Math.min(1, Math.max(0, pillarWarm)));
      this.pillarMats[0].color.copy(this._tmpColor);
      this.pillarMats[1].color.copy(this._tmpColor);
    } else {
      this.pillar.visible = false;
    }
  }
}
