import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';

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
 * 這個類別同時是「獵物的管理員」：creature.js 會來問
 * 「附近有沒有可以抓的？」，抓住之後再呼叫 claim / dragTo / collapse。
 *
 * 所有小史萊姆都用同一顆幾何體，只有材質是各自複製的
 * （因為被電擊扁掉時要做透明度淡出，不能共用材質）。
 */
export class BackgroundLife {
  constructor({ glowTexture, seed = 20261113 } = {}) {
    this.group = new THREE.Group();
    this.glowTexture = glowTexture;
    this.rand = makeRandom(seed);

    // 所有小史萊姆都在這個陣列裡；每隻都有一個 state
    this.all = [];

    this.migrantTimer = 1.6;
    this.maxMigrants = 4;

    this.miniGeometry = new THREE.SphereGeometry(1, 14, 10);

    this.bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0x2f7d63,
      emissive: 0x0f5f4c,
      emissiveIntensity: 0.9,
      roughness: 0.28,
      metalness: 0.18,
      transparent: true,
      opacity: 0.94,
      flatShading: true,
    });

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

    const material = this.bodyMaterial.clone();
    const roll = this.rand();
    material.color.setHex(roll > 0.66 ? 0x3d7a52 : roll > 0.33 ? 0x2f7d63 : 0x276f6c);

    const body = new THREE.Mesh(this.miniGeometry, material);
    body.scale.set(size * 1.35, size * 0.6, size * 1.15);
    body.position.y = size * 0.42;
    body.castShadow = false;
    body.receiveShadow = false;
    holder.add(body);

    const glowMat = this.glowMaterial.clone();
    glowMat.color.setHex(roll > 0.66 ? 0x8dff9f : 0x39ffd8);
    const glow = new THREE.Sprite(glowMat);
    glow.scale.setScalar(size * 3.4);
    glow.position.y = size * 0.5;
    holder.add(glow);

    holder.position.set(x, 0, z);
    this.group.add(holder);

    const item = {
      holder,
      body,
      glow,
      material,
      glowMat,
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

  /** 電擊命中：整隻扁掉、淡出，然後從場景移除 */
  collapse(prey) {
    if (!prey) return;
    prey.claimed = false;
    prey.state = 'collapse';
    prey.collapseT = 0;
  }

  _remove(index) {
    const item = this.all[index];
    this.group.remove(item.holder);
    item.material.dispose();
    item.glowMat.dispose();
    this.all.splice(index, 1);
  }

  update(dt, time) {
    // ── 定時讓新的個體從左右兩側進場 ─────────────────────────────
    this.migrantTimer -= dt;
    let migrating = 0;
    for (const m of this.all) if (m.state === 'migrate') migrating++;

    if (this.migrantTimer <= 0 && migrating < this.maxMigrants) {
      this.spawnMigrant();
      this.migrantTimer = range(this.rand, 2.4, 5.0);
    }

    for (let i = this.all.length - 1; i >= 0; i--) {
      const m = this.all[i];
      m.stateTime += dt;

      const p = m.holder.position;
      const size = m.size;

      if (m.state === 'wander') {
        const t = time * m.speed + m.phase;
        p.x = m.baseX + Math.sin(t) * m.rangeX;
        p.z = m.baseZ + Math.cos(t * 0.7) * 1.1;

        const pulse = Math.abs(Math.sin(t * 1.7));
        m.body.scale.set(size * (1.35 - pulse * 0.12), size * (0.52 + pulse * 0.2), size * 1.15);
        m.body.position.y = size * 0.4 + pulse * size * 0.1;
        m.holder.rotation.y = Math.cos(t) * 0.6;
        m.glowMat.opacity = 0.22 + pulse * 0.18;
      } else if (m.state === 'migrate') {
        p.x += m.dir * m.speed * dt;
        p.z += Math.sin(time * 1.1 + m.phase) * 0.28 * dt;

        const hop = Math.abs(Math.sin(time * 3.4 + m.phase));
        const lean = m.dir * 0.35;
        m.holder.rotation.y = lean;
        m.body.scale.set(
          size * 1.4 * (1.05 - hop * 0.1),
          size * (0.48 + hop * 0.3),
          size * 1.12
        );
        m.body.position.y = size * 0.34 + hop * size * 0.16;
        m.glowMat.opacity = 0.3 + hop * 0.22;

        if (p.x > 28.5 || p.x < -28.5) this._remove(i);
      } else if (m.state === 'offspring') {
        // 在出生點附近晃，偶爾彈一下
        const wob = time * m.speed + m.phase;
        p.x += Math.cos(wob * 0.7) * m.speed * dt;
        p.z += Math.sin(wob * 0.55) * m.speed * dt * 0.8;

        const hop = Math.abs(Math.sin(wob * 4.2));
        m.body.scale.set(
          size * 1.3 * (1.1 - hop * 0.12),
          size * (0.55 + hop * 0.26),
          size * 1.1
        );
        m.body.position.y = size * 0.36 + hop * size * 0.12;
        m.holder.rotation.y = Math.cos(wob * 0.7) * 0.7;
        m.glowMat.opacity = 0.26 + hop * 0.16;

        if (m.stateTime > m.life) {
          m.state = 'migrate';
          m.dir = p.x < 0 ? -1 : 1;
          m.speed = 1.35;
        }
      } else if (m.state === 'caught') {
        // 被光罩扣住：原地抖、身體被往上拉長
        const jitter = Math.sin(time * 46 + m.phase) * 0.018;
        p.x += jitter;
        p.z += Math.cos(time * 39 + m.phase) * 0.018;

        const pull = Math.min(1, m.stateTime / 0.6);
        m.body.scale.set(
          size * (1.2 - pull * 0.25),
          size * (0.6 + pull * 0.75),
          size * (1.05 - pull * 0.2)
        );
        m.body.position.y = size * 0.42 + pull * size * 0.3;
        m.glowMat.opacity = 0.55 + Math.sin(time * 12) * 0.12;
        m.holder.rotation.y += dt * 2.2;
      } else if (m.state === 'collapse') {
        m.collapseT += dt;
        const t = Math.min(1, m.collapseT / 0.9);

        // 像被踩扁一樣：高度塌掉、往四周攤開
        m.body.scale.set(
          size * (1.35 + t * 1.6),
          size * (0.6 - t * 0.52),
          size * (1.15 + t * 1.4)
        );
        m.body.position.y = size * 0.42 * (1 - t * 0.8);
        m.material.opacity = 0.92 * (1 - t * t);
        m.glowMat.opacity = 0.45 * (1 - t);

        if (t >= 1) this._remove(i);
      }
    }
  }
}
