import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';
import { Gear } from './gear.js';
import {
  createSlimeBody,
  createSlimePool,
  createSlimeSkirt,
} from './slime.js';

const BODY_RADIUS = 1.18;

const markShared = (geometry) => {
  geometry.userData.shared = true;
  return geometry;
};

/**
 * 廢墟裡的「其他個體」—— 和主角同一物種，只是構造比較簡單。
 *
 * 有三種小史萊姆：
 *   1. wanderers —— 遠景固定徘徊的背景生物，只是讓廢墟看起來還活著。
 *   2. migrants  —— 從畫面左邊或右邊「跑進來」，橫越場地後再走出去。
 *                    主生物會獵捕牠們。
 *   3. offspring —— 主生物分裂時產生的新個體，先在附近亂晃，
 *                    過一陣子再自己離開。
 *
 * 每一隻都沿用主角的「水母膠質軀體 + 裙擺薄膜 + 體內咬合齒輪 +
 * 兩顆腺體與一顆核心 + 黏液灘」：同一套材質與 shader，只是少了
 * 主角的電路板、護環、活塞、蒸汽機等複雜器官。
 */
export class BackgroundLife {
  constructor({ glowTexture, seed = 20261113 } = {}) {
    this.group = new THREE.Group();
    this.glowTexture = glowTexture;
    this.rand = makeRandom(seed);

    this.all = [];
    // 其他個體的聲音回呼（main.js 接到 CreatureSound.lifeVoice）；讓背景小生物也發出長笛般的呼喚
    this.onVoice = null;

    // 場上獵物減量：徘徊者 3 隻、同時最多 2 隻過境，生成間隔也拉長
    this.migrantTimer = 2.8;
    this.maxMigrants = 2;

    // 共用幾何與材質（每隻小個體共用，不重複建立）
    this.coreGeo = markShared(new THREE.SphereGeometry(0.14, 12, 10));
    this.orbGeo = markShared(new THREE.SphereGeometry(0.095, 10, 8));
    this.shaftGeo = markShared(new THREE.CylinderGeometry(0.03, 0.03, 0.68, 8));
    this.shadowGeo = markShared(new THREE.PlaneGeometry(1, 1));
    this.deathShardGeo = markShared(new THREE.DodecahedronGeometry(0.12, 0));
    this.gooGeo = markShared(new THREE.SphereGeometry(0.12, 8, 6));
    this.flashGeo = markShared(new THREE.SphereGeometry(1, 16, 12));
    this.deathRingGeo = markShared(new THREE.RingGeometry(0.82, 1.0, 48));

    this.shadowMat = new THREE.MeshBasicMaterial({
      map: glowTexture ?? null,
      color: 0x050a12,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    this.shadowMat.userData.shared = true;

    this.shaftMat = new THREE.MeshPhysicalMaterial({
      color: 0x333a3f,
      metalness: 0.95,
      roughness: 0.26,
      clearcoat: 0.5,
      clearcoatRoughness: 0.2,
    });
    this.shaftMat.userData.shared = true;

    this.deathShardMaterial = new THREE.MeshStandardMaterial({
      color: 0x252a2b,
      metalness: 0.78,
      roughness: 0.36,
    });

    // 爆開後留在地上的黏液攤：每片有自己的材質才能獨立淡出。
    this.splats = [];
    const splatGeo = new THREE.CircleGeometry(1, 22);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x2f7a66,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(splatGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.024;
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.splats.push({ mesh, life: 1, duration: 1 });
    }
    this.splatCursor = 0;

    this._buildWanderers(3);
  }

  // ── 建立一隻小史萊姆（同物種、低複雜度） ───────────────────────────
  _createMini(x, z, size, state) {
    const holder = new THREE.Group();

    // rig 以「主角比例 1.0」製作，再整體縮放成小個體
    const rig = new THREE.Group();
    rig.scale.setScalar(size);
    holder.add(rig);

    const bodyHolder = new THREE.Group();
    bodyHolder.position.y = 0.68;
    rig.add(bodyHolder);

    // 同款水母膠質軀體（和主角共用 shader，只是沒有複雜器官）
    const body = createSlimeBody({ radius: BODY_RADIUS });
    bodyHolder.add(body.mesh);

    // 同款裙擺薄膜
    const skirt = createSlimeSkirt({ topRadius: 0.82, bottomRadius: 1.52, height: 0.74 });
    skirt.mesh.position.y = -0.34;
    bodyHolder.add(skirt.mesh);

    // 體內齒輪：同一套咬合構造，數量減少（2 顆主輪 + 1 顆琥珀小輪）
    const gearRig = new THREE.Group();
    gearRig.rotation.set(-0.22, 0.18, 0.08);
    bodyHolder.add(gearRig);
    const gears = [];
    const gearDefs = [
      { x: -0.46, y: -0.06, r: 0.40, teeth: 10, spin: 2.4, color: 0x77828a, z: -0.04 },
      { x: 0.26, y: -0.08, r: 0.27, teeth: 7, spin: -3.6, color: 0x9ba4a8, z: 0.02 },
      { x: -0.46, y: 0.46, r: 0.20, teeth: 6, spin: -4.4, color: 0x9a6228, z: 0.04, emissive: 0x241000 },
    ];
    for (const gd of gearDefs) {
      const gear = new Gear({
        radius: gd.r,
        teeth: gd.teeth,
        color: gd.color,
        spin: gd.spin,
        emissive: gd.emissive ?? 0x000000,
      });
      gear.mesh.position.set(gd.x, gd.y, gd.z);
      gearRig.add(gear.mesh);
      gears.push(gear);
    }
    const driveShaft = new THREE.Mesh(this.shaftGeo, this.shaftMat);
    driveShaft.rotation.x = Math.PI / 2;
    driveShaft.position.set(-0.16, 0.02, -0.16);
    gearRig.add(driveShaft);

    // 體內核心（暖橘色心跳）與兩顆螢光腺體（青 / 琥珀）
    const core = new THREE.Mesh(
      this.coreGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffb04a,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    core.position.set(-0.05, -0.02, 0.1);
    core.renderOrder = 4;
    bodyHolder.add(core);

    const glands = [];
    const glandDefs = [
      { x: 0.30, y: 0.10, z: 0.24, color: 0x25ffd8, halo: 1.25, phase: 0 },
      { x: -0.32, y: -0.02, z: 0.18, color: 0xff9a2e, halo: 1.1, phase: 2.1 },
    ];
    for (const gd of glandDefs) {
      const orb = new THREE.Mesh(
        this.orbGeo,
        new THREE.MeshBasicMaterial({
          color: gd.color,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      orb.position.set(gd.x, gd.y, gd.z);
      orb.renderOrder = 4;
      bodyHolder.add(orb);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTexture ?? null,
          color: gd.color,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
        })
      );
      halo.position.copy(orb.position);
      halo.scale.setScalar(gd.halo);
      halo.renderOrder = 6;
      bodyHolder.add(halo);
      glands.push({ orb, halo, base: gd.halo, phase: gd.phase });
    }

    // 貼地黏液灘（同款 shader）與接觸陰影
    const pool = createSlimePool({ radius: 3.2 });
    pool.mesh.scale.setScalar(size * 0.86);
    pool.mesh.position.y = 0.012 + this.all.length * 0.0002;
    holder.add(pool.mesh);

    const shadow = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.006;
    shadow.scale.setScalar(4.1 * size);
    shadow.renderOrder = 1;
    holder.add(shadow);

    holder.position.set(x, 0, z);
    this.group.add(holder);

    const item = {
      holder,
      rig,
      bodyHolder,
      body,
      skirt,
      gearRig,
      gears,
      core,
      glands,
      pool,
      shadow,
      size,
      // 覓食／吸食能量成長：size 是實際體型（狩獵、接班都會用到），renderSize 只做平滑視覺
      baseSize: size,
      maxSize: size * range(this.rand, 1.7, 2.05),
      renderSize: size,
      forageTimer: range(this.rand, 2.2, 6.5),
      forageGlow: 0,
      voiceTimer: range(this.rand, 3.0, 10.0),
      state,
      stateTime: 0,
      claimed: false,
      dir: 1,
      speed: 1.2,
      phase: this.rand() * Math.PI * 2,
      walk: 0.3,
      gearSpeed: 0.9,
      life: 0,
      baseX: x,
      baseZ: z,
      rangeX: range(this.rand, 1.2, 3.2),
      collapseT: 0,
      compress: 0,
      attractTimer: 0,
      attractReturn: null,
      attractX: x,
      attractZ: z,
      orbitDist: 3,
      deathFragments: [],
      deathFlash: null,
      deathRing: null,
      deathBurst: false,
    };

    this.all.push(item);
    return item;
  }

  // ── 遠景：固定徘徊的背景生物 ────────────────────────────────────
  _buildWanderers(count) {
    const rand = this.rand;
    for (let i = 0; i < count; i++) {
      const size = range(rand, 0.36, 0.54);
      const item = this._createMini(
        range(rand, -32, 32),
        range(rand, -30, -13),
        size,
        'wander'
      );
      item.speed = range(rand, 0.16, 0.34);
      item.baseX = item.holder.position.x;
      item.baseZ = item.holder.position.z;
      item.rangeX = range(rand, 1.4, 4.6);
    }
  }

  // ── 從左邊或右邊跑進場 ─────────────────────────────────────────
  spawnMigrant(fromLeft = this.rand() < 0.5) {
    const rand = this.rand;
    const size = range(rand, 0.56, 0.72);
    const z = range(rand, -16.5, 1.8);
    const x = fromLeft ? -27 : 27;

    const item = this._createMini(x, z, size, 'migrate');
    item.dir = fromLeft ? 1 : -1;
    item.speed = range(rand, 1.05, 1.75);
    item.phase = rand() * Math.PI * 2;

    return item;
  }

  // ── 主生物繁殖出來的新個體 ─────────────────────────────────────
  // 先在零件球的位置（空中）成形，接著一邊往外飄離母體、一邊慢慢降到地面。
  // 命名保留 spawnOffspring，供 creature.js 在 birth 階段呼叫。
  spawnOffspring(position, size = 0.62, opts = {}) {
    const item = this._createMini(position.x, position.z, size, 'descend');
    const rand = this.rand;

    // 以母體位置為基準，決定往哪個方向離開
    const away = opts.awayFrom ?? position;
    let dx = position.x - away.x;
    let dz = position.z - away.z;
    let len = Math.hypot(dx, dz);
    if (len < 0.05) {
      const a = rand() * Math.PI * 2;
      dx = Math.cos(a);
      dz = Math.sin(a);
      len = 1;
    }
    dx /= len;
    dz /= len;

    // 往外飄遠一點（3.2～4.6 公尺），再加一點側向偏移，不要直線後退
    const dist = range(rand, 3.2, 4.6);
    const side = (rand() < 0.5 ? -1 : 1) * range(rand, 0.6, 1.8);
    const tx = THREE.MathUtils.clamp(position.x + dx * dist - dz * side, -23, 23);
    const tz = THREE.MathUtils.clamp(position.z + dz * dist + dx * side, -19, 2.4);

    const y0 = opts.y ?? 1.85;
    item.holder.position.set(position.x, y0, position.z);
    item.descend = {
      t: 0,
      dur: range(rand, 2.7, 3.6),
      x0: position.x,
      z0: position.z,
      x1: tx,
      z1: tz,
      y0,
    };
    item.dir = dx >= 0 ? 1 : -1;
    item.speed = range(rand, 0.55, 0.95);
    item.life = range(rand, 8, 14);
    item.phase = rand() * Math.PI * 2;
    return item;
  }

  /** 在指定位置生成一隻個體（滑鼠右鍵用） */
  spawnAt(x, z, size = 0.56 + this.rand() * 0.16) {
    const item = this._createMini(x, z, size, 'wander');
    item.baseX = x;
    item.baseZ = z;
    item.rangeX = range(this.rand, 1.0, 2.4);
    item.speed = range(this.rand, 0.18, 0.36);
    return item;
  }

  /**
   * 主體死亡後接班：挑一隻距離最近、可自由活動的小個體（過境／新生／徘徊），
   * 把它從場景移除並回傳位置與體型，讓主控物件接手成為新的主體。
   * 找不到就回傳 null，由 creature 自己生成新的主體。
   */
  takeoverNear(x, z, maxDist = 24) {
    let bestIndex = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.all.length; i++) {
      const item = this.all[i];
      if (item.claimed) continue;
      const st = item.state;
      if (st !== 'wander' && st !== 'migrate' && st !== 'offspring') continue;
      if (st === 'offspring' && item.stateTime < 0.8) continue;
      const p = item.holder.position;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d > maxDist) continue;
      // 背景徘徊者位在深處（鏡頭不會跟著 Z 移動），只在牠剛好逛到前景時才接班，
      // 免得主體換到鏡頭照不到、小小一隻的遠處；否則交給 _succession 在附近生成新主體。
      if (st === 'wander' && (p.z < -6 || d > 12)) continue;
      // 優先選前景可獵捕的小個體；背景徘徊者距離較遠時才輪到牠
      const score = d + (st === 'wander' ? 10 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) return null;
    const item = this.all[bestIndex];
    const result = {
      x: item.holder.position.x,
      z: item.holder.position.z,
      size: item.size,
      state: item.state,
    };
    this._remove(bestIndex);
    return result;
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
      prey.rig.scale.setScalar(prey.size);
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
    if (prey.explode) {
      prey.deathFragments = [];
      prey.deathBurst = false;
      // 死亡分成三段：攤平成黏液 → 往內擠壓蓄力 → 爆開。
      // 碎片先建好但隱藏，等真正爆開那一刻才放出去，才不會一死就散光。
      const count = 24;
      for (let i = 0; i < count; i++) {
        const isGoo = i < 16;
        let material;
        if (isGoo) {
          material = new THREE.MeshStandardMaterial({
            color: i % 3 === 0 ? 0x164a46 : 0x0d1b1e,
            emissive: i % 2 === 0 ? 0x10685c : 0x5c2b0a,
            emissiveIntensity: 0.85,
            roughness: 0.24,
            metalness: 0.18,
            transparent: true,
            opacity: 1,
          });
        } else {
          material = this.deathShardMaterial.clone();
          material.transparent = true;
        }
        const fragment = new THREE.Mesh(isGoo ? this.gooGeo : this.deathShardGeo, material);
        const a = (i / count) * Math.PI * 2 + this.rand() * 0.5;
        const speed = 2.2 + this.rand() * 3.6;
        fragment.userData.velocity = new THREE.Vector3(
          Math.cos(a) * speed,
          0.6 + this.rand() * 2.4,
          Math.sin(a) * speed
        );
        fragment.position.set(
          Math.cos(a) * 0.16,
          prey.size * (0.35 + this.rand() * 0.35),
          Math.sin(a) * 0.16
        );
        const s = (isGoo ? 0.8 : 0.6) + this.rand() * 1.5;
        fragment.scale.set(s * (0.7 + this.rand() * 0.6), s * (isGoo ? 0.55 : 0.9), s);
        fragment.visible = false;
        prey.holder.add(fragment);
        prey.deathFragments.push(fragment);
      }

      // 爆閃球：一瞬間把整隻獵物蓋成白光，接著迅速退成外圈
      const flash = new THREE.Mesh(
        this.flashGeo,
        new THREE.MeshBasicMaterial({
          color: 0xf2ffff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      flash.position.y = 0.36 * prey.size;
      flash.renderOrder = 9;
      flash.visible = false;
      prey.holder.add(flash);
      prey.deathFlash = flash;

      // 貼地衝擊環：擠壓時先往內收，爆開後再往外擴散
      const ring = new THREE.Mesh(
        this.deathRingGeo,
        new THREE.MeshBasicMaterial({
          color: 0x9dfff0,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.045;
      ring.renderOrder = 8;
      ring.visible = false;
      prey.holder.add(ring);
      prey.deathRing = ring;
    }
  }

  /** 獵捕壓制：被擠壓成扁平狀（0~1） */
  setCompress(prey, amount) {
    if (!prey) return;
    prey.compress = THREE.MathUtils.clamp(amount, 0, 1);
  }

  /** 在地面留下一片黏液攤，慢慢乾掉淡出。 */
  splat(x, z, size, color) {
    const item = this.splats[this.splatCursor];
    this.splatCursor = (this.splatCursor + 1) % this.splats.length;
    item.mesh.position.set(x, 0.024, z);
    item.mesh.rotation.z = Math.random() * Math.PI * 2;
    item.mesh.scale.setScalar(size * (0.9 + Math.random() * 0.4));
    item.mesh.material.color.setHex(color);
    item.mesh.material.opacity = 0.62;
    item.mesh.visible = true;
    item.life = 0;
    item.duration = 2.4 + Math.random() * 1.2;
  }

  /**
   * 背景個體也會自己「覓食／吸食能量」慢慢長大：
   *   - 平時慢慢吸收環境能量，每幾秒長大一點，上限約為出生體型的 1.7～2 倍。
   *   - 靠近地上的黏液灘（splat）時吸收更快，還會讓黏液灘稍微消耗、早點乾掉。
   *   - 成長時身體會亮一下、鼓一下，像吸了一口能量。
   * 另外計時發出悠長的長笛呼喚（this.onVoice）。
   */
  _updateForaging(m, dt) {
    if (m.size < m.maxSize - 0.0005) {
      m.forageTimer -= dt;
      const p = m.holder.position;
      let nearSplat = null;
      for (let i = 0; i < this.splats.length; i++) {
        const s = this.splats[i];
        if (!s.mesh.visible || s.life >= s.duration) continue;
        const dx = p.x - s.mesh.position.x;
        const dz = p.z - s.mesh.position.z;
        const reach = 1.25 + m.size * 1.15 + (s.mesh.scale.x || 0.004) * 0.35;
        if (dx * dx + dz * dz < reach * reach) {
          nearSplat = s;
          break;
        }
      }
      if (nearSplat) m.forageTimer -= dt * 1.25; // 在黏液灘旁邊吸食更快
      if (m.forageTimer <= 0) {
        m.forageTimer = nearSplat ? 1.7 + this.rand() * 1.3 : 4.4 + this.rand() * 3.4;
        const gain = nearSplat ? 0.034 + this.rand() * 0.022 : 0.014 + this.rand() * 0.012;
        const relative = m.size / Math.max(0.001, m.baseSize);
        m.size = Math.min(m.maxSize, m.size + gain * (0.7 + 0.3 * Math.min(2, relative)));
        m.forageGlow = 1;
        if (nearSplat) nearSplat.life = Math.min(nearSplat.duration, nearSplat.life + 0.16);
      }
    }

    if (!this.onVoice) return;
    m.voiceTimer -= dt;
    if (m.voiceTimer <= 0) {
      m.voiceTimer = 7 + this.rand() * 9;
      if (!m.claimed && m.state !== 'caught' && m.state !== 'collapse') {
        // 越小隻、音高越高；看起來像一群會在廢墟裡唱歌的小生物
        const pitch = 1 + (0.78 - Math.min(0.78, m.size)) * 0.55;
        this.onVoice({
          pitch,
          pan: THREE.MathUtils.clamp(m.holder.position.x / 22, -0.85, 0.85),
          size: m.size,
        });
      }
    }
  }

  _remove(index) {
    const item = this.all[index];
    this.group.remove(item.holder);
    item.holder.traverse((object) => {
      if (object.isMesh && object.geometry && !object.geometry.userData.shared) {
        object.geometry.dispose();
      }
      if ((object.isMesh || object.isSprite) && object.material && !object.material.userData.shared) {
        const mats = Array.isArray(object.material) ? object.material : [object.material];
        for (const mat of mats) mat.dispose();
      }
    });
    this.all.splice(index, 1);
  }

  update(dt, time) {
    // ── 地上的黏液攤：先往外滲開、再慢慢乾掉 ───────────────────
    for (const item of this.splats) {
      if (!item.mesh.visible) continue;
      item.life += dt;
      const t = item.life / item.duration;
      if (t >= 1) {
        item.mesh.visible = false;
        continue;
      }
      item.mesh.scale.multiplyScalar(1 + dt * 0.22);
      item.mesh.material.opacity = Math.pow(1 - t, 1.6) * 0.62;
    }

    // ── 定時讓新的個體從左右兩側進場（場上總量維持精簡） ──────────
    this.migrantTimer -= dt;
    let migrating = 0;
    for (const m of this.all) if (m.state === 'migrate') migrating++;

    if (this.migrantTimer <= 0 && migrating < this.maxMigrants) {
      this.spawnMigrant();
      this.migrantTimer = range(this.rand, 5.0, 9.0);
    }

    for (let i = this.all.length - 1; i >= 0; i--) {
      const m = this.all[i];
      m.stateTime += dt;
      // 平滑體型 + 吸食能量後的發光衰減
      m.renderSize += (m.size - m.renderSize) * (1 - Math.exp(-dt * 3.4));
      m.forageGlow = (m.forageGlow || 0) * Math.exp(-dt * 2.8);
      if (!m.claimed && m.state !== 'caught' && m.state !== 'collapse' && m.state !== 'descend') {
        this._updateForaging(m, dt);
      }

      const p = m.holder.position;
      const size = m.renderSize;
      const rig = m.rig;
      const body = m.body;
      const skirt = m.skirt;

      // 和主角同一套姿勢語言：sx/sy/sz 以「主角休息比例」為 1，
      // 縮放水母傘帽＋裙擺、寫入 shader 呼吸、帶動齒輪與腺體。
      const animateParts = (sx, sy, sz, bob, lean = 0, glow = 0.35, opts = {}) => {
        const nx = sx / 1.32;
        const ny = Math.max(0.22, sy / 0.62);
        const nz = sz / 1.18;
        const forageGlow = m.forageGlow || 0;
        const glowTotal = glow + forageGlow * 0.4;
        rig.position.set(0, bob, 0);
        rig.rotation.set(opts.pitch ?? 0, lean, opts.roll ?? 0);
        rig.scale.set(
          size * (1 + forageGlow * 0.1) * (opts.scaleX ?? 1),
          size * (1 + forageGlow * 0.1) * (opts.scaleY ?? 1),
          size * (1 + forageGlow * 0.1) * (opts.scaleZ ?? 1)
        );
        rig.visible = true;

        body.mesh.scale.set(BODY_RADIUS * nx, BODY_RADIUS * ny, BODY_RADIUS * nz);
        skirt.mesh.scale.set(nx, ny, nz);
        skirt.mesh.position.z = -(opts.drag ?? 0.12) * 0.35;

        const pulseVal = THREE.MathUtils.clamp((1 - ny) * 2.6 + (opts.pulse ?? 0) + forageGlow * 0.18, -1, 1);
        const fade = opts.fade ?? 1;
        const bu = body.uniforms;
        bu.uTime.value = time;
        bu.uWalk.value = opts.walk ?? m.walk;
        bu.uPulse.value = pulseVal;
        bu.uDrag.value = opts.drag ?? 0.12;
        bu.uDormant.value = 0;
        bu.uBall.value = 0;
        bu.uScatter.value = 0;
        bu.uBeacon.value = opts.beacon ?? 0;
        bu.uHuntAttract.value = 0;
        bu.uFade.value = fade;

        const su = skirt.uniforms;
        su.uTime.value = time;
        su.uWalk.value = bu.uWalk.value;
        su.uPulse.value = pulseVal;
        su.uDrag.value = bu.uDrag.value;
        su.uDormant.value = 0;
        su.uHide.value = 0;
        su.uFade.value = fade;

        m.gearSpeed = 0.7 + m.walk * 1.8;
        for (const gear of m.gears) gear.update(dt, m.gearSpeed);

        m.core.scale.setScalar(0.9 + 0.1 * Math.sin(time * 2.4 + m.phase) + glowTotal * 0.22);
        m.core.material.opacity = Math.min(1, (0.65 + glowTotal * 0.3) * fade);
        for (const g of m.glands) {
          const gp = 0.9 + Math.sin(time * 3.1 + g.phase) * 0.12;
          g.orb.scale.setScalar(gp * (0.78 + glowTotal * 0.4));
          g.halo.scale.setScalar(g.base * (0.82 + glowTotal * 0.5));
          g.halo.material.opacity = Math.min(1, (0.38 + glowTotal * 0.35) * fade);
        }

        m.pool.uniforms.uTime.value = time;
        m.pool.uniforms.uLift.value = Math.min(1, bob * 1.3);
        m.pool.mesh.scale.setScalar(size * 0.86 * (0.94 + (sx - 1.32) * 0.16));
        m.pool.mesh.visible = fade > 0.35;
        m.shadow.visible = fade > 0.2;
        m.shadow.scale.setScalar(4.1 * size * (1 - Math.min(0.3, bob * 0.5)));
      };

      if (m.state === 'descend') {
        // 誕生後：在空中飄離母體、像水母一樣慢慢沉到地面
        const d = m.descend;
        d.t += dt;
        const k = Math.min(1, d.t / d.dur);
        const hk = 1 - Math.pow(1 - k, 2.2); // 水平先快後慢飄開
        p.x = THREE.MathUtils.lerp(d.x0, d.x1, hk);
        p.z = THREE.MathUtils.lerp(d.z0, d.z1, hk);

        const vk = Math.pow(1 - k, 1.45); // 垂直慢慢沉下
        const floatBob = Math.sin(time * 2.1 + m.phase) * 0.12 * vk;
        p.y = Math.max(0, d.y0 * vk + floatBob);

        m.walk = 0.35;
        const breathe = 0.5 + 0.5 * Math.sin(time * 2.6 + m.phase);
        const fade = Math.min(1, d.t / 0.18);
        animateParts(
          1.42 + breathe * 0.08,
          0.5 - breathe * 0.1,
          1.2,
          0,
          m.dir * 0.28 + Math.sin(time * 1.7 + m.phase) * 0.1,
          0.36 + breathe * 0.22,
          {
            walk: 0.3,
            pulse: 0.35 + breathe * 0.35,
            drag: 0.22,
            fade,
            pitch: k * 0.12,
            roll: Math.sin(time * 1.4 + m.phase) * 0.08,
          }
        );
        // 空中不留下地面黏液灘；影子留在正下方地面上，越高越小
        m.pool.mesh.visible = false;
        m.shadow.visible = fade > 0.2;
        m.shadow.position.y = 0.006 - p.y;
        m.shadow.scale.setScalar(4.1 * size * (1 - Math.min(0.32, p.y * 0.11)));

        if (k >= 1) {
          p.y = 0;
          m.state = 'offspring';
          m.stateTime = 0;
          m.shadow.position.y = 0.006;
        }
      } else if (m.state === 'attracted') {
        // 被主角的共振波吸住：一邊跳一邊往發波者靠近，離開後回到原本行為
        m.attractTimer -= dt;
        m.walk = 0.75;
        const t = time * 4.6 + m.phase;
        const hop = Math.abs(Math.sin(t));
        const dx = m.attractX - p.x;
        const dz = m.attractZ - p.z;
        const face = Math.abs(dx) + Math.abs(dz) > 0.01 ? Math.atan2(dx, dz) : rig.rotation.y;
        animateParts(
          1.34 - hop * 0.08,
          0.54 + hop * 0.26,
          1.14,
          size * (0.04 + hop * 0.22),
          THREE.MathUtils.lerp(rig.rotation.y, face, 0.18),
          0.34 + hop * 0.2,
          { walk: 0.8, pulse: hop * 0.5, beacon: 0.45, drag: 0.16 }
        );

        if (m.attractTimer <= 0) {
          if (m.attractReturn === 'wander') {
            m.state = 'wander';
            m.baseX = p.x;
            m.baseZ = p.z;
            m.rangeX = range(this.rand, 1.0, 2.4);
            m.stateTime = 0;
          } else {
            m.state = 'migrate';
            m.dir = p.x < 0 ? -1 : 1;
            m.speed = range(this.rand, 1.0, 1.7);
            m.stateTime = 0;
          }
        }
      } else if (m.state === 'wander') {
        m.walk = 0.32;
        const t = time * m.speed + m.phase;
        p.x = m.baseX + Math.sin(t) * m.rangeX;
        p.z = m.baseZ + Math.cos(t * 0.7) * 0.9;
        const pulse = Math.abs(Math.sin(t * 1.7));
        animateParts(
          1.36 - pulse * 0.10,
          0.54 + pulse * 0.18,
          1.18 - pulse * 0.06,
          size * (0.03 + pulse * 0.09),
          Math.cos(t) * 0.5,
          0.24 + pulse * 0.18,
          { walk: 0.32, pulse: pulse * 0.3 }
        );
      } else if (m.state === 'migrate') {
        m.walk = 0.85;
        p.x += m.dir * m.speed * dt;
        p.z += Math.sin(time * 1.1 + m.phase) * 0.28 * dt;

        const hop = Math.abs(Math.sin(time * 3.4 + m.phase));
        animateParts(
          1.40 * (1.04 - hop * 0.08),
          0.52 + hop * 0.26,
          1.14,
          size * (0.04 + hop * 0.22),
          m.dir * 0.30 + Math.sin(time * 2.1 + m.phase) * 0.06,
          0.32 + hop * 0.22,
          { walk: 0.85, pulse: hop * 0.55, drag: 0.2 }
        );

        if (p.x > 28.5 || p.x < -28.5) {
          this._remove(i);
          continue;
        }
      } else if (m.state === 'offspring') {
        m.walk = 0.55;
        const wob = time * m.speed + m.phase;
        p.x += Math.cos(wob * 0.7) * m.speed * dt;
        p.z += Math.sin(wob * 0.55) * m.speed * dt * 0.8;

        const hop = Math.abs(Math.sin(wob * 4.2));
        animateParts(
          1.34 * (1.08 - hop * 0.10),
          0.56 + hop * 0.22,
          1.12,
          size * (0.03 + hop * 0.13),
          Math.cos(wob * 0.7) * 0.65,
          0.28 + hop * 0.16,
          { walk: 0.55, pulse: hop * 0.35 }
        );

        if (m.stateTime > m.life) {
          m.state = 'migrate';
          m.dir = p.x < 0 ? -1 : 1;
          m.speed = 1.3;
        }
      } else if (m.state === 'caught') {
        const jitter = Math.sin(time * 46 + m.phase) * 0.018;
        p.x += jitter;
        p.z += Math.cos(time * 39 + m.phase) * 0.018;

        const c = m.compress || 0;
        // 被吸引/拖拽時拉長顫抖；被壓扁時往四周攤開變薄
        const pull = Math.min(1, m.stateTime / 0.6);
        const sx = 1.36 - pull * 0.18 + c * 0.95;
        const sy = 0.64 + pull * 0.20 - c * 0.34;
        const sz = 1.18 - pull * 0.14 + c * 0.8;
        animateParts(
          sx,
          Math.max(0.22, sy),
          sz,
          size * (0.05 + pull * 0.05 - c * 0.02),
          rig.rotation.y + dt * (2.2 + c * 1.5),
          0.55 + Math.sin(time * 12) * 0.12,
          {
            walk: 0.2,
            pulse: c * 0.9,
            scaleX: 1 + c * 0.45,
            scaleY: Math.max(0.32, 1 - c * 0.46),
            scaleZ: 1 + c * 0.42,
          }
        );
      } else if (m.state === 'collapse') {
        m.collapseT += dt;
        const dur = m.explode ? 1.18 : 0.9;
        const t = Math.min(1, m.collapseT / dur);

        if (m.explode) {
          // 死亡三段式：①攤平成黏液灘 → ②往中心擠壓蓄力 → ③爆開噴濺。
          const FLAT = 0.34;
          const SQUASH = 0.56;

          if (t < FLAT) {
            // ① 攤平：整隻像洩了氣，高度塌下、往四周鋪開
            const k = t / FLAT;
            const e = k * k;
            m.walk = 0.15;
            animateParts(
              1.32 + e * 0.9,
              0.62 - e * 0.34,
              1.18 + e * 0.78,
              size * (0.05 - e * 0.04),
              rig.rotation.y + e * 0.25,
              0.55 - e * 0.2,
              { scaleX: 1 + e * 0.95, scaleY: 1 - e * 0.5, scaleZ: 1 + e * 0.85, fade: 1 - e * 0.08, pulse: e * 0.3 }
            );
          } else if (t < SQUASH) {
            // ② 擠壓：灘子被無形的力量往中心吸回去，微微離開地面蓄力
            const k = (t - FLAT) / (SQUASH - FLAT);
            const shake = Math.sin(m.collapseT * 110) * 0.07 * k;
            m.walk = 0.45;
            animateParts(
              1.5 - k * 0.5,
              0.56 + k * 0.3,
              1.32 - k * 0.4,
              size * (0.05 + k * 0.12) + k * k * 0.12,
              rig.rotation.y + k * 0.9,
              0.35 + k * 0.6,
              {
                scaleX: 1.7 - k * 0.85 + shake,
                scaleY: 0.55 + k * 0.62,
                scaleZ: 1.55 - k * 0.8 - shake,
                pulse: k * 0.8,
                fade: 1,
              }
            );
          } else {
            // ③ 爆開：外殼炸散，碎片與黏液一下子往外噴
            const k = (t - SQUASH) / (1 - SQUASH);
            if (!m.deathBurst) {
              m.deathBurst = true;
              rig.visible = false;
              m.pool.mesh.visible = false;
              m.shadow.visible = false;
              for (const fragment of m.deathFragments) fragment.visible = true;
              const px = p.x;
              const pz = p.z;
              for (let n = 0; n < 3; n++) {
                const a = this.rand() * Math.PI * 2;
                const r = size * (0.4 + this.rand() * 1.1);
                this.splat(
                  px + Math.cos(a) * r,
                  pz + Math.sin(a) * r,
                  size * (0.5 + this.rand() * 0.7),
                  n === 0 ? 0x4f8f74 : n === 1 ? 0x3b6f5a : 0x2f5a49
                );
              }
              this.splat(px, pz, size * 1.25, 0x3b6f5a);
            }

            for (const fragment of m.deathFragments) {
              const velocity = fragment.userData.velocity;
              velocity.y -= dt * 5.2;
              fragment.position.addScaledVector(velocity, dt);
              if (fragment.position.y < 0.08) {
                fragment.position.y = 0.08;
                velocity.set(velocity.x * 0.82, 0, velocity.z * 0.82);
              }
              fragment.rotation.x += dt * 6;
              fragment.rotation.y += dt * 9;
              fragment.material.opacity = Math.max(0, 1 - k * 0.85);
            }
            if (m.deathFlash) {
              m.deathFlash.visible = true;
              const flashT = Math.min(1, k * 2.4);
              m.deathFlash.scale.setScalar(size * (0.7 + flashT * 10.0));
              m.deathFlash.material.opacity = Math.pow(1 - flashT, 2.1);
            }
            if (m.deathRing) {
              m.deathRing.visible = true;
              const ringT = Math.min(1, k * 1.4);
              m.deathRing.scale.setScalar(size * (1.0 + ringT * 10.5));
              m.deathRing.material.opacity = Math.pow(1 - ringT, 1.25) * 0.9;
            }
          }
        } else {
          // 像被踩扁一樣：高度塌掉、往四周攤開並淡出
          m.walk = 0.1;
          const e = 1 - (1 - t) * (1 - t);
          animateParts(
            1.32 + t * 0.7,
            0.62 - t * 0.36,
            1.18 + t * 0.6,
            size * (0.04 - t * 0.03),
            rig.rotation.y,
            0.45 * (1 - t),
            { scaleX: 1 + t * 1.05, scaleY: Math.max(0.3, 1 - t * 0.66), scaleZ: 1 + t * 0.9, fade: 1 - e }
          );
        }

        if (t >= 1) {
          this._remove(i);
          continue;
        }
      }
    }
  }
}
