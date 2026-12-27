import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';

/**
 * 漂浮在廢墟上空的大型殘骸，以及「軌道殘骸重返大氣層」的下墜事件。
 *
 * 世界觀：人類消失五千年後，軌道上的巨型建設陸續失穩，
 * 一整截一整截的大樓、鋼板與土塊沿著低角度軌道掉回地面。
 *
 * 這版把「大氣摩擦」做明顯：
 *   1. 下落時外層有一顆隨速度變亮、變大的電漿光暈（reentry glow）。
 *   2. 拖在後面的雙層尾焰：內層白熱、外層橘紅，並往後拉成錐狀。
 *   3. 大量深色煙霧會留在世界座標裡慢慢膨脹、上升、被風吹歪，
 *      不是黏在殘骸上一起消失——所以會留下一條長長的煙柱。
 *   4. 落地時爆出一圈貼地衝擊波、持續燃燒的火堆與更多煙。
 *   5. 一顆共用點光源跟著最燙的殘骸，讓周圍地面與廢墟真的被照亮。
 */
export class FloatingDebris {
  constructor({ materials, glowTexture, seed = 20261113, count = 16 } = {}) {
    this.group = new THREE.Group();
    this.items = [];
    this.impactTimer = 7.5;
    this.onImpact = null;
    this.rand = makeRandom(seed);
    const rand = this.rand;
    this._tmpCorner = new THREE.Vector3();

    // 沿用廢墟材質；萬一沒傳進來，至少不要整個掛掉
    materials = materials ?? {};
    const fallback = new THREE.MeshStandardMaterial({ color: 0x8a8378, roughness: 0.95 });
    const pick = (key) => materials[key] ?? fallback;

    for (let i = 0; i < count; i++) {
      const chunk = new THREE.Group();
      const kind = rand();
      let kindName = 'concrete';

      if (kind < 0.44) {
        this._concreteChunk(chunk, rand, materials);
      } else if (kind < 0.62) {
        kindName = 'soil';
        this._soilClod(chunk, rand, materials);
      } else if (kind < 0.9) {
        kindName = 'building';
        this._buildingChunk(chunk, rand, materials);
      } else {
        kindName = 'steel';
        this._steelPlate(chunk, rand, materials);
      }

      const side = rand() > 0.5 ? 1 : -1;
      const base = new THREE.Vector3(
        side * range(rand, 10, 48),
        range(rand, 7.6, 15.5),
        range(rand, -74, -46)
      );

      chunk.position.copy(base);
      chunk.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
      chunk.scale.setScalar(range(rand, 0.95, 1.35));
      this.group.add(chunk);

      this.items.push({
        chunk,
        base,
        phase: rand() * Math.PI * 2,
        speed: range(rand, 0.22, 0.62),
        amp: range(rand, 0.25, 0.9),
        sway: range(rand, 0.2, 0.75),
        spin: new THREE.Vector3(
          range(rand, -0.10, 0.10),
          range(rand, -0.09, 0.09),
          range(rand, -0.10, 0.10)
        ),
        falling: false,
        fallSpeed: 0,
        fallStart: new THREE.Vector3(),
        fallDrift: new THREE.Vector3(),
        kind: kindName,
        landTimer: 0,
        landed: false,
        fadeMaterials: null,
        // 落地、傾倒固定後先在原地停留一段時間，再慢慢淡出（火堆會繼續燒）
        fadeStart: 2.6,
        fadeDuration: 2.4,
        streak: null,
        streakInner: null,
        plasma: null,
        trailTimer: 0,
        crashPos: new THREE.Vector3(),
        // 本體（排除尾焰／電漿）的本地包圍盒與墜落、傾倒姿態
        localBox: null,
        fallLowest: 0,
        toppleFrom: new THREE.Quaternion(),
        toppleTo: new THREE.Quaternion(),
        toppleTime: 0,
        toppleDuration: 0.85,
        restSettled: false,
        landPos: new THREE.Vector3(),
        restPos: new THREE.Vector3(),
      });
    }

    this.smokeTexture = this._makeSmokeTexture();
    this.firePool = this._makeParticlePool(glowTexture, 56, 0xff8a35, THREE.AdditiveBlending, 'fire');
    this.smokePool = this._makeParticlePool(this.smokeTexture, 96, 0x4a453f, THREE.NormalBlending, 'smoke');
    this.darkSmokePool = this._makeParticlePool(this.smokeTexture, 44, 0x2c2926, THREE.NormalBlending, 'smoke');

    // 貼地衝擊波（可重複使用）
    this.shockRings = [];
    const ringGeo = new THREE.RingGeometry(0.9, 1.0, 56);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffd9a6,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.shockRings.push({ mesh, life: 1, duration: 1 });
    }
    this.shockCursor = 0;

    // 落地瞬間的大火球：幾顆快速膨脹、加色的 additive 精靈，
    // 比粒子池更容易看出「爆開一瞬間有多大」。
    this.blasts = [];
    for (let i = 0; i < 4; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture ?? null,
        color: 0xffd9a0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 8;
      this.group.add(sprite);
      this.blasts.push({ sprite, life: 1, duration: 1 });
    }
    this.blastCursor = 0;

    // 落地後短暫持續燃燒的火堆
    this.crashFires = [];

    // 單一共用點光源，跟著最燙的殘骸
    this.fireLight = new THREE.PointLight(0xff7a2a, 0, 46, 2);
    this.fireLight.visible = false;
    this.group.add(this.fireLight);
  }

  _makeSmokeTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 63);
    gradient.addColorStop(0, 'rgba(255,255,255,0.55)');
    gradient.addColorStop(0.4, 'rgba(255,255,255,0.30)');
    gradient.addColorStop(0.78, 'rgba(255,255,255,0.09)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    // 疊幾個偏移的亮塊，讓煙團有翻滾的邊緣，不是一顆模糊圓
    for (let i = 0; i < 46; i++) {
      const r = 6 + Math.random() * 20;
      ctx.fillStyle = `rgba(255,255,255,${0.02 + Math.random() * 0.05})`;
      ctx.beginPath();
      ctx.arc(64 + (Math.random() - 0.5) * 78, 64 + (Math.random() - 0.5) * 78, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  _makeParticlePool(texture, count, color, blending, kind) {
    const pool = [];
    for (let i = 0; i < count; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: texture ?? null,
        color,
        transparent: true,
        opacity: 0,
        blending,
        depthWrite: false,
        fog: true,
      }));
      sprite.visible = false;
      sprite.renderOrder = kind === 'fire' ? 6 : 4;
      this.group.add(sprite);
      pool.push({
        sprite,
        velocity: new THREE.Vector3(),
        life: 1,
        duration: 1,
        baseScale: 1,
        grow: 1,
        kind,
      });
    }
    return { items: pool, cursor: 0, kind };
  }

  // 每塊殘骸在第一次落地時複製自己的材質，避免淡出時連帶把其他建築一起變透明。
  _prepareChunkFade(item) {
    if (item.fadeMaterials) return;
    item.fadeMaterials = [];
    item.chunk.traverse((object) => {
      if (!object.material) return;
      const source = object.material;
      const material = source.clone();
      material.transparent = true;
      material.depthWrite = source.depthWrite;
      object.material = material;
      item.fadeMaterials.push({
        material,
        opacity: source.opacity ?? 1,
        depthWrite: source.depthWrite,
      });
    });
  }

  _resetChunkFade(item) {
    if (!item.fadeMaterials) return;
    for (const entry of item.fadeMaterials) {
      entry.material.opacity = entry.opacity;
      entry.material.depthWrite = entry.depthWrite;
    }
  }

  _emit(pool, position, { fire = false, spreadScale = 1, lift = 0 } = {}) {
    const item = pool.items[pool.cursor];
    pool.cursor = (pool.cursor + 1) % pool.items.length;
    const spread = (fire ? 0.6 : 1.5) * spreadScale;
    item.sprite.position.set(
      position.x + (Math.random() - 0.5) * spread,
      position.y + (fire ? 0.2 : 0.3) + lift + Math.random() * (fire ? 0.5 : 0.9),
      position.z + (Math.random() - 0.5) * spread
    );
    if (fire) {
      item.baseScale = 0.8 + Math.random() * 1.6;
      item.grow = 1.35;
      item.duration = 0.42 + Math.random() * 0.36;
      item.velocity.set(
        (Math.random() - 0.5) * 1.4,
        0.8 + Math.random() * 2.2,
        (Math.random() - 0.5) * 1.4
      );
      item.sprite.material.color.setHex(
        Math.random() < 0.34 ? 0xfff4d0 : Math.random() < 0.5 ? 0xffb452 : 0xff5a12
      );
      item.sprite.material.opacity = 0.95;
    } else {
      item.baseScale = 2.4 + Math.random() * 4.2;
      item.grow = 2.6 + Math.random() * 1.4;
      item.duration = 2.8 + Math.random() * 2.4;
      item.velocity.set(
        (Math.random() - 0.5) * 2.6 + 0.6,
        1.6 + Math.random() * 2.0,
        (Math.random() - 0.5) * 2.6
      );
      item.sprite.material.color.setHex(
        Math.random() < 0.42 ? 0x554e46 : Math.random() < 0.7 ? 0x6b6156 : 0x34302c
      );
      item.sprite.material.opacity = 0.42;
    }
    item.sprite.scale.setScalar(item.baseScale);
    item.sprite.material.rotation = Math.random() * Math.PI * 2;
    item.sprite.visible = true;
    item.life = 0;
  }

  _updateParticlePool(pool, dt, time) {
    const isFire = pool.kind === 'fire';
    for (const item of pool.items) {
      if (!item.sprite.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.sprite.visible = false;
        continue;
      }
      const t = item.life;
      // 火往上升、煙慢慢被風帶走
      item.velocity.y += (isFire ? 2.2 : 0.55) * dt;
      item.velocity.x += (isFire ? 0.2 : 0.5) * dt;
      item.velocity.x *= Math.exp(-dt * (isFire ? 1.1 : 0.35));
      item.velocity.z *= Math.exp(-dt * (isFire ? 1.1 : 0.35));
      item.sprite.position.addScaledVector(item.velocity, dt);
      // 煙會持續膨脹，音量（不透明度）先升後降
      const growth = 1 + t * (isFire ? 1.1 : item.grow);
      item.sprite.scale.set(growth * item.baseScale, growth * item.baseScale * (isFire ? 1.1 : 0.9), 1);
      const fade = isFire ? Math.pow(1 - t, 1.7) : Math.sin(Math.min(1, t * 2.4) * Math.PI * 0.5) * Math.pow(1 - t, 1.05);
      item.sprite.material.opacity = (isFire ? 0.95 : 0.55) * fade;
    }
  }

  /** 落地大火球：0.7 秒內從 5 膨脹到 26，顏色由白熱轉橘紅。 */
  _blast(position, scale = 1) {
    const item = this.blasts[this.blastCursor];
    this.blastCursor = (this.blastCursor + 1) % this.blasts.length;
    item.sprite.position.set(position.x, Math.max(0.8, position.y) + 1.1, position.z);
    item.sprite.visible = true;
    item.life = 0;
    item.duration = 1.05 + Math.random() * 0.35;
    item.scale = 4.5 * scale + Math.random() * 2.0;
    item.grow = 15 * scale + Math.random() * 7;
  }

  _updateBlasts(dt) {
    for (const item of this.blasts) {
      if (!item.sprite.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.sprite.visible = false;
        continue;
      }
      const t = item.life;
      const size = item.scale + t * item.grow;
      item.sprite.scale.set(size, size * 0.92, 1);
      item.sprite.material.opacity = Math.pow(1 - t, 1.6) * 0.95;
      // 白 → 金 → 橘紅：一開始是電漿白，熄滅前轉成炭火色
      item.sprite.material.color.setRGB(
        1.0,
        0.86 - t * 0.42,
        0.62 - t * 0.58
      );
    }
  }

  _shockwave(position) {
    const item = this.shockRings[this.shockCursor];
    this.shockCursor = (this.shockCursor + 1) % this.shockRings.length;
    item.mesh.position.set(position.x, 0.05, position.z);
    item.mesh.scale.setScalar(0.6);
    item.mesh.material.opacity = 0.9;
    item.mesh.visible = true;
    item.life = 0;
    item.duration = 1.5;
  }

  _updateShockwaves(dt) {
    for (const item of this.shockRings) {
      if (!item.mesh.visible) continue;
      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.mesh.visible = false;
        continue;
      }
      const t = item.life;
      item.mesh.scale.setScalar(0.6 + t * 26);
      item.mesh.material.opacity = Math.pow(1 - t, 1.5) * 0.85;
    }
  }

  _concreteChunk(parent, rand, materials) {
    const w = range(rand, 2.6, 6.8);
    const h = range(rand, 1.5, 3.8);
    const d = range(rand, 1.8, 5.0);
    const concrete = materials?.concrete ?? new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.95 });
    const charred = materials?.charred ?? concrete;
    const metal = materials?.metal ?? concrete;

    const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), concrete);
    parent.add(block);

    // 從斷面伸出來的鋼筋
    const count = 2 + Math.floor(rand() * 5);
    for (let i = 0; i < count; i++) {
      const len = range(rand, 1.0, 3.4);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, len, 4), metal);
      bar.position.set(
        range(rand, -w * 0.4, w * 0.4),
        range(rand, -h * 0.4, h * 0.4),
        d * 0.5 + len * 0.35
      );
      bar.rotation.set(range(rand, -0.6, 0.6), 0, range(rand, -0.8, 0.8));
      parent.add(bar);
    }

    if (rand() < 0.6) {
      const bit = new THREE.Mesh(new THREE.DodecahedronGeometry(range(rand, 0.38, 0.85), 0), charred);
      bit.position.set(range(rand, -w * 0.4, w * 0.4), -h * 0.55, range(rand, -d * 0.3, d * 0.3));
      parent.add(bit);
    }
  }

  _soilClod(parent, rand, materials) {
    const r = range(rand, 1.3, 3.5);
    const soil = materials?.soil ?? new THREE.MeshStandardMaterial({ color: 0x8a7258, roughness: 1 });
    const concrete = materials?.concrete ?? soil;
    const clod = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), soil);
    clod.scale.set(range(rand, 0.85, 1.45), range(rand, 0.6, 1.0), range(rand, 0.85, 1.4));
    parent.add(clod);

    const count = 2 + Math.floor(rand() * 3);
    for (let i = 0; i < count; i++) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(range(rand, 0.14, 0.40), 0), concrete);
      rock.position.set(
        range(rand, -r * 0.8, r * 0.8),
        range(rand, -r * 0.4, r * 0.5),
        range(rand, -r * 0.8, r * 0.8)
      );
      parent.add(rock);
    }
  }

  _steelPlate(parent, rand, materials) {
    const metal = materials?.metal ?? new THREE.MeshStandardMaterial({ color: 0x7c858d, roughness: 0.3, metalness: 0.8 });
    const rust = materials?.rust ?? metal;
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(range(rand, 2.4, 6.0), range(rand, 0.20, 0.40), range(rand, 2.2, 4.8)),
      metal
    );
    parent.add(plate);

    const flap = new THREE.Mesh(
      new THREE.BoxGeometry(range(rand, 0.7, 1.6), 0.16, range(rand, 0.9, 2.0)),
      rust
    );
    flap.position.set(range(rand, 0.9, 2.4), range(rand, -0.16, 0.4), range(rand, -0.8, 0.8));
    flap.rotation.set(range(rand, -0.9, 0.9), range(rand, -0.6, 0.6), range(rand, -0.9, 0.9));
    parent.add(flap);
  }

  /** 一截被撞斷的高樓：保留樓板、窗格、發光窗與外露梁柱。 */
  _buildingChunk(parent, rand, materials) {
    const w = range(rand, 3.6, 6.6);
    const h = range(rand, 7.5, 13.5);
    const d = range(rand, 3.0, 5.6);
    const floors = 5 + Math.floor(rand() * 5);

    const facade = materials?.facade ?? new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.92 });
    const concrete = materials?.concrete ?? facade;
    const charred = materials?.charred ?? concrete;
    const metal = materials?.metal ?? concrete;

    const shell = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), facade);
    shell.position.y = 0.25;
    shell.rotation.z = range(rand, -0.08, 0.08);
    parent.add(shell);

    // 樓板
    const slabGeo = new THREE.BoxGeometry(w * 1.08, 0.20, d * 1.08);
    for (let floor = 0; floor <= floors; floor++) {
      const slab = new THREE.Mesh(slabGeo, floor % 2 ? concrete : charred);
      slab.position.set(0, -h * 0.5 + floor * (h / floors), 0);
      parent.add(slab);
    }

    // 窗格：少數還亮著的窗，讓「曾經有人」的感覺留下來
    const cols = Math.max(3, Math.floor(w / 1.3));
    const litMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.85 });
    const darkMat = new THREE.MeshBasicMaterial({ color: 0x1c2326 });
    for (let floor = 0; floor < floors; floor++) {
      for (let col = 0; col < cols; col++) {
        if (rand() < 0.2) continue;
        const lit = rand() < 0.12;
        const pane = new THREE.Mesh(
          new THREE.BoxGeometry(0.48, 0.64, 0.055),
          lit ? litMat : darkMat
        );
        pane.position.set(
          -w * 0.38 + col * (w * 0.76 / Math.max(1, cols - 1)),
          -h * 0.5 + (floor + 0.5) * (h / floors),
          d * 0.505
        );
        parent.add(pane);
      }
    }

    // 被扯斷的梁柱與外露鋼筋
    const beamCount = 3 + Math.floor(rand() * 4);
    for (let i = 0; i < beamCount; i++) {
      const length = range(rand, 2.4, 6.0);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, length, 5), metal);
      beam.position.set(
        range(rand, -w * 0.5, w * 0.5),
        range(rand, -h * 0.45, h * 0.45),
        range(rand, -d * 0.5, d * 0.5)
      );
      beam.rotation.set(rand() * 0.9, rand() * Math.PI, (rand() - 0.5) * 1.2);
      parent.add(beam);
    }

    // 屋頂殘留的天線
    if (rand() < 0.7) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, range(rand, 2.6, 5.4), 5), metal);
      mast.position.set(range(rand, -w * 0.3, w * 0.3), h * 0.5 + 1.7, range(rand, -d * 0.3, d * 0.3));
      parent.add(mast);
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 6, 5),
        new THREE.MeshBasicMaterial({ color: 0xff8a3d, transparent: true, opacity: 0.9 })
      );
      tip.position.copy(mast.position).y += 2.4;
      parent.add(tip);
    }

    // 傾倒的外牆板：從盒體延伸出去，剪影更像「一棟樓」而不是立方體
    const panel = new THREE.Mesh(new THREE.BoxGeometry(w * range(rand, 0.5, 0.9), range(rand, 2.8, 5.4), 0.34), facade);
    panel.position.set(range(rand, -w * 0.4, w * 0.4), range(rand, -h * 0.1, h * 0.35), d * 0.55);
    panel.rotation.set(range(rand, -0.35, 0.35), range(rand, -0.5, 0.5), range(rand, -0.5, 0.5));
    parent.add(panel);
  }

  /** 量測殘骸本體（排除尾焰、電漿等特效子物件）在 chunk 本地座標的包圍盒。 */
  _measureBodyBox(item) {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    item.chunk.traverse((obj) => {
      if (obj === item.chunk || obj.userData?.fxTrail) return;
      if (!obj.isMesh || !obj.geometry) return;
      const geo = obj.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (!geo.boundingBox) return;
      obj.updateMatrix();
      tmp.copy(geo.boundingBox).applyMatrix4(obj.matrix);
      box.union(tmp);
    });
    item.localBox = box;
    return box;
  }

  /** 目前姿態下，本體包圍盒最低點相對 chunk 原點的 y 偏移（負值代表在原點下方）。 */
  _lowestWorldY(item, quaternion = item.chunk.quaternion, scale = item.chunk.scale.x) {
    const box = item.localBox;
    if (!box || box.isEmpty()) return 0;
    let minY = Infinity;
    const v = this._tmpCorner;
    for (let i = 0; i < 8; i++) {
      v.set(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z
      );
      v.applyQuaternion(quaternion).multiplyScalar(scale);
      if (v.y < minY) minY = v.y;
    }
    return minY;
  }

  /** 讓某塊殘骸進入重返大氣層的墜落狀態 */
  _startFall(item) {
    item.falling = true;
    item.fallSpeed = 4.2;
    item.landTimer = 0;
    item.landed = false;
    item.restSettled = false;
    item.toppleTime = 0;
    item.trailTimer = 0;
    // 從畫面一側切入，再以較大的水平位移斜切向中央。
    const side = Math.random() > 0.5 ? 1 : -1;
    item.base.set(side * range(this.rand, 28, 44), 30 + Math.random() * 10, -36 - Math.random() * 16);
    item.fallStart.copy(item.base);
    item.fallDrift.set(-side * range(this.rand, 38, 52), 0, range(this.rand, 9, 18));
    item.chunk.position.copy(item.base);
    item.chunk.scale.setScalar(range(this.rand, 1.05, 1.55));

    // 隕石式姿態：落下期間維持同一個角度，像一顆石頭斜插進大氣層，
    // 不會一邊掉一邊翻滾。x 傾角讓它「頭低尾高」朝前下方衝。
    item.chunk.rotation.set(
      range(this.rand, 0.28, 0.52),
      range(this.rand, 0, Math.PI * 2),
      range(this.rand, -0.16, 0.16)
    );
    item.chunk.updateMatrixWorld(true);

    // 用本體的真實包圍盒決定撞地高度：最低點碰到 y = 0 才算落地，
    // 不再用 chunk 原點 <= 1.0 判斷（原點在樓體中央時底部早已穿進地面）。
    if (!item.localBox) this._measureBodyBox(item);
    item.fallLowest = this._lowestWorldY(item);
    item.toppleFrom.copy(item.chunk.quaternion);

    if (!item.streak) {
      // 雙層尾焰：外層橘紅、內層白熱。兩根都朝下，長度隨速度拉長。
      const outer = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 1.05, 1, 9, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xff5a12,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      outer.position.y = 2.2;
      outer.userData.fxTrail = true;
      item.chunk.add(outer);
      const inner = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.34, 1, 8, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xfff2c8,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      inner.position.y = 1.6;
      inner.userData.fxTrail = true;
      item.chunk.add(inner);
      item.streak = outer;
      item.streakInner = inner;

      // 電漿包覆光暈
      const plasma = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.firePool.items[0].sprite.material.map,
        color: 0xffb46a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }));
      plasma.scale.setScalar(4);
      plasma.userData.fxTrail = true;
      item.chunk.add(plasma);
      item.plasma = plasma;
    }
    item.streak.visible = true;
    item.streakInner.visible = true;
    item.plasma.visible = true;

    // 尾焰軸線朝運動方向的反方向，讓火焰也沿斜向飛行路線拖曳。
    const fallHeight = Math.max(1, item.fallStart.y + item.fallLowest);
    const tailWorld = new THREE.Vector3(
      -item.fallDrift.x / fallHeight,
      1,
      -item.fallDrift.z / fallHeight
    ).normalize();
    const tailLocal = tailWorld.applyQuaternion(item.chunk.quaternion.clone().invert());
    const tailRotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tailLocal);
    item.streak.quaternion.copy(tailRotation);
    item.streakInner.quaternion.copy(tailRotation);
    item.streak.position.copy(tailLocal).multiplyScalar(2.2);
    item.streakInner.position.copy(tailLocal).multiplyScalar(1.6);
  }

  /** 撞地瞬間：把殘骸對齊地面、決定傾倒姿態與落點，並觸發衝擊特效與事件。 */
  _land(item) {
    const chunk = item.chunk;
    item.landed = true;
    item.landTimer = 0;
    item.toppleTime = 0;
    item.restSettled = false;
    item.landPos.copy(chunk.position);
    item.toppleFrom.copy(chunk.quaternion);

    // 往水平行進方向倒：旋轉軸 = up × drift，角度約 55°–82°，倒下時沿地面滑一小段。
    const dx = item.fallDrift.x;
    const dz = item.fallDrift.z;
    const len = Math.hypot(dx, dz) || 1;
    const dirX = dx / len;
    const dirZ = dz / len;
    const tiltAxis = new THREE.Vector3(dirZ, 0, -dirX);
    const tiltAngle = 0.96 + this.rand() * 0.48;
    const tilt = new THREE.Quaternion().setFromAxisAngle(tiltAxis, tiltAngle);
    item.toppleTo.copy(tilt).multiply(item.toppleFrom).normalize();

    const slide = (0.9 + this.rand() * 1.3) * Math.min(1.5, chunk.scale.x);
    const restY = -this._lowestWorldY(item, item.toppleTo, chunk.scale.x);
    item.restPos.set(item.landPos.x + dirX * slide, restY, item.landPos.z + dirZ * slide);
    item.toppleDuration = 0.72 + this.rand() * 0.28;

    this._prepareChunkFade(item);
    // 特效、音效與火堆都以貼地撞擊點為準（不是漂浮在空中的 chunk 原點）
    item.crashPos.set(item.landPos.x, 0.25, item.landPos.z);
    this.onImpact?.(item.crashPos, {
      size: chunk.scale.x,
      speed: item.fallSpeed,
      kind: item.kind,
    });
    this._shockwave(item.crashPos);
    this._blast(item.crashPos, chunk.scale.x);
    // 撞擊瞬間的爆裂：大量火與煙從落點噴出
    for (let i = 0; i < 30; i++) this._emit(this.firePool, item.crashPos, { fire: true, spreadScale: 4.0 });
    for (let i = 0; i < 18; i++) this._emit(this.smokePool, item.crashPos, { spreadScale: 4.4, lift: 1.6 });
    for (let i = 0; i < 8; i++) this._emit(this.darkSmokePool, item.crashPos, { spreadScale: 5.0, lift: 2.2 });
    // 持續燃燒數秒（燃燒聲由 main.js 依火堆熱度提高環境火焰層）
    this.crashFires.push({ pos: item.crashPos.clone(), life: 0, duration: 5.5 + Math.random() * 3 });
  }

  /** 落地後：傾倒至固定姿態（最低點貼地）、停留、淡出，最後回到遠方。 */
  _updateLanded(item, dt) {
    const chunk = item.chunk;
    item.landTimer += dt;

    // 四元數插值倒向一側，每一幀都把本體最低點對齊 y = 0：
    // 過程中不穿地，倒完後固定在落點，不再往下沉。
    if (item.toppleTime < item.toppleDuration) {
      item.toppleTime = Math.min(item.toppleDuration, item.toppleTime + dt);
      const u = item.toppleTime / item.toppleDuration;
      const e = 1 - Math.pow(1 - u, 3);
      chunk.quaternion.slerpQuaternions(item.toppleFrom, item.toppleTo, e);
      chunk.position.x = THREE.MathUtils.lerp(item.landPos.x, item.restPos.x, e);
      chunk.position.z = THREE.MathUtils.lerp(item.landPos.z, item.restPos.z, e);
      chunk.position.y = -this._lowestWorldY(item, chunk.quaternion, chunk.scale.x);
    } else if (!item.restSettled) {
      item.restSettled = true;
      chunk.quaternion.copy(item.toppleTo);
      chunk.position.copy(item.restPos);
    }

    const fadeT = THREE.MathUtils.clamp(
      (item.landTimer - item.fadeStart) / item.fadeDuration,
      0,
      1
    );
    const fade = 1 - THREE.MathUtils.smoothstep(fadeT, 0, 1);
    if (item.fadeMaterials) {
      for (const entry of item.fadeMaterials) {
        entry.material.opacity = entry.opacity * fade;
        entry.material.depthWrite = fade > 0.92 ? entry.depthWrite : false;
      }
    }
    if (item.streak) item.streak.visible = false;
    if (item.streakInner) item.streakInner.visible = false;
    if (item.plasma) item.plasma.visible = false;
    if (item.landTimer > item.fadeStart + item.fadeDuration + 0.25) {
      this._resetChunkFade(item);
      item.falling = false;
      item.landed = false;
      item.restSettled = false;
      item.toppleTime = 0;
      chunk.quaternion.identity();
      item.base.set(
        (Math.random() > 0.5 ? 1 : -1) * (16 + Math.random() * 26),
        5 + Math.random() * 8,
        -48 - Math.random() * 16
      );
      chunk.position.copy(item.base);
      chunk.scale.setScalar(range(this.rand, 0.9, 1.35));
    }
  }

  update(dt, time) {
    this.impactTimer -= dt;
    if (this.impactTimer <= 0) {
      const candidates = this.items.filter((item) => !item.falling);
      if (candidates.length) {
        const item = candidates[Math.floor(Math.random() * candidates.length)];
        this._startFall(item);

        // 偶爾兩顆一起掉，天空會更「有事在發生」
        if (this.rand() < 0.35) {
          const second = candidates.find((c) => c !== item && !c.falling);
          if (second) this._startFall(second);
        }
      }
      this.impactTimer = 9 + Math.random() * 11;
    }

    let hottest = null;
    let hottestSpeed = 0;

    for (const item of this.items) {
      const { chunk, base, phase, speed, amp, sway, spin } = item;

      // 已落地：傾倒 → 固定 → 淡出
      if (item.landed) {
        this._updateLanded(item, dt);
        continue;
      }

      // 平常漂浮在遠方的殘骸
      if (!item.falling) {
        chunk.position.set(
          base.x + Math.sin(time * speed * 0.7 + phase) * sway,
          base.y + Math.sin(time * speed + phase) * amp,
          base.z + Math.cos(time * speed * 0.5 + phase * 1.3) * sway * 0.6
        );
        chunk.rotation.x += spin.x * 0.016;
        chunk.rotation.y += spin.y * 0.016;
        chunk.rotation.z += spin.z * 0.016;
        continue;
      }

      // ── 墜落中：大氣摩擦在殘骸後方灑火、灑煙 ─────────────────────
      item.trailTimer -= dt;
      const fallingFast = item.fallSpeed > 3.0;
      if (item.trailTimer <= 0) {
        const wake = chunk.position;
        const puffs = fallingFast ? 2 : 1;
        for (let i = 0; i < puffs; i++) {
          this._emit(this.firePool, wake, { fire: true, spreadScale: 1.4 });
          this._emit(this.smokePool, wake, { spreadScale: 2.2 });
          if (Math.random() < 0.4) this._emit(this.darkSmokePool, wake, { spreadScale: 2.6 });
        }
        item.trailTimer = 0.045;
      }

      item.fallSpeed += dt * 7.2;
      base.y -= item.fallSpeed * dt;
      // 本體最低點貼到地面時的 chunk 原點高度（例如高樓原點會停在半空中，底部剛好落地）
      const contactY = -item.fallLowest;
      // 依下降高度推進水平位移，形成穩定、可讀的斜向軌跡，而非左右飄動。
      const fallProgress = THREE.MathUtils.clamp(
        (item.fallStart.y - base.y) / Math.max(1, item.fallStart.y - contactY),
        0,
        1
      );
      chunk.position.set(
        item.fallStart.x + item.fallDrift.x * fallProgress + Math.sin(time * 2.1 + phase) * 0.09,
        base.y,
        item.fallStart.z + item.fallDrift.z * fallProgress + Math.cos(time * 1.7 + phase) * 0.07
      );
      const speedHeat = THREE.MathUtils.clamp((item.fallSpeed - 2.0) / 9.0, 0, 1);
      const streakScale = 0.8 + speedHeat * 2.2;
      if (item.streak) {
        item.streak.visible = true;
        item.streak.scale.set(1 + speedHeat * 1.2, streakScale, 1 + speedHeat * 1.2);
        item.streak.material.opacity = 0.4 + speedHeat * 0.5;
      }
      if (item.streakInner) {
        item.streakInner.scale.set(0.8 + speedHeat * 0.9, streakScale * 0.85, 0.8 + speedHeat * 0.9);
        item.streakInner.material.opacity = 0.55 + speedHeat * 0.25;
      }
      if (item.plasma) {
        item.plasma.material.opacity = 0.12 + speedHeat * 0.34;
        const ps = chunk.scale.x * (2.6 + speedHeat * 3.4);
        item.plasma.scale.setScalar(ps);
      }

      if (base.y <= contactY) {
        // 最低點碰到地面：精準吸附到 y = 0 後開始傾倒
        chunk.position.y = contactY;
        base.y = contactY;
        this._land(item);
      } else if (item.fallSpeed > hottestSpeed) {
        hottestSpeed = item.fallSpeed;
        hottest = chunk;
      }
    }

    // 落地後的火堆：繼續冒火與濃煙，慢慢熄掉
    for (let i = this.crashFires.length - 1; i >= 0; i--) {
      const fire = this.crashFires[i];
      fire.life += dt / fire.duration;
      if (fire.life >= 1) {
        this.crashFires.splice(i, 1);
        continue;
      }
      fire.emitTimer = (fire.emitTimer ?? 0) - dt;
      if (fire.emitTimer <= 0) {
        const heat = 1 - fire.life;
        this._emit(this.firePool, fire.pos, { fire: true, spreadScale: 1.6 + heat * 1.6, lift: 0.2 });
        this._emit(this.smokePool, fire.pos, { spreadScale: 2.4 + heat * 1.6, lift: 1.4 + heat });
        if (Math.random() < 0.5 * heat) this._emit(this.darkSmokePool, fire.pos, { spreadScale: 2.8, lift: 2.0 });
        fire.emitTimer = 0.05 + Math.random() * 0.07;
      }
    }

    // 共用點光源：跟著最快的那塊殘骸，落到地面後換成火堆位置
    if (hottest) {
      this.fireLight.visible = true;
      this.fireLight.position.copy(hottest.position);
      this.fireLight.intensity = 40 + Math.min(90, hottestSpeed * 8);
    } else if (this.crashFires.length) {
      this.fireLight.visible = true;
      this.fireLight.position.copy(this.crashFires[0].pos);
      this.fireLight.position.y += 1.5;
      this.fireLight.intensity = 55 * (1 - this.crashFires[0].life);
    } else {
      this.fireLight.visible = false;
      this.fireLight.intensity = 0;
    }

    this._updateParticlePool(this.firePool, dt, time);
    this._updateParticlePool(this.smokePool, dt, time);
    this._updateParticlePool(this.darkSmokePool, dt, time);
    this._updateBlasts(dt);
    this._updateShockwaves(dt);
  }
}
