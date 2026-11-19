import * as THREE from '../vendor/three.module.js';
import { Gear } from './gear.js';
import { HuntRig } from './hunt.js';
import { createSlimeBody, createSlimePool, createSlimeSkirt, makeRadialTexture } from './slime.js';

const TAU = Math.PI * 2;

function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % TAU) - Math.PI;
  if (d < -Math.PI) d += TAU;
  return a + d * t;
}

/** 把角度差包回 -π ~ π，彈簧才不會繞遠路 */
function wrapAngle(a) {
  let d = (a + Math.PI) % TAU;
  if (d < 0) d += TAU;
  return d - Math.PI;
}

/**
 * 把單位球面上的一個方向，換算成軀體著色器裡「壓扁、攤開」之後的表面點。
 * 這樣體內的氣泡與體表的電弧才會真的貼在那灘黏液上，不會浮在球外。
 */
function slimeSurfacePoint(th, ph, out, lift = 1) {
  const sp = Math.sin(ph);
  let x = sp * Math.cos(th);
  let y = Math.cos(ph);
  let z = sp * Math.sin(th);

  y = Math.max(y * 0.54, -0.52) * 1.02;

  const bulge = 1 - THREE.MathUtils.smoothstep(y, -0.70, 0.30);
  const spread = 1 + bulge * 0.85;
  x *= spread;
  z = z * spread * 1.08 + bulge * 0.08;

  out.set(x * lift, y * lift, z * lift);
  return out;
}

/**
 * M2 八爪機械共生體（3D 版）。
 *
 * 現在沒有觸手了：整隻就是一坨黏在地上的半透明機械史萊姆。
 *   - 半透明黏液軀體（slime.js 的著色器球體，底部壓平）
 *   - 從軀體垂到地面的膠質裙擺（slime.js）
 *   - 體內咬合齒輪（gear.js）
 *   - 體內螢光腺體、核心、體表不定期放電閃爍
 *   - 地上的黏液灘、爬行痕跡與接觸陰影
 *
 * 行為：自己挑一個目標 → 用蠕動的節奏爬過去 → 停下來呼吸放電 → 再挑下一個目標。
 */
export class SlimeCreature {
  constructor({ scene, bounds, ripples, sparks, trail, glowTexture, preyHerd, onImpact }) {
    this.scene = scene;
    this.bounds = bounds;
    this.ripples = ripples;
    this.sparks = sparks;
    this.trail = trail;
    this.preyHerd = preyHerd;
    this.onImpact = onImpact;

    this.pos = new THREE.Vector3(0, 0, 0.8);
    this.vel = new THREE.Vector3();
    this.target = new THREE.Vector3(4.2, 0, 1.2);
    this.yaw = 0;
    this.state = 'walk';
    this.idleTimer = 0;

    this.speedBase = 2.05;
    this.walkPhase = 0;
    this.bob = 0;
    this.landSquash = 0;

    this.dischargeTimer = 0.4;
    this.trailTimer = 0;

    // ── 黏液的「拖曳感」狀態 ────────────────────────────────────────
    // 身體的朝向 bodyYaw 會慢半拍才追上移動方向，轉彎時整坨會被拉著走
    this.bodyYaw = 0;
    this.yawRate = 0;
    this.stretch = 0;
    this.wobble = 0;
    this.turnLean = 0;
    this.trailOffset = 0;

    // 滑鼠點擊的目的地（null = 讓牠自己亂逛）
    this.userTarget = null;
    this._markerPulse = 0;

    // 點擊後的「注意到」延遲：牠不會立刻暴衝，而是先愣一下、壓低身體，
    // 再慢慢加速。這是讓互動不要那麼突兀的關鍵。
    this.noticeTimer = 0;
    this.commandBoost = 0;

    // ── 狩獵狀態機 ──────────────────────────────────────────────────
    // phase: idle → attract（吸引）→ drag（托拽）→ compress（壓扁）
    //        → shock（定格爆炸）→ absorb（吸食變大）→ recover
    this.hunt = {
      phase: 'idle',
      t: 0,
      cooldown: 6,
      prey: null,
      impactPrey: null,
      domePower: 0,
      beamPower: 0,
      lastTarget: new THREE.Vector3(),
    };

    // 吸食成長：每次捕食會變大一點（有上限）
    this.feedScale = 1;
    this.feedTarget = 1;
    this.feedPulse = 0;
    this.huntRig = new HuntRig(scene, glowTexture);

    // ── 軀體容器 ────────────────────────────────────────────────────
    this.group = new THREE.Group();
    this.group.position.copy(this.pos);
    scene.add(this.group);

    this.bodyHolder = new THREE.Group();
    this.bodyHolder.position.y = 0.62;
    this.group.add(this.bodyHolder);

    // ── 分裂繁殖 ────────────────────────────────────────────────────
    this.split = { active: false, t: 0, cooldown: 0, spawned: false };
    this.splitSeam = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture ?? makeRadialTexture(256),
        color: 0xeaffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      })
    );
    this.splitSeam.scale.set(0.10, 2.1, 1);
    this.splitSeam.position.y = 0.05;
    this.splitSeam.renderOrder = 9;
    this.splitSeam.visible = false;
    this.bodyHolder.add(this.splitSeam);

    this.bodyRadius = 1.2;
    this.body = createSlimeBody({ radius: this.bodyRadius });
    this.bodyHolder.add(this.body.mesh);

    // 從軀體垂到地面的膠質裙擺，把身體和地上的黏液灘連成一坨
    this.skirt = createSlimeSkirt({ topRadius: 1.45, bottomRadius: 2.35, height: 0.72 });
    this.skirt.mesh.position.y = -0.30;
    this.bodyHolder.add(this.skirt.mesh);

    // ── 體內齒輪 ────────────────────────────────────────────────────
    this.gears = [];
    this.gearRig = new THREE.Group();
    this.gearRig.rotation.set(-0.22, 0.18, 0.08);
    this.bodyHolder.add(this.gearRig);

    const gearDefs = [
      { x: -0.06, y: -0.04, r: 0.46, teeth: 8, spin: 2.4, color: 0x9aa7b4, z: -0.10 },
      { x: 0.30, y: 0.06, r: 0.33, teeth: 6, spin: -3.1, color: 0xb8c4d0, z: 0.12 },
      { x: -0.24, y: 0.16, r: 0.25, teeth: 5, spin: 4.2, color: 0xd98a1f, z: 0.16, emissive: 0x3a1c00 },
      { x: 0.12, y: -0.18, r: 0.20, teeth: 4, spin: -5.4, color: 0xcfd8e3, z: 0.20 },
    ];
    this.gearDrift = [];
    for (let i = 0; i < gearDefs.length; i++) {
      const d = gearDefs[i];
      const gear = new Gear({
        radius: d.r,
        teeth: d.teeth,
        color: d.color,
        spin: d.spin,
        emissive: d.emissive ?? 0x000000,
      });
      gear.mesh.position.set(d.x, d.y, d.z);
      this.gearRig.add(gear.mesh);
      this.gears.push(gear);

      // 每顆齒輪在體內有自己的漂移軌道：不在固定位置，而是慢慢繞、慢慢翻
      this.gearDrift.push({
        base: new THREE.Vector3(d.x, d.y, d.z),
        ampX: 0.10 + Math.random() * 0.16,
        ampY: 0.05 + Math.random() * 0.09,
        ampZ: 0.08 + Math.random() * 0.14,
        speed: 0.22 + Math.random() * 0.26,
        phase: Math.random() * Math.PI * 2,
        tumbleX: 0.35 + Math.random() * 0.5,
        tumbleY: 0.3 + Math.random() * 0.55,
        tumbleZ: 0.2 + Math.random() * 0.4,
      });
    }

    // ── 螢光腺體 + 內部光源 ─────────────────────────────────────────
    const glowTex = glowTexture ?? makeRadialTexture(256);
    this.glands = [];
    const glandDefs = [
      { x: 0.34, y: 0.12, z: 0.26, color: 0x25ffd8, light: 0x2affd5, size: 1.5 },
      { x: -0.36, y: -0.02, z: 0.2, color: 0xff9a2e, light: 0xff8a1f, size: 1.3 },
    ];

    for (const g of glandDefs) {
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.12, 16, 12),
        new THREE.MeshBasicMaterial({
          color: g.color,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      orb.position.set(g.x, g.y, g.z);
      orb.renderOrder = 4;
      this.bodyHolder.add(orb);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTex,
          color: g.color,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
        })
      );
      halo.position.copy(orb.position);
      halo.scale.setScalar(g.size);
      halo.renderOrder = 6;
      this.bodyHolder.add(halo);

      const light = new THREE.PointLight(g.light, 2.6, 4.5, 2);
      light.position.copy(orb.position);
      this.bodyHolder.add(light);

      this.glands.push({ orb, halo, light, base: g.size });
    }

    // 體內核心（暖橘色心跳）
    this.core = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 16, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffb04a,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.core.position.set(-0.05, -0.02, 0.1);
    this.core.renderOrder = 4;
    this.bodyHolder.add(this.core);

    // ── 體表放電閃爍光點（取代觸手上的電光） ──────────────────────
    this.glints = [];
    for (let i = 0; i < 5; i++) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTex,
          color: i % 2 === 0 ? 0x35ffe0 : 0xff9540,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
        })
      );
      sprite.scale.setScalar(0.35);
      sprite.renderOrder = 7;
      this.bodyHolder.add(sprite);
      this.glints.push({ sprite, timer: Math.random() * 1.6, life: 1 });
    }

    // ── 體內慢慢往上升的氣泡 ────────────────────────────────────────
    // 加在軀體 mesh 底下，所以會跟著黏液一起被拉長、扭轉
    this.bubbles = [];
    const bubbleGeo = new THREE.SphereGeometry(1, 8, 6);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xffc37a : 0x8fffe6,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(bubbleGeo, mat);
      mesh.renderOrder = 4;
      this.body.mesh.add(mesh);

      const size = 0.022 + Math.random() * 0.05;
      mesh.scale.setScalar(size);
      this.bubbles.push({
        mesh,
        size,
        baseX: (Math.random() - 0.5) * 1.0,
        baseZ: (Math.random() - 0.5) * 1.0,
        phase: Math.random() * Math.PI * 2,
        speed: 0.16 + Math.random() * 0.22,
        offset: Math.random(),
        wobble: 0.3 + Math.random() * 0.8,
      });
    }

    // ── 體表電弧：偶爾沿著膠體表面爬過去的短閃電 ────────────────────
    this.arcs = [];
    for (let i = 0; i < 3; i++) {
      const positions = new Float32Array(7 * 3);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

      const material = new THREE.LineBasicMaterial({
        color: i % 2 === 0 ? 0x8ffff0 : 0xffa24a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const line = new THREE.Line(geometry, material);
      line.renderOrder = 6;
      line.frustumCulled = false;
      this.body.mesh.add(line);

      this.arcs.push({
        line,
        timer: 0.4 + Math.random() * 2.0,
        life: 1,
      });
    }

    // （觸手已移除）

    // ── 地上的黏液灘 + 接觸陰影 ────────────────────────────────────
    this.pool = createSlimePool({ radius: 3.6 });
    this.pool.mesh.position.set(this.pos.x, 0.012, this.pos.z);
    scene.add(this.pool.mesh);

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0x000000,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      })
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.set(this.pos.x, 0.008, this.pos.z);
    this.shadow.scale.setScalar(8.2);
    this.shadow.renderOrder = 1;
    scene.add(this.shadow);
  }

  /**
   * 使用者點擊地面：立刻把目標換過去。
   * 同時壓一下、抖一下，讓「牠收到了」這件事情有身體感。
   */
  setDestination(x, z) {
    const b = this.bounds;
    this._abortHunt();

    this.target.set(
      THREE.MathUtils.clamp(x, b.x[0], b.x[1]),
      0,
      THREE.MathUtils.clamp(z, b.z[0], b.z[1])
    );
    this.state = 'walk';
    this.idleTimer = 0;
    this.userTarget = this.target.clone();

    // 先「注意到」再動：這段時間牠只會慢慢轉頭、壓低身體，
    // 不會一被點擊就整坨暴衝出去。
    this.noticeTimer = Math.min(0.5, 0.18 + Math.hypot(x - this.pos.x, z - this.pos.z) * 0.016);
    this.commandBoost = 0;

    this.landSquash = 0.5;
    this.wobble = 0.4;
    this.dischargeTimer = 0.6;

    // 回饋留在牠腳邊：地上不再出現目的地小圈圈
    this.ripples.spawn(this.pos, 0x8ffff0);
  }

  /** 射線有沒有打到牠的身體？（點牠 = 分裂，而不是叫牠走路） */
  hitTest(raycaster) {
    if (this.split.active) return false;
    return raycaster.intersectObjects([this.body.mesh, this.skirt.mesh], false).length > 0;
  }

  /** 被點到：從中間拉長、裂開，掉出一隻新的小個體 */
  split() {
    if (this.split.active || this.split.cooldown > 0) return false;

    this._abortHunt();
    this.split.active = true;
    this.split.t = 0;
    this.split.spawned = false;
    this.split.cooldown = 4.5;

    this.userTarget = null;
    this.vel.multiplyScalar(0.12);
    this.state = 'idle';
    this.idleTimer = 1.0;

    this.landSquash = 1.1;
    this.wobble = 1.2;
    this.discharge(1.6);
    return true;
  }

  _abortHunt() {
    if (this.hunt.phase === 'idle') return;
    if (this.hunt.prey) this.preyHerd?.release(this.hunt.prey);
    this.hunt.prey = null;
    this.hunt.impactPrey = null;
    this.hunt.phase = 'idle';
    this.hunt.cooldown = Math.max(this.hunt.cooldown, 3.5);
    this.hunt.domePower = 0;
    this.hunt.beamPower = 0;
    this.huntRig.hideAll();
    this.idleTimer = 0.8;
  }

  /** 漫畫定格結束：獵物破裂爆開、主體進入吸食階段 */
  finalizeImpact() {
    const h = this.hunt;
    if (h.impactPrey) {
      const p = h.impactPrey.holder.position;
      const burstPos = new THREE.Vector3(p.x, 0.45, p.z);
      // 爆炸感再加強：多色火花與漣漪
      this.sparks?.burst(burstPos, 0xffffff, 36);
      this.sparks?.burst(burstPos, 0x66fff0, 26);
      this.sparks?.burst(burstPos, 0xffc36a, 16);
      this.sparks?.burst(burstPos, 0x111111, 18);
      this.ripples?.spawn({ x: p.x, z: p.z }, 0xffffff);
      this.ripples?.spawn({ x: p.x, z: p.z }, 0x66fff0);
      this.preyHerd?.collapse(h.impactPrey, { explode: true });
      h.impactPrey = null;
    }
    if (h.phase === 'shock') {
      h.phase = 'absorb';
      h.t = 0;
    }
  }

  /**
   * 狩獵狀態機（精緻版）。
   *
   * attract → drag → compress → shock(定格爆炸) → absorb(吸食變大) → recover
   */
  _updateHunt(dt, time) {
    const h = this.hunt;

    if (h.phase === 'idle') {
      h.cooldown -= dt;
      if (
        h.cooldown <= 0 &&
        this.preyHerd &&
        this.state === 'idle' &&
        !this.userTarget &&
        !this.split.active &&
        this.noticeTimer <= 0
      ) {
        const prey = this.preyHerd.findHuntable(this.pos, 13);
        if (prey) {
          h.prey = prey;
          this.preyHerd.claim(prey);
          h.phase = 'attract';
          h.t = 0;
          this.idleTimer = 99;
          this.vel.multiplyScalar(0.15);
        } else {
          h.cooldown = 2.0;
        }
      }
      return;
    }

    // 獵物如果中途消失（爆炸定格/吸食/回神階段除外），安全地收手
    if (!h.prey && !['shock', 'absorb', 'recover'].includes(h.phase)) {
      this._abortHunt();
      return;
    }

    h.t += dt;

    const preyPos = h.prey ? h.prey.holder.position : h.lastTarget;
    const aim = new THREE.Vector3(preyPos.x, 0.45, preyPos.z);

    const from = new THREE.Vector3();
    this.core.getWorldPosition(from);

    if (h.phase === 'attract') {
      // 吸引：張開光罩並慢慢把獵物往自己方向拉
      const t = Math.min(1, h.t / 1.0);
      h.domePower = 0.3 + t * 0.75;
      h.beamPower = 0.15 + t * 0.35;
      this.preyHerd.dragTo(h.prey, this.pos.x, this.pos.z, 1 - Math.exp(-dt * 0.55));
      h.lastTarget.set(aim.x, aim.y, aim.z);

      if (h.t >= 1.0) {
        h.phase = 'drag';
        h.t = 0;
      }
    } else if (h.phase === 'drag') {
      // 托拽：光束收緊，用力把獵物拽到身體前方
      const t = Math.min(1, h.t / 1.35);
      h.domePower = 1.0 - t * 0.25;
      h.beamPower = 0.55 + t * 0.45;

      const frontDist = 1.55;
      const tx = this.pos.x + Math.sin(this.yaw) * frontDist;
      const tz = this.pos.z + Math.cos(this.yaw) * frontDist;
      this.preyHerd.dragTo(h.prey, tx, tz, 1 - Math.exp(-dt * (2.2 + t * 2.5)));
      h.lastTarget.set(tx, 0.45, tz);

      this.wobble = Math.max(this.wobble, t * 0.4);

      if (h.t >= 1.35) {
        h.phase = 'compress';
        h.t = 0;
      }
    } else if (h.phase === 'compress') {
      // 壓扁：獵物貼在身體前被擠壓變形
      h.domePower = 0.55;
      h.beamPower = 0.85;

      const frontDist = 1.25;
      const tx = this.pos.x + Math.sin(this.yaw) * frontDist;
      const tz = this.pos.z + Math.cos(this.yaw) * frontDist;
      this.preyHerd.dragTo(h.prey, tx, tz, 1 - Math.exp(-dt * 6.0));
      if (this.preyHerd.setCompress) this.preyHerd.setCompress(h.prey, Math.min(1, h.t / 0.55));
      h.lastTarget.set(tx, 0.42, tz);

      // 主體像咬合一樣擠壓
      const press = Math.sin(h.t * 18) * 0.5 + 0.5;
      this.landSquash = Math.max(this.landSquash, 0.4 + press * 0.5);
      this.wobble = Math.max(this.wobble, 0.5);

      if (h.t >= 0.55) {
        h.phase = 'shock';
        h.t = 0;

        this.huntRig.strike(from, aim.clone());

        const prey = h.prey;
        h.impactPrey = prey;
        h.prey = null;

        this.onImpact?.({ prey });

        this.discharge(2.4);
        this.landSquash = 1.6;
        this.wobble = 1.8;
      }
    } else if (h.phase === 'shock') {
      h.beamPower = 0.12;
      h.domePower = 0;
      // 定格期間 dt=0；finalizeImpact 會推進到 absorb
      if (h.t >= 0.4) {
        h.phase = 'absorb';
        h.t = 0;
      }
    } else if (h.phase === 'absorb') {
      // 吸食：把爆裂能量吸入體內，身體鼓脹變大
      h.beamPower *= Math.exp(-dt * 6);
      h.domePower = 0;

      const t = Math.min(1, h.t / 1.15);
      // 吸入時先鼓起再回落到更大的體型
      const swell = Math.sin(t * Math.PI) * 0.22;
      this.feedPulse = swell;
      this.feedTarget = THREE.MathUtils.clamp(1 + (this.feedTarget - 1) + t * 0.0005, 1, 1.55);
      // 持續往目標體型靠攏（每次捕食增加一點）
      if (h.t < dt * 2) {
        this.feedTarget = Math.min(1.55, this.feedTarget + 0.06);
      }
      this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 2.2));

      this.wobble = Math.max(this.wobble, (1 - t) * 0.5);
      this.dischargeTimer -= dt;
      if (this.dischargeTimer <= 0) {
        this.discharge(0.6);
        this.dischargeTimer = 0.12;
      }

      this.huntRig.aimBeam(from, h.lastTarget, h.beamPower);

      if (h.t >= 1.15) {
        h.phase = 'recover';
        h.t = 0;
        this.huntRig.hideAll();
      }
      return;
    } else if (h.phase === 'recover') {
      h.beamPower *= Math.exp(-dt * 9);
      h.domePower *= Math.exp(-dt * 9);
      this.feedPulse *= Math.exp(-dt * 4);
      this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 3));

      if (h.t >= 0.9) {
        h.phase = 'idle';
        h.cooldown = 7 + Math.random() * 6;
        this.state = 'idle';
        this.idleTimer = 1.0 + Math.random() * 1.2;
        this.huntRig.hideAll();
      }
      return;
    }

    // 光罩與光束的每幀更新
    if (!['shock', 'absorb'].includes(h.phase)) {
      const domeR = h.phase === 'compress' ? 0.95 : 0.78 + h.domePower * 0.15;
      this.huntRig.placeDome(aim, domeR, h.domePower);
    }
    this.huntRig.aimBeam(from, h.phase === 'shock' ? h.lastTarget : aim, h.beamPower);
  }

  /** 分裂動畫：身體左右拉長、中央亮出一道縫，然後彈出新個體 */
  _updateSplit(dt, time) {
    this.split.cooldown = Math.max(0, this.split.cooldown - dt);

    if (!this.split.active) {
      if (this.splitSeam.visible) {
        this.splitSeam.material.opacity *= Math.exp(-dt * 9);
        if (this.splitSeam.material.opacity < 0.02) this.splitSeam.visible = false;
      }
      return;
    }

    this.split.t += dt / 1.05;
    const t = Math.min(1, this.split.t);

    const seam = Math.sin(Math.min(1, t) * Math.PI);
    this.splitSeam.visible = true;
    this.splitSeam.material.opacity = seam * 1.1;
    this.splitSeam.scale.set(0.08 + seam * 0.14, 1.4 + seam * 1.2, 1);

    // 拉到最開的時候，從側面掉出一隻小的
    if (!this.split.spawned && t > 0.42) {
      this.split.spawned = true;

      const rightX = Math.cos(this.yaw);
      const rightZ = -Math.sin(this.yaw);
      const sx = this.pos.x + rightX * 1.15;
      const sz = this.pos.z + rightZ * 1.15;

      this.preyHerd?.spawnOffspring({ x: sx, z: sz }, 0.62);
      this.ripples.spawn({ x: sx, z: sz }, 0xeaffff);
      this.sparks?.burst(new THREE.Vector3(sx, 0.55, sz), 0xeaffff, 12);
      this.discharge(1.5);
    }

    if (t >= 1) {
      this.split.active = false;
      this.splitSeam.visible = false;
      this.userTarget = null;
      this.state = 'idle';
      this.idleTimer = 1.4 + Math.random() * 1.2;
    }
  }

  pickTarget() {
    const b = this.bounds;
    for (let i = 0; i < 10; i++) {
      const x = b.x[0] + Math.random() * (b.x[1] - b.x[0]);
      const z = b.z[0] + Math.random() * (b.z[1] - b.z[0]);
      if (Math.hypot(x - this.pos.x, z - this.pos.z) > 3) {
        this.target.set(x, 0, z);
        this.state = 'walk';
        return;
      }
    }
    this.target.set(b.x[0] + Math.random() * (b.x[1] - b.x[0]), 0, 0);
    this.state = 'walk';
  }

  /** 在身體邊緣放電：火花 + 漣漪 */
  discharge(strength = 1) {
    const a = Math.random() * TAU;
    const r = 2.0 + Math.random() * 0.9;
    const p = new THREE.Vector3(
      this.pos.x + Math.cos(a) * r,
      0.05,
      this.pos.z + Math.sin(a) * r
    );
    const color = Math.random() < 0.3 ? 0xff9540 : 0x35ffe0;
    this.ripples.spawn(p, color);
    this.sparks?.burst(p, color, Math.round(5 * strength));
  }

  /** 重新畫一條貼在黏液表面的短電弧 */
  _regenArc(arc) {
    const attr = arc.line.geometry.attributes.position;
    const p = new THREE.Vector3();

    let th = Math.random() * TAU;
    let ph = 0.35 + Math.random() * (Math.PI - 0.7);
    const dTh = (Math.random() < 0.5 ? -1 : 1) * (0.22 + Math.random() * 0.3);
    const dPh = (Math.random() - 0.5) * 0.22;

    for (let i = 0; i < 7; i++) {
      th += dTh * (0.55 + Math.random() * 0.9);
      ph = THREE.MathUtils.clamp(
        ph + dPh + (Math.random() - 0.5) * 0.22,
        0.22,
        Math.PI - 0.22
      );
      slimeSurfacePoint(th, ph, p, 1.022 + Math.random() * 0.022);
      attr.setXYZ(i, p.x, p.y, p.z);
    }
    attr.needsUpdate = true;
  }

  update(dt, time) {
    const b = this.bounds;

    // 先跑「分裂」與「狩獵」的狀態機：它們會改動 state / 目標
    this._updateSplit(dt, time);
    this._updateHunt(dt, time);

    const hunting = this.hunt.phase !== 'idle';
    const busy = hunting || this.split.active;

    if (this.noticeTimer > 0) this.noticeTimer -= dt;

    // ── 1. 決策：爬向目標 / 停下來休息 ────────────────────────────
    const dx = this.target.x - this.pos.x;
    const dz = this.target.z - this.pos.z;
    const dist = Math.hypot(dx, dz);

    if (busy) {
      // 狩獵或分裂時整坨停住，只剩黏液在原地收縮
      this.vel.multiplyScalar(Math.exp(-dt * 6.5));
    } else if (this.state === 'walk') {
      if (this.noticeTimer > 0) {
        // 被點擊後先「注意到」：不移動，只把身體壓低
        this.vel.multiplyScalar(Math.exp(-dt * 9));
        this.landSquash += (0.5 - this.landSquash) * (1 - Math.exp(-dt * 5));
      } else if (dist < 0.55) {
        this.state = 'idle';
        this.idleTimer = this.userTarget ? 1.6 : 1.2 + Math.random() * 2.2;
        if (this.userTarget) this.userTarget = null;
        this.landSquash = 0.9;
        this.wobble = 0.7;
        this.discharge(1.2);
      } else {
        const desiredSpeed = this.speedBase * (dist < 1.6 ? 0.6 + dist * 0.25 : 1.0);
        const desiredX = (dx / dist) * desiredSpeed;
        const desiredZ = (dz / dist) * desiredSpeed;
        // 起步比較慢、越走越順，避免「一點就跑走」的突兀感
        const k = 1 - Math.exp(-dt * 3.2);
        this.vel.x += (desiredX - this.vel.x) * k;
        this.vel.z += (desiredZ - this.vel.z) * k;
      }
    } else {
      this.vel.multiplyScalar(Math.exp(-dt * 3.2));
      this.idleTimer -= dt;
      if (this.idleTimer <= 0) this.pickTarget();

      // 待機時偶爾在身邊放一下電
      this.dischargeTimer -= dt;
      if (this.dischargeTimer <= 0) {
        this.discharge(0.7);
        this.dischargeTimer = 1.4 + Math.random() * 2.4;
      }
    }

    // ── 2. 位移與邊界 ──────────────────────────────────────────────
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.pos.x = THREE.MathUtils.clamp(this.pos.x, b.x[0], b.x[1]);
    this.pos.z = THREE.MathUtils.clamp(this.pos.z, b.z[0], b.z[1]);

    const speed = Math.hypot(this.vel.x, this.vel.z);
    const speedNorm = Math.min(1, speed / this.speedBase);

    // ── 3. 轉向：身體的朝向慢慢追，才會有「被拖著走」的感覺 ───────
    let yawDelta = 0;
    if (speed > 0.12) {
      const targetYaw = Math.atan2(this.vel.x, this.vel.z);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 2.6));
      yawDelta = wrapAngle(this.yaw - prev);
    } else if (dist > 0.06) {
      // 停著的時候，身體也會慢慢轉向目標
      const targetYaw = Math.atan2(dx, dz);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 1.8));
      yawDelta = wrapAngle(this.yaw - prev);
    }
    this.yawRate = yawDelta / Math.max(dt, 1e-4);

    // 狩獵中：整隻慢慢轉向被抓住的獵物
    if (hunting && this.hunt.prey) {
      const pp = this.hunt.prey.holder.position;
      const targetYaw = Math.atan2(pp.x - this.pos.x, pp.z - this.pos.z);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 3.4));
      this.yawRate = wrapAngle(this.yaw - prev) / Math.max(dt, 1e-4);
    }

    // 身體（齒輪、裙擺）的朝向落後 yaw 一大截：這是黏液的重點
    const lag = wrapAngle(this.yaw - this.bodyYaw);
    this.bodyYaw += lag * (1 - Math.exp(-dt * 1.15));
    this.turnLean +=
      (THREE.MathUtils.clamp(this.yawRate * 0.055, -0.16, 0.16) - this.turnLean) *
      (1 - Math.exp(-dt * 5.0));

    // 移動時整個身體會被「拖」在後面，衝刺越久拉得越長
    const targetStretch = speedNorm * 0.20;
    this.stretch += (targetStretch - this.stretch) * (1 - Math.exp(-dt * 3.0));
    const targetTrail = speedNorm * 0.13;
    this.trailOffset += (targetTrail - this.trailOffset) * (1 - Math.exp(-dt * 2.6));
    // 點擊或落地的果凍餘震
    this.wobble *= Math.exp(-dt * 2.8);

    // ── 4. 蠕動：身體上下起伏 + 往前拉伸（黏液蠕動，不是整塊平移）──
    this.walkPhase += dt * (1.4 + speed * 3.2);
    this.bob =
      Math.sin(this.walkPhase * 2.0) * 0.038 * speedNorm +
      Math.sin(this.walkPhase * 3.1 + 0.8) * 0.018 * speedNorm +
      Math.sin(this.walkPhase * 1.13) * 0.016 +
      Math.sin(time * 1.4) * 0.012;

    this.landSquash = Math.max(0, this.landSquash - dt * 2.6);
    const crawl = Math.sin(this.walkPhase * 2.0);
    const crawl2 = Math.sin(this.walkPhase * 2.0 + 1.2);
    const squash = crawl * 0.075 * speedNorm + this.landSquash * 0.10;

    this.group.position.set(this.pos.x, this.bob, this.pos.z);

    // 容器跟著（落後的）bodyYaw；軀體本身再轉向真正的移動方向，
    // 兩者之間的差就是黏液扭轉、被拖著走的來源
    this.bodyHolder.rotation.y = this.bodyYaw;
    this.bodyHolder.rotation.x = -0.12 * speedNorm + crawl * 0.03 * speedNorm;
    this.bodyHolder.rotation.z = this.turnLean + crawl2 * 0.04 * speedNorm;

    // 吸食後的體型成長（平滑逼近目標）與吞嚥鼓脹
    this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 2.0));
    this.feedPulse *= Math.exp(-dt * 3.5);
    const grow = this.feedScale + this.feedPulse;

    // 史萊姆伸縮：前後拉長、左右收窄，外加果凍晃動與蠕動波
    const stretch = this.stretch + this.wobble * 0.12 + crawl * 0.06 * speedNorm;
    const splitWave = this.split.active ? Math.sin(Math.min(1, this.split.t) * Math.PI) : 0;
    this.body.mesh.rotation.y = wrapAngle(this.yaw - this.bodyYaw);
    this.body.mesh.scale.set(
      this.bodyRadius * grow * (1 - squash * 0.7) * (1 - stretch * 0.55) * (1 + splitWave * 0.6),
      this.bodyRadius * grow * (1 - squash * 1.0) * (1 + this.wobble * 0.06) * (1 - splitWave * 0.26),
      this.bodyRadius * grow * (1 + squash * 0.85) * (1 + stretch) * (1 + splitWave * 0.14)
    );
    // 前後流動感：像黏液一波波往前推
    this.body.mesh.position.set(
      Math.sin(this.walkPhase * 1.7) * 0.03 * speedNorm,
      Math.sin(this.walkPhase * 2.6) * 0.015 * speedNorm,
      -this.trailOffset + crawl * 0.06 * speedNorm
    );

    this.skirt.mesh.scale.set(
      (1 + this.landSquash * 0.18 + splitWave * 0.22 + Math.abs(crawl) * 0.06 * speedNorm) * grow,
      1 * grow,
      (1 + this.landSquash * 0.18 + stretch * 0.9 + splitWave * 0.18) * grow
    );
    this.skirt.mesh.position.z = -this.trailOffset * 1.9 + crawl * 0.04 * speedNorm;

    // ── 5. 著色器 / 機械 / 腺體動畫 ───────────────────────────────
    this.body.uniforms.uTime.value = time;
    this.body.uniforms.uWalk.value = speedNorm;
    this.skirt.uniforms.uTime.value = time;
    this.pool.uniforms.uTime.value = time;

    // 齒輪不再釘在固定位置：整組慢慢轉，每一顆再沿自己的軌道在體內漂
    this.gearRig.rotation.y += dt * 0.05;
    this.gearRig.rotation.x = -0.12 + Math.sin(time * 0.21) * 0.1;

    for (let i = 0; i < this.gears.length; i++) {
      const gear = this.gears[i];
      const d = this.gearDrift[i];
      gear.mesh.position.set(
        d.base.x + Math.sin(time * d.speed + d.phase) * d.ampX,
        d.base.y + Math.sin(time * d.speed * 1.37 + d.phase * 1.7) * d.ampY,
        d.base.z + Math.cos(time * d.speed * 0.81 + d.phase * 2.1) * d.ampZ
      );
      gear.mesh.rotation.x = Math.sin(time * d.tumbleX + d.phase) * 1.1;
      gear.mesh.rotation.y = Math.cos(time * d.tumbleY + d.phase * 1.4) * 1.3;
      gear.update(dt, 1.0);
    }

    const breathe = 1 + Math.sin(time * 2.0) * 0.12;
    for (let i = 0; i < this.glands.length; i++) {
      const g = this.glands[i];
      const pulse = breathe + Math.sin(time * 3.1 + i * 2.0) * 0.1;
      g.orb.scale.setScalar(pulse);
      g.halo.scale.setScalar(g.base * pulse * 1.15);
      g.light.intensity = 2.2 + Math.sin(time * 2.4 + i * 1.7) * 0.8;
    }
    this.core.scale.setScalar(1 + Math.sin(time * 2.6) * 0.16);

    // 體表閃爍：不定時在表面亮起一顆光點
    for (const g of this.glints) {
      g.timer -= dt;
      if (g.life < 1) g.life += dt / 0.18;
      if (g.timer <= 0 && g.life >= 1) {
        g.timer = 0.22 + Math.random() * 1.3;
        g.life = 0;
        const th = Math.random() * TAU;
        const ph = Math.acos(2 * Math.random() - 1);
        // 把球面上的點套用和頂點著色器一樣的「壓扁 + 攤開」，
        // 這樣光點才會貼在那灘黏液真正的表面上，而不是浮在球外
        let sx = Math.sin(ph) * Math.cos(th);
        let sy = Math.cos(ph);
        let sz = Math.sin(ph) * Math.sin(th);
        sy = Math.max(sy * 0.54, -0.52) * 1.02;
        const bulge = 1 - THREE.MathUtils.smoothstep(sy, -0.70, 0.30);
        const spread = 1 + bulge * 0.85;
        g.sprite.position.set(
          sx * spread * this.bodyRadius,
          sy * this.bodyRadius,
          sz * spread * 1.08 * this.bodyRadius
        );
        g.sprite.scale.setScalar(0.16 + Math.random() * 0.34);
      }
      g.sprite.material.opacity = Math.sin(Math.min(1, g.life) * Math.PI) * 0.95;
    }

    // ── 體內氣泡：慢慢從底部升上來、到表面就消失 ──────────────────
    for (const b of this.bubbles) {
      const t = (time * b.speed + b.offset) % 1;
      const fade = Math.sin(t * Math.PI);
      b.mesh.position.set(
        b.baseX * (1 - t * 0.4) + Math.sin(time * b.wobble + b.phase) * 0.045,
        -0.44 + t * 0.78,
        b.baseZ * (1 - t * 0.45) + Math.cos(time * b.wobble * 0.8 + b.phase) * 0.045
      );
      b.mesh.material.opacity = fade * 0.5;
      b.mesh.scale.setScalar(b.size * (0.72 + fade * 0.7));
    }

    // ── 體表電弧：不定時沿著表面爬一小段 ────────────────────────
    for (const arc of this.arcs) {
      arc.timer -= dt;
      if (arc.timer <= 0 && arc.life >= 1) {
        this._regenArc(arc);
        arc.life = 0;
        arc.timer = 0.7 + Math.random() * 1.8;
      }
      if (arc.life < 1) {
        arc.life += dt / 0.16;
        arc.line.material.opacity = Math.sin(Math.min(1, arc.life) * Math.PI) * 0.95;
      }
    }

    // （觸手動畫已移除）

    // 爬行時持續放電
    if (speed > 0.25) {
      this.dischargeTimer -= dt;
      if (this.dischargeTimer <= 0) {
        this.discharge(0.8);
        this.dischargeTimer = 0.5 + Math.random() * 0.9;
      }
    }

    // ── 6. 黏液灘、爬行痕跡與陰影貼地 ─────────────────────────────
    this.pool.mesh.position.set(this.pos.x, 0.012, this.pos.z);
    const poolPulse = (1 + speedNorm * 0.05 + Math.sin(time * 1.25) * 0.012) * this.feedScale;
    this.pool.mesh.scale.setScalar(poolPulse);
    this.shadow.position.set(this.pos.x, 0.008, this.pos.z);
    const shadowScale = 8.2 * this.feedScale * (1 - this.bob * 1.4);
    this.shadow.scale.setScalar(shadowScale);

    if (speed > 0.2) {
      this.trailTimer -= dt;
      if (this.trailTimer <= 0) {
        this.trailTimer = 0.14;
        this.trail?.spawn(this.pos.x, this.pos.z, this.yaw);
      }
    }

    // ── 7. 捕獵光罩 / 光束的收尾 ─────────────────────────────────
    this.huntRig.update(dt, time);
  }
}
