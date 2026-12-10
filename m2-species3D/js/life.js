import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';
import { Gear } from './gear.js';

/**
 * 廢墟裡的「其他個體」。
 *
 * 有三種小史萊姆：
 *   1. wanderers —— 遠景固定徘徊的背景生物，只是讓廢墟看起來還活著。
 *   2. migrants  —— 從畫面左邊或右邊「跑進來」，橫越場地後再走出去。
 *                    主生物會獵捕牠們。
 *   3. offspring —— 主生物分裂時產生的新個體，先在附近亂晃，
 *                    過一陣子再自己離開。
 *
 * 每隻小史萊姆由多個部件組成（膠體外殼、內核、底部裙擺、光暈），
 * 讓牠們看起來像主生物的縮小同類，而不是單純的一顆球。
 */
export class BackgroundLife {
  constructor({ glowTexture, seed = 20261113 } = {}) {
    this.group = new THREE.Group();
    this.glowTexture = glowTexture;
    this.rand = makeRandom(seed);

    this.all = [];

    this.migrantTimer = 1.6;
    this.maxMigrants = 5;

    // 共用幾何體（省記憶體與建立成本）
    this.bodyGeo = new THREE.SphereGeometry(1, 20, 14);
    this.coreGeo = new THREE.SphereGeometry(1, 12, 10);
    this.skirtGeo = new THREE.CylinderGeometry(0.7, 1.15, 0.28, 18, 1, true);
    this.baseGeo = new THREE.CircleGeometry(1.05, 20);
    this.tentGeo = new THREE.SphereGeometry(1, 8, 6);

    this.glowMaterial = new THREE.SpriteMaterial({
      map: glowTexture ?? null,
      color: 0x39ffd8,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this._buildWanderers(8);
  }

  // ── 建立一隻小史萊姆 ─────────────────────────────────────────────
  _createMini(x, z, size, state) {
    const holder = new THREE.Group();
    const roll = this.rand();

    // 三種色系：青綠、琥珀、湖藍
    let bodyColor, emissive, coreColor, glowColor;
    if (roll > 0.66) {
      bodyColor = 0x6ed98f;
      emissive = 0x1a5a35;
      coreColor = 0xcfffe0;
      glowColor = 0x8dff9f;
    } else if (roll > 0.33) {
      bodyColor = 0x3fd3b3;
      emissive = 0x0e4d43;
      coreColor = 0xdffcff;
      glowColor = 0x39ffd8;
    } else {
      bodyColor = 0xf0a85a;
      emissive = 0x5a3310;
      coreColor = 0xfff0cc;
      glowColor = 0xffc66d;
    }

    const material = new THREE.MeshStandardMaterial({
      color: bodyColor,
      emissive,
      emissiveIntensity: 0.75,
      roughness: 0.16,
      metalness: 0.22,
      transparent: true,
      opacity: 0.92,
      flatShading: false,
    });

    // 主體：壓扁的膠體（同種、黏稠）
    const body = new THREE.Mesh(this.bodyGeo, material);
    body.scale.set(size * 1.32, size * 0.62, size * 1.18);
    body.position.y = size * 0.44;
    body.castShadow = false;
    body.receiveShadow = false;
    holder.add(body);

    // 內核：比較亮、在體內微微浮動
    const coreMat = new THREE.MeshStandardMaterial({
      color: coreColor,
      emissive: coreColor,
      emissiveIntensity: 1.0,
      roughness: 0.35,
      metalness: 0.0,
      transparent: true,
      opacity: 0.5,
    });
    const core = new THREE.Mesh(this.coreGeo, coreMat);
    core.scale.setScalar(size * 0.38);
    core.position.set(size * 0.08, size * 0.46, size * 0.05);
    holder.add(core);

    // 下緣裙擺：讓底部像攤開的黏液
    const skirtMat = new THREE.MeshStandardMaterial({
      color: bodyColor,
      emissive,
      emissiveIntensity: 0.4,
      roughness: 0.28,
      metalness: 0.08,
      transparent: true,
      opacity: 0.6,
      side: THREE.DoubleSide,
    });
    const skirt = new THREE.Mesh(this.skirtGeo, skirtMat);
    skirt.scale.set(size * 1.05, size, size * 1.05);
    skirt.position.y = size * 0.16;
    holder.add(skirt);

    // 貼地濕痕
    const baseMat = new THREE.MeshBasicMaterial({
      color: bodyColor,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    const base = new THREE.Mesh(this.baseGeo, baseMat);
    base.rotation.x = -Math.PI / 2;
    base.position.y = 0.012;
    base.scale.setScalar(size * 1.15);
    holder.add(base);

    const glowMat = this.glowMaterial.clone();
    glowMat.color.setHex(glowColor);
    const glow = new THREE.Sprite(glowMat);
    glow.scale.setScalar(size * 3.2);
    glow.position.y = size * 0.55;
    holder.add(glow);

    // 小小的高光點，增加「濕潤」細節
    const glint = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture ?? null,
        color: 0xffffff,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    glint.scale.setScalar(size * 0.55);
    glint.position.set(-size * 0.28, size * 0.72, size * 0.32);
    holder.add(glint);

    // 電力竄動/閃爍：體表偶爾亮起電弧光點
    const zap = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture ?? null,
        color: glowColor,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    zap.scale.setScalar(size * 0.9);
    zap.position.set(size * 0.25, size * 0.55, size * 0.2);
    holder.add(zap);

    // 體內齒輪（同種機械共生細節）
    const gears = [];
    const gearRig = new THREE.Group();
    gearRig.position.set(0, size * 0.42, 0);
    gearRig.scale.setScalar(size * 0.55);
    gearRig.rotation.set(-0.2, 0.15, 0.1);
    holder.add(gearRig);

    const gearDefs = [
      { x: -0.08, y: 0.0, r: 0.22, teeth: 6, spin: 2.6, color: 0xaab6c2 },
      { x: 0.12, y: 0.05, r: 0.16, teeth: 5, spin: -3.4, color: 0xd0d8e2, emissive: 0x102028 },
    ];
    for (const gd of gearDefs) {
      const gear = new Gear({
        radius: gd.r,
        teeth: gd.teeth,
        color: gd.color,
        spin: gd.spin,
        emissive: gd.emissive ?? 0x000000,
      });
      gear.mesh.position.set(gd.x, gd.y, 0.06);
      gearRig.add(gear.mesh);
      gears.push(gear);
    }

    holder.position.set(x, 0, z);
    this.group.add(holder);

    const item = {
      holder,
      body,
      core,
      skirt,
      base,
      glow,
      glint,
      zap,
      material,
      coreMat,
      skirtMat,
      baseMat,
      glowMat,
      glintMat: glint.material,
      zapMat: zap.material,
      gears,
      gearRig,
      size,
      state,
      stateTime: 0,
      claimed: false,
      dir: 1,
      speed: 1.2,
      phase: this.rand() * Math.PI * 2,
      life: 0,
      baseX: x,
      baseZ: z,
      rangeX: range(this.rand, 1.2, 3.2),
      collapseT: 0,
      hueRoll: roll,
      zapTimer: this.rand() * 1.5,
      zapLife: 1,
      compress: 0,
      attractTimer: 0,
      attractReturn: null,
      attractX: x,
      attractZ: z,
      orbitDist: 3,
    };

    this.all.push(item);
    return item;
  }

  // ── 遠景：固定徘徊的背景生物 ────────────────────────────────────
  _buildWanderers(count) {
    const rand = this.rand;
    for (let i = 0; i < count; i++) {
      const size = range(rand, 0.22, 0.46);
      const item = this._createMini(
        range(rand, -34, 34),
        range(rand, -30, -13),
        size,
        'wander'
      );
      item.speed = range(rand, 0.16, 0.4);
      item.baseX = item.holder.position.x;
      item.baseZ = item.holder.position.z;
      item.rangeX = range(rand, 1.4, 5.0);
    }
  }

  // ── 從左邊或右邊跑進場 ─────────────────────────────────────────
  spawnMigrant(fromLeft = this.rand() < 0.5) {
    const rand = this.rand;
    const size = range(rand, 0.36, 0.62);
    const z = range(rand, -17.5, 2.2);
    const x = fromLeft ? -27 : 27;

    const item = this._createMini(x, z, size, 'migrate');
    item.dir = fromLeft ? 1 : -1;
    item.speed = range(rand, 1.1, 2.0);
    item.phase = rand() * Math.PI * 2;

    return item;
  }

  // ── 主生物分裂出來的新個體 ─────────────────────────────────────
  spawnOffspring(position, size = 0.6) {
    const item = this._createMini(position.x, position.z, size, 'offspring');
    const rand = this.rand;
    item.dir = rand() < 0.5 ? -1 : 1;
    item.speed = range(rand, 0.55, 0.95);
    item.life = range(rand, 8, 14);
    item.phase = rand() * Math.PI * 2;

    // 出生時先「彈」一下
    item.body.scale.y = size * 1.9;
    return item;
  }

  /** 在指定位置生成一隻個體（滑鼠右鍵用） */
  spawnAt(x, z, size = 0.46 + this.rand() * 0.16) {
    const item = this._createMini(x, z, size, 'wander');
    item.baseX = x;
    item.baseZ = z;
    item.rangeX = range(this.rand, 1.0, 2.6);
    item.speed = range(this.rand, 0.18, 0.38);
    item.body.scale.y = size * 1.7;
    return item;
  }

  /**
   * 發波吸引：把周遭的小個體吸引過來，在主角周圍環繞聚集（不捕食）。
   * 原本的「wander」個體位置是由 baseX/baseZ 的正弦軌道硬算的，
   * 這裡會暫時切換成 attracted 狀態，才能真正被波動帶往主角身邊。
   */
  attractByWave(x, z, maxDist = 16.0, orbitDist = 3.0, dt = 0.016) {
    for (const item of this.all) {
      if (item.claimed) continue;
      const st = item.state;
      if (st !== 'migrate' && st !== 'offspring' && st !== 'wander' && st !== 'attracted') continue;
      if (st === 'offspring' && item.stateTime < 2.0) continue;

      const p = item.holder.position;
      const dx = x - p.x;
      const dz = z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > maxDist || d < 0.001) continue;

      if (st !== 'attracted') {
        item.attractReturn = st;
        item.state = 'attracted';
        item.stateTime = 0;
      }
      item.attractTimer = 0.55;
      item.attractX = x;
      item.attractZ = z;
      item.orbitDist = orbitDist;

      if (d > orbitDist) {
        // 被波動吸引，快步向發波者靠近
        const pull = (1.8 + (1 - d / maxDist) * 1.5) * dt;
        p.x += (dx / d) * pull;
        p.z += (dz / d) * pull;
        item.dir = dx >= 0 ? 1 : -1;
      } else {
        // 抵達聚集圈後，沿切線緩慢繞圈並保持在周圍聆聽波動
        const tx = -dz / d;
        const tz = dx / d;
        const orbitSpd = 1.15 * dt;
        p.x += tx * orbitSpd;
        p.z += tz * orbitSpd;
        item.dir = tx >= 0 ? 1 : -1;
      }
    }
  }

  // ── 給主生物查詢：附近可獵捕的個體 ─────────────────────────────
  findHuntable(position, maxDist = 12) {
    let best = null;
    let bestDist = maxDist;

    for (const item of this.all) {
      if (item.claimed) continue;
      if (item.state !== 'migrate' && item.state !== 'offspring') continue;
      // 剛分裂出來的寶寶先給牠一點時間跑開
      if (item.state === 'offspring' && item.stateTime < 5) continue;

      const p = item.holder.position;
      const d = Math.hypot(p.x - position.x, p.z - position.z);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    return best;
  }

  claim(prey) {
    if (!prey) return;
    prey.claimed = true;
    prey.state = 'caught';
    prey.stateTime = 0;
  }

  release(prey) {
    if (!prey) return;
    prey.claimed = false;
    if (prey.state === 'caught') {
      prey.state = 'migrate';
      prey.dir = prey.holder.position.x < 0 ? -1 : 1;
      prey.speed = 1.4;
    }
  }

  /** 被光束牽引：把獵物慢慢拖向某個點 */
  dragTo(prey, x, z, k) {
    if (!prey) return;
    const p = prey.holder.position;
    p.x += (x - p.x) * k;
    p.z += (z - p.z) * k;
  }

  /** 電擊命中：破裂爆開或扁掉、淡出，然後從場景移除 */
  collapse(prey, opts = {}) {
    if (!prey) return;
    prey.claimed = false;
    prey.state = 'collapse';
    prey.collapseT = 0;
    prey.explode = !!opts.explode;
  }

  /** 獵捕壓制：被擠壓成扁平狀（0~1） */
  setCompress(prey, amount) {
    if (!prey) return;
    prey.compress = THREE.MathUtils.clamp(amount, 0, 1);
  }

  _remove(index) {
    const item = this.all[index];
    this.group.remove(item.holder);
    item.material.dispose();
    item.coreMat.dispose();
    item.skirtMat.dispose();
    item.baseMat.dispose();
    item.glowMat.dispose();
    item.glintMat.dispose();
    item.zapMat.dispose();
    this.all.splice(index, 1);
  }

  update(dt, time) {
    // ── 定時讓新的個體從左右兩側進場 ─────────────────────────────
    this.migrantTimer -= dt;
    let migrating = 0;
    for (const m of this.all) if (m.state === 'migrate') migrating++;

    if (this.migrantTimer <= 0 && migrating < this.maxMigrants) {
      this.spawnMigrant();
      this.migrantTimer = range(this.rand, 2.0, 4.2);
    }

    for (let i = this.all.length - 1; i >= 0; i--) {
      const m = this.all[i];
      m.stateTime += dt;

      const p = m.holder.position;
      const size = m.size;

      const animateParts = (sx, sy, sz, bob, lean = 0, glow = 0.35) => {
        m.body.scale.set(size * sx, size * sy, size * sz);
        m.body.position.y = bob;
        m.skirt.scale.set(size * (0.95 + (sx - 1.32) * 0.4), size * 0.95, size * (0.95 + (sz - 1.18) * 0.4));
        m.skirt.position.y = bob * 0.38;
        m.base.scale.setScalar(size * (1.0 + (sx - 1.32) * 0.5));
        m.core.position.set(
          Math.sin(time * 2.2 + m.phase) * size * 0.08,
          bob + size * (0.02 + sy * 0.08),
          Math.cos(time * 1.7 + m.phase) * size * 0.06
        );
        const corePulse = 0.34 + Math.sin(time * 3.4 + m.phase) * 0.04;
        m.core.scale.setScalar(size * corePulse);
        m.glowMat.opacity = glow;
        m.glow.position.y = bob + size * 0.12;
        m.glint.position.set(-size * 0.24, bob + size * 0.28, size * 0.28);
        m.glint.material.opacity = 0.22 + glow * 0.25;
        m.holder.rotation.y = lean;

        // 體內齒輪轉動
        if (m.gearRig) m.gearRig.rotation.y += dt * 0.6;
        if (m.gears) for (const g of m.gears) g.update(dt, 1.0);

        // 電力竄動與閃爍
        m.zapTimer -= dt;
        if (m.zapLife < 1) m.zapLife += dt / 0.12;
        if (m.zapTimer <= 0 && m.zapLife >= 1) {
          m.zapTimer = 0.6 + Math.random() * 1.8;
          m.zapLife = 0;
          const a = Math.random() * Math.PI * 2;
          m.zap.position.set(Math.cos(a) * size * 0.45, bob + size * 0.2, Math.sin(a) * size * 0.45);
          m.zap.scale.setScalar(size * (0.6 + Math.random() * 0.6));
        }
        m.zap.material.opacity = Math.sin(Math.min(1, m.zapLife) * Math.PI) * 0.95;
      };

      if (m.state === 'attracted') {
        // 被主角的共振波吸住：一邊跳一邊往發波者靠近，離開後回到原本行為
        m.attractTimer -= dt;
        const t = time * 4.6 + m.phase;
        const hop = Math.abs(Math.sin(t));
        const dx = m.attractX - p.x;
        const dz = m.attractZ - p.z;
        const face = Math.abs(dx) + Math.abs(dz) > 0.01 ? Math.atan2(dx, dz) : m.holder.rotation.y;
        animateParts(
          1.34 - hop * 0.08,
          0.54 + hop * 0.26,
          1.14,
          size * 0.42 + hop * size * 0.12,
          THREE.MathUtils.lerp(m.holder.rotation.y, face, 0.18),
          0.34 + hop * 0.2
        );

        if (m.attractTimer <= 0) {
          if (m.attractReturn === 'wander') {
            m.state = 'wander';
            m.baseX = p.x;
            m.baseZ = p.z;
            m.rangeX = range(this.rand, 1.0, 2.6);
            m.stateTime = 0;
          } else {
            m.state = 'migrate';
            m.dir = p.x < 0 ? -1 : 1;
            m.speed = range(this.rand, 1.0, 1.8);
            m.stateTime = 0;
          }
        }
      } else if (m.state === 'wander') {
        const t = time * m.speed + m.phase;
        p.x = m.baseX + Math.sin(t) * m.rangeX;
        p.z = m.baseZ + Math.cos(t * 0.7) * 1.1;
        const pulse = Math.abs(Math.sin(t * 1.7));
        animateParts(
          1.36 - pulse * 0.10,
          0.54 + pulse * 0.18,
          1.18 - pulse * 0.06,
          size * 0.42 + pulse * size * 0.1,
          Math.cos(t) * 0.55,
          0.24 + pulse * 0.18
        );
      } else if (m.state === 'migrate') {
        p.x += m.dir * m.speed * dt;
        p.z += Math.sin(time * 1.1 + m.phase) * 0.28 * dt;

        const hop = Math.abs(Math.sin(time * 3.4 + m.phase));
        animateParts(
          1.42 * (1.04 - hop * 0.08),
          0.50 + hop * 0.28,
          1.14,
          size * 0.36 + hop * size * 0.16,
          m.dir * 0.32 + Math.sin(time * 2.1 + m.phase) * 0.06,
          0.32 + hop * 0.22
        );

        if (p.x > 28.5 || p.x < -28.5) this._remove(i);
      } else if (m.state === 'offspring') {
        const wob = time * m.speed + m.phase;
        p.x += Math.cos(wob * 0.7) * m.speed * dt;
        p.z += Math.sin(wob * 0.55) * m.speed * dt * 0.8;

        const hop = Math.abs(Math.sin(wob * 4.2));
        animateParts(
          1.34 * (1.08 - hop * 0.10),
          0.56 + hop * 0.24,
          1.12,
          size * 0.38 + hop * size * 0.12,
          Math.cos(wob * 0.7) * 0.7,
          0.28 + hop * 0.16
        );

        if (m.stateTime > m.life) {
          m.state = 'migrate';
          m.dir = p.x < 0 ? -1 : 1;
          m.speed = 1.35;
        }
      } else if (m.state === 'caught') {
        const jitter = Math.sin(time * 46 + m.phase) * 0.018;
        p.x += jitter;
        p.z += Math.cos(time * 39 + m.phase) * 0.018;

        const c = m.compress || 0;
        // 被吸引/托拽時拉長顫抖；被壓扁時往四周攤開變薄
        const pull = Math.min(1, m.stateTime / 0.6);
        const sx = 1.22 - pull * 0.18 + c * 1.25;
        const sy = 0.62 + pull * 0.55 - c * 0.42;
        const sz = 1.06 - pull * 0.14 + c * 1.05;
        const bob = size * 0.44 + pull * size * 0.18 - c * size * 0.18;
        animateParts(
          sx,
          Math.max(0.12, sy),
          sz,
          bob,
          m.holder.rotation.y + dt * (2.2 + c * 1.5),
          0.55 + Math.sin(time * 12) * 0.12
        );
        m.coreMat.emissiveIntensity = 1.4 + Math.sin(time * 18) * 0.25 + c * 0.6;
      } else if (m.state === 'collapse') {
        m.collapseT += dt;
        const dur = m.explode ? 0.45 : 0.9;
        const t = Math.min(1, m.collapseT / dur);

        if (m.explode) {
          // 破裂爆開：瞬間炸散、碎片感（快速膨脹後消失）
          const pop = Math.sin(Math.min(1, t * 1.4) * Math.PI);
          const sx = 1.25 + pop * 2.8 + t * 0.8;
          const sy = 0.55 + pop * 0.9 - t * 0.5;
          const sz = 1.1 + pop * 2.4 + t * 0.7;
          animateParts(sx, sy, sz, size * (0.4 + pop * 0.25 - t * 0.2), m.holder.rotation.y + t * 8, 0.7 * (1 - t));
          m.holder.position.y = pop * 0.25;
          const a = Math.max(0, 1 - t * 1.15);
          m.material.opacity = 0.9 * a;
          m.coreMat.opacity = 0.7 * a;
          m.skirtMat.opacity = 0.4 * a;
          m.baseMat.opacity = 0.12 * a;
          m.glint.material.opacity = 0.5 * a;
        } else {
          // 像被踩扁一樣：高度塌掉、往四周攤開
          animateParts(
            1.35 + t * 1.6,
            0.60 - t * 0.52,
            1.15 + t * 1.4,
            size * 0.42 * (1 - t * 0.8),
            m.holder.rotation.y,
            0.45 * (1 - t)
          );
          const a = 1 - t * t;
          m.material.opacity = 0.9 * a;
          m.coreMat.opacity = 0.55 * a;
          m.skirtMat.opacity = 0.55 * a;
          m.baseMat.opacity = 0.18 * a;
          m.glint.material.opacity = 0.3 * a;
        }

        if (t >= 1) this._remove(i);
      }
    }
  }
}
