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
 * 把單位球面上的一個方向，換算成水母膠質軀體著色器裡「傘帽 + 外張裙緣」的表面點。
 * 這樣體表的閃光光點與電弧才會貼在水母傘膜表面，不會浮在空氣裡。
 */
function slimeSurfacePoint(th, ph, out, lift = 1) {
  const sp = Math.sin(ph);
  let x = sp * Math.cos(th);
  let y = Math.cos(ph);
  let z = sp * Math.sin(th);

  const rim = 1 - THREE.MathUtils.smoothstep(y, -0.75, 0.35);
  const flare = 1 + rim * 0.44;
  x *= flare;
  z *= flare;

  const topDome = y > 0 ? y * 0.78 : y * 0.48;
  y = Math.max(topDome, -0.45);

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
    this.sound = null; // 由 main.js 注入；聲音開關關閉時不會建立音訊
    this._soundHuntPhase = 'idle';
    this._soundIdleType = 'none';
    this._soundWaveFired = false;

    this.pos = new THREE.Vector3(0, 0, 0.8);
    this.vel = new THREE.Vector3();
    this.target = new THREE.Vector3(4.2, 0, 1.2);
    this.yaw = 0;
    this.state = 'walk';
    this.idleTimer = 0;

    this.speedBase = 2.65;
    this.walkPhase = 0;
    this.pulsePhase = 0;
    this.pulseValue = 0;
    this.thrustPower = 0;
    this.dragLag = 0;
    this.bob = 0;
    this.landSquash = 0;

    // 暫存向量，避免 update() 每幀建立新物件造成 GC 抖動
    this._tmpV1 = new THREE.Vector3();
    this._tmpV2 = new THREE.Vector3();
    this._tmpV3 = new THREE.Vector3();

    // ── 待機特殊行為狀態機（解體重組 / 支高冬眠 / 發波吸引） ─────────
    // 解體是「狀態切換」：按一次散開後會一直維持，直到再按一次才重組。
    this.idleAction = {
      type: 'none', // 'none' | 'disassemble' | 'hibernate' | 'attract'
      mode: 'none', // 解體用：'scatter'（散開）| 'rest'（維持散落）| 'gather'（重組）
      after: null, // 重組完成後要接續的行為（例如 'attract'）
      t: 0,
      duration: 0,
      cooldown: 4.0,
      nextIdx: 0,
      burstDone: false,
      snapDone: false,
      wakeDone: false,
      waveTimer: 0,
      reformDone: false,
      bursting: false,
      burstFired: false,
      burstT: 0,
    };
    this.dormantPower = 0;
    this.ballPower = 0;
    this.scatterPower = 0;
    this.beaconPower = 0;
    this.ambushPower = 0;
    this.scatterOffset = 0;
    this.pendingMove = null;

    // 發波時的肢體動作：waveShape 為「吸氣收緊（+1）↔ 綻放外張（-0.6）」的連續值
    this.waveShape = 0;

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
    this.bodyHolder.position.y = 0.68;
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

    this.bodyRadius = 1.18;
    this.body = createSlimeBody({ radius: this.bodyRadius });
    this.bodyHolder.add(this.body.mesh);

    // 水母內傘曳尾薄紗：藏進傘帽下緣、無接縫且隨游動往後拖曳
    this.skirt = createSlimeSkirt({ topRadius: 0.82, bottomRadius: 1.52, height: 0.74 });
    this.skirt.mesh.position.y = -0.34;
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
      const sd = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        0.35 + Math.random() * 0.9,
        (Math.random() - 0.5) * 2
      ).normalize();
      this.gearDrift.push({
        base: new THREE.Vector3(d.x, d.y, d.z),
        scatterDir: sd,
        scatterDist: 1.35 + Math.random() * 0.9,
        ampX: 0.10 + Math.random() * 0.16,
        ampY: 0.05 + Math.random() * 0.09,
        ampZ: 0.08 + Math.random() * 0.14,
        speed: 0.22 + Math.random() * 0.26,
        phase: Math.random() * Math.PI * 2,
        tumbleX: 0.35 + Math.random() * 0.5,
        tumbleY: 0.3 + Math.random() * 0.55,
        tumbleZ: 0.2 + Math.random() * 0.4,
        land: new THREE.Vector3(sd.x * 2.2, -0.60 + Math.random() * 0.06, sd.z * 2.2),
        landSpinX: (Math.random() - 0.5) * Math.PI * 2,
        landSpinY: (Math.random() - 0.5) * Math.PI * 2,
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

      this.glands.push({
        orb,
        halo,
        light,
        base: g.size,
        basePos: new THREE.Vector3(g.x, g.y, g.z),
        scatterDir: new THREE.Vector3(g.x >= 0 ? 1 : -1, 0.55, (Math.random() - 0.5) * 1.2).normalize(),
        land: new THREE.Vector3(
          (g.x >= 0 ? 1 : -1) * (1.8 + Math.random() * 0.7),
          -0.58 + Math.random() * 0.05,
          (Math.random() - 0.5) * 2.6
        ),
      });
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
    this.coreBasePos = new THREE.Vector3(-0.05, -0.02, 0.1);
    this.coreLand = new THREE.Vector3(0.75, -0.55, -0.45);
    this.core.position.copy(this.coreBasePos);
    this.core.renderOrder = 4;
    this.bodyHolder.add(this.core);

    // ── 解體四散用的黏液碎片（平時隱藏，解體時彈射懸浮） ────────────
    this.shards = [];
    const shardGeo = new THREE.IcosahedronGeometry(0.16, 1);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: i % 3 === 0 ? 0x164a46 : 0x0d1b1e,
        emissive: i % 2 === 0 ? 0x10685c : 0x5c2b0a,
        emissiveIntensity: 0.85,
        roughness: 0.22,
        metalness: 0.35,
        transparent: true,
        opacity: 0.88,
      });
      const mesh = new THREE.Mesh(shardGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 6;
      this.bodyHolder.add(mesh);

      const ang = (i / 10) * TAU + Math.random() * 0.4;
      const dist = 1.25 + Math.random() * 1.45;
      this.shards.push({
        mesh,
        dir: new THREE.Vector3(Math.cos(ang), 0.28 + Math.random() * 0.75, Math.sin(ang)).normalize(),
        dist,
        // 落地點：以身體中心為原點，往外散開後落到地面（bodyHolder 原點高度 0.68）
        land: new THREE.Vector3(
          Math.cos(ang) * dist,
          -0.60 + Math.random() * 0.05,
          Math.sin(ang) * dist
        ),
        arc: 0.45 + Math.random() * 0.55,
        spinX: (Math.random() - 0.5) * 7.5,
        spinY: (Math.random() - 0.5) * 8.5,
        baseScale: 0.65 + Math.random() * 0.75,
        phase: Math.random() * TAU,
      });
    }

    // ── 發波吸引用的地面共振環（可以擴散到很遠，吸引小生物） ──────
    // 一次「發波」會連續打出好幾道，池子留 8 個才有餘裕錯開
    this.waveRings = [];
    const waveGeo = new THREE.RingGeometry(0.90, 1.0, 64);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0x35ffe0 : 0xffb35c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(waveGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 4;
      scene.add(mesh);
      this.waveRings.push({ mesh, life: 1, duration: 1, maxScale: 8, delay: 0 });
    }
    this.waveCursor = 0;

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

    // ── 支高冬眠用的「根腳」：長腳像樹根一樣插進地面，把身體撐高 ──
    // 每隻腳都是上粗下細的錐形，底部再長出兩根貼地的小根鬚。
    this.legs = [];
    const legGeo = new THREE.CylinderGeometry(0.075, 0.016, 1, 5, 1, true);
    legGeo.translate(0, -0.5, 0);
    const legMat = new THREE.MeshStandardMaterial({
      color: 0x0a1315,
      emissive: 0x0b3f39,
      emissiveIntensity: 0.5,
      roughness: 0.3,
      metalness: 0.45,
      transparent: true,
      opacity: 0.96,
    });
    const rootGeo = new THREE.CylinderGeometry(0.018, 0.003, 1, 4, 1, true);
    rootGeo.translate(0, -0.5, 0);
    const rootMat = new THREE.MeshStandardMaterial({
      color: 0x091113,
      emissive: 0x0d5a51,
      emissiveIntensity: 0.75,
      roughness: 0.38,
      metalness: 0.35,
      transparent: true,
      opacity: 0.9,
    });

    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * TAU + 0.28;
      const ring = i % 2 === 0 ? 0.52 : 0.7;
      const spread = 1.55 + (i % 2) * 0.42 + Math.random() * 0.35;
      const footAng = ang + (i % 2 === 0 ? -0.2 : 0.2) + (Math.random() - 0.5) * 0.16;

      const legMesh = new THREE.Mesh(legGeo, legMat);
      legMesh.visible = false;
      legMesh.castShadow = true;
      legMesh.renderOrder = 3;
      this.group.add(legMesh);

      const rootlets = [];
      for (let j = 0; j < 2; j++) {
        const rAng = footAng + (j === 0 ? -0.58 : 0.58) + (Math.random() - 0.5) * 0.25;
        const rMesh = new THREE.Mesh(rootGeo, rootMat);
        rMesh.visible = false;
        this.group.add(rMesh);
        rootlets.push({
          mesh: rMesh,
          dir: new THREE.Vector3(Math.cos(rAng), -0.18, Math.sin(rAng)).normalize(),
          len: 0.26 + Math.random() * 0.22,
        });
      }

      this.legs.push({
        mesh: legMesh,
        hip: new THREE.Vector3(Math.cos(ang) * ring, 0, Math.sin(ang) * ring),
        foot: new THREE.Vector3(Math.cos(footAng) * spread, 0, Math.sin(footAng) * spread),
        rootlets,
      });
    }
    this._legDown = new THREE.Vector3(0, -1, 0);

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
   * 使用者點擊或拖曳地面：把目標換過去。
   * 只有「從待機初次被叫醒」時會做一個極短的蓄力反應，拖曳過程不再重設煞車，保持游動流暢。
   */
  setDestination(x, z, { isDrag = false } = {}) {
    // 解體狀態下先快速重組，再走到玩家點的位置（不會瞬間把零件收回去）
    if (this.idleAction.type === 'disassemble') {
      const a = this.idleAction;
      if (a.mode !== 'gather') {
        a.mode = 'gather';
        a.t = 0;
        a.gatherFrom = this.scatterOffset;
        this.sound?.disassemble('gather');
      }
      a.after = null;
      this.pendingMove = { x, z, isDrag };
      return;
    }

    const b = this.bounds;
    this._abortHunt();
    this._abortIdleAction();

    const wasIdle = this.state !== 'walk';
    this.target.set(
      THREE.MathUtils.clamp(x, b.x[0], b.x[1]),
      0,
      THREE.MathUtils.clamp(z, b.z[0], b.z[1])
    );
    this.state = 'walk';
    this.idleTimer = 0;
    this.userTarget = this.target.clone();

    if (!isDrag && wasIdle) {
      // 極短的蓄力頓點，緊接著立刻進入水母傘帽收縮噴射
      this.noticeTimer = 0.06;
      this.pulsePhase = 0.28;
      this.landSquash = 0.35;
      this.wobble = 0.35;
      this.ripples.spawn(this.pos, 0x8ffff0);
    } else if (!isDrag) {
      this.ripples.spawn(this.pos, 0x8ffff0);
    }
  }

  /** 射線有沒有打到牠的身體？（點牠 = 分裂，而不是叫牠走路） */
  hitTest(raycaster) {
    if (this.split.active) return false;
    if (this.idleAction.type === 'disassemble') return false;
    return raycaster.intersectObjects([this.body.mesh, this.skirt.mesh], false).length > 0;
  }

  /** 被點到：從中間拉長、裂開，掉出一隻新的小個體 */
  split() {
    if (this.split.active || this.split.cooldown > 0) return false;

    this._abortHunt();
    this._abortIdleAction();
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
    this.sound?.split();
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

  /** 主動啟動某種待機特殊行為（按鍵 1/2/3 切換；同一個行為再按一次即離場） */
  startIdleAction(type) {
    if (this.split.active) return false;
    const a = this.idleAction;

    // 按 1：解體 / 重組的狀態切換。散開後不會自己復原，直到再按一次。
    if (type === 'disassemble') {
      if (a.type === 'disassemble') {
        if (a.mode === 'scatter' || a.mode === 'rest') {
          a.mode = 'gather';
          a.t = 0;
          a.gatherFrom = this.scatterOffset;
          this.sound?.disassemble('gather');
        }
        // 手動按 1 一律取消「重組後要接什麼」的排程，避免動作自己接下去
        a.after = null;
        this.pendingMove = null;
        return true;
      }

      this._abortHunt();
      this._abortIdleAction();

      this.state = 'idle';
      this.userTarget = null;
      this.idleTimer = 1e6;
      this.vel.multiplyScalar(0.08);

      a.type = 'disassemble';
      a.mode = 'scatter';
      a.after = null;
      a.gatherFrom = 0;
      a.t = 0;
      a.duration = 1e6;
      a.burstDone = false;
      a.snapDone = false;
      a.reformDone = false;
      a.bursting = false;
      a.burstFired = false;
      a.burstT = 0;
      this.beaconPower = 0;
      this.waveShape = 0;
      this.sound?.disassemble('windup');
      return true;
    }

    // 正在解體時按 2 或 3：先把零件吸回來重組，完成後直接接續該行為
    if (a.type === 'disassemble') {
      if (a.mode !== 'gather') {
        a.mode = 'gather';
        a.t = 0;
        a.gatherFrom = this.scatterOffset;
        this.sound?.disassemble('gather');
      }
      a.after = type;
      this.pendingMove = null;
      return true;
    }

    // 按 2／3 是同一個狀態的第二次按下 → 開始離場，不會再自己倒數結束。
    if (a.type === 'hibernate') {
      if (type === 'hibernate') {
        if (a.mode === 'exit') {
          a.mode = 'enter';
          a.enterFrom = this.dormantPower;
          a.wakeDone = false;
          a.t = 0;
          this.sound?.hibernate('enter');
        } else {
          a.mode = 'exit';
          a.exitFrom = this.dormantPower;
          a.wakeDone = false;
          a.t = 0;
          this.sound?.hibernate('exit');
        }
        return true;
      }
      this._abortIdleAction();
      return this.startIdleAction(type);
    }

    if (a.type === 'attract') {
      if (type === 'attract') {
        if (a.mode === 'exit') {
          a.mode = 'enter';
          a.enterFrom = this.beaconPower;
          a.reformDone = true;
          a.bursting = false;
          a.t = 0;
          a.waveTimer = 0.55;
          this.sound?.attract('enter');
        } else {
          a.mode = 'exit';
          a.exitFrom = this.beaconPower;
          a.bursting = false;
          a.waveShape = 0;
          a.t = 0;
          this.sound?.attract('exit');
        }
        return true;
      }
      this._abortIdleAction();
      return this.startIdleAction(type);
    }

    this._abortHunt();
    this._abortIdleAction();

    if (type !== 'hibernate' && type !== 'attract') return false;

    this.state = 'idle';
    this.userTarget = null;
    this.idleTimer = 1e6;
    this.vel.multiplyScalar(0.08);

    a.type = type;
    a.mode = 'enter';
    a.after = null;
    a.t = 0;
    a.duration = 1e6;
    a.enterFrom = 0;
    a.exitFrom = 0;
    a.burstDone = false;
    a.snapDone = false;
    a.wakeDone = false;
    a.waveTimer = 0;
    a.reformDone = false;
    a.bursting = false;
    a.burstFired = false;
    a.burstT = 0;
    this.waveShape = 0;
    if (type === 'hibernate') {
      this.sound?.hibernate('enter');
    } else if (type === 'attract') {
      // 發波吸引：等開場「縮球→綻放」完成後再開始第一組波
      a.waveTimer = 0.85;
      this.sound?.attract('enter');
    }
    return true;
  }

  _abortIdleAction() {
    const a = this.idleAction;
    if (a.type === 'none') return;
    // 被點擊、分裂或其他行為打斷時，也要讓聲音收尾，不要突然斷掉。
    if (a.type === 'hibernate' && a.mode !== 'exit') this.sound?.hibernate('exit');
    if (a.type === 'attract' && a.mode !== 'exit') this.sound?.attract('exit');
    a.type = 'none';
    a.mode = 'none';
    a.after = null;
    a.t = 0;
    for (const s of this.shards) s.mesh.visible = false;
    a.cooldown = Math.max(a.cooldown, 3.5);
  }

  /**
   * 待機特殊行為狀態機：
   *   1. disassemble：解體四散落地 → 維持散落（狀態切換）→ 再按一次才重組
   *   2. hibernate：長出根腳插地 → 把自己撐高 → 硬化暗沉休眠 → 甦醒收腳
   *   3. attract：重組身體 → 打出地面共振波 → 吸引周遭小生物靠近
   */
  _updateIdleAction(dt, time, busy) {
    const a = this.idleAction;

    // 發波的肢體動作只在 attract 時驅動；其餘時間平滑收回
    if (a.type !== 'attract') {
      this.waveShape *= Math.exp(-dt * 6);
    }

    // 非待機或忙碌中：平滑退回常態數值
    if (busy || this.state !== 'idle') {
      if (a.type !== 'none') this._abortIdleAction();
      const fade = Math.exp(-dt * 6.0);
      this.dormantPower *= fade;
      this.ballPower *= fade;
      this.scatterPower *= fade;
      this.beaconPower *= fade;
      this.ambushPower *= fade;
      this.scatterOffset *= fade;
      return;
    }

    if (a.type === 'none') {
      const fade = Math.exp(-dt * 5.0);
      this.dormantPower *= fade;
      this.ballPower *= fade;
      this.scatterPower *= fade;
      this.beaconPower *= fade;
      this.ambushPower *= fade;
      this.scatterOffset *= fade;
      // 三種待機行為都改成按鍵切換，待機時不再自動輪替。
      return;
    }

    a.t += dt;
    const t = a.t;

    if (a.type === 'disassemble') {
      this.dormantPower *= Math.exp(-dt * 6);
      this.beaconPower *= Math.exp(-dt * 6);
      this.ambushPower *= Math.exp(-dt * 6);

      if (a.mode === 'scatter') {
        if (t < 0.5) {
          // 階段 1：過熱顫抖蓄壓
          const p = t / 0.5;
          this.wobble = Math.max(this.wobble, p * 0.55);
          this.scatterOffset = 0;
          this.scatterPower = 0;
          this.ballPower = 0;
        } else {
          // 階段 2：炸開，零件往四面八方飛出並掉到地面
          if (!a.burstDone) {
            a.burstDone = true;
            this.sound?.disassemble('burst');
            this.discharge(1.8);
            this.sparks?.burst(this._tmpV1.set(this.pos.x, 0.7, this.pos.z), 0x35ffe0, 22);
            this.sparks?.burst(this._tmpV1.set(this.pos.x, 0.7, this.pos.z), 0xff9540, 14);
            this.ripples.spawn(this.pos, 0x8ffff0);
          }
          const p = Math.min(1, (t - 0.5) / 1.4);
          this.scatterOffset = 1 - Math.pow(1 - p, 2.2);
          this.scatterPower = THREE.MathUtils.smoothstep(p, 0, 0.16);
          this.ballPower = 0;

          if (p >= 0.995) {
            // 落地完成：進入「維持散落」狀態，不會自己重組
            a.mode = 'rest';
            a.t = 0;
            this.scatterOffset = 1;
            this.scatterPower = 1;
          }
        }
      } else if (a.mode === 'rest') {
        // 維持解體：主體消失，零件靜靜躺在草地上，直到再按一次
        this.scatterOffset = 1;
        this.scatterPower = 1;
        this.ballPower = 0;
      } else if (a.mode === 'gather') {
        // 階段 3：磁流體吸聚，零件從地面飛回、縮成小球後恢復水母
        const p = Math.min(1, t / 1.05);
        const e = p * p * (3 - 2 * p);
        const from = a.gatherFrom ?? 1;
        this.scatterOffset = from * (1 - e);
        this.scatterPower = from * (1 - p * 0.9);
        this.ballPower = THREE.MathUtils.smoothstep(p, 0.52, 0.96) * 0.92;

        if (p >= 1) {
          const after = a.after;
          const pending = this.pendingMove;
          this.pendingMove = null;
          this._abortIdleAction();
          a.cooldown = 6.5 + Math.random() * 4.0;
          this.idleTimer = 1.6;
          this.landSquash = 1.0;
          this.wobble = 0.9;
          this.sound?.disassemble('reform');
          this.discharge(1.2);
          this.ripples.spawn(this.pos, 0xeaffff);

          if (pending) {
            this.setDestination(pending.x, pending.z, { isDrag: pending.isDrag });
          } else if (after) {
            this.startIdleAction(after);
          }
        }
      }

      // 四散黏液碎片：先拋物線飛出，再落到地面躺好
      const k = this.scatterOffset;
      const showShards = k > 0.02;
      for (const s of this.shards) {
        s.mesh.visible = showShards;
        if (!showShards) continue;

        const arc = Math.sin(k * Math.PI) * s.arc;
        const slide = 0.07 * k * (1 - k);
        const rest = k > 0.98 ? 0 : 1;
        s.mesh.position.set(
          s.land.x * k + Math.sin(time * 1.9 + s.phase) * slide,
          s.land.y * k + arc + Math.cos(time * 1.5 + s.phase) * 0.006 * rest,
          s.land.z * k + Math.cos(time * 1.7 + s.phase) * slide
        );
        s.mesh.rotation.x = s.spinX * k + Math.sin(time * 0.8 + s.phase) * 0.05 * rest;
        s.mesh.rotation.y = s.spinY * k;
        s.mesh.scale.setScalar(s.baseScale * Math.min(1, 0.3 + k * 1.1));
      }
    } else if (a.type === 'hibernate') {
      this.ballPower *= Math.exp(-dt * 6);
      this.scatterPower *= Math.exp(-dt * 6);
      this.scatterOffset *= Math.exp(-dt * 6);
      this.beaconPower *= Math.exp(-dt * 6);
      this.ambushPower *= Math.exp(-dt * 6);

      // 根腳先伸出去插地，再把身體推高；進入 hold 後就維持到再按一次 2。
      if (a.mode === 'enter') {
        const p = Math.min(1, t / 1.45);
        const from = a.enterFrom ?? 0;
        this.dormantPower = from + (1 - from) * THREE.MathUtils.smoothstep(p, 0, 1);
        if (p >= 1) {
          this.dormantPower = 1;
          a.mode = 'hold';
          a.t = 0;
        }
      } else if (a.mode === 'hold') {
        this.dormantPower = 1;
      } else if (a.mode === 'exit') {
        const p = Math.min(1, t / 1.45);
        const from = a.exitFrom ?? 1;
        this.dormantPower = from * (1 - THREE.MathUtils.smoothstep(p, 0, 1));
        if (!a.wakeDone && p > 0.18) {
          a.wakeDone = true;
          this.ripples.spawn(this.pos, 0x35ffe0);
          this.wobble = 0.5;
        }
        if (p >= 1) {
          this.dormantPower = 0;
          this._abortIdleAction();
          this.idleTimer = 1.6;
        }
      }
    } else if (a.type === 'attract') {
      this.dormantPower *= Math.exp(-dt * 6);
      this.scatterPower *= Math.exp(-dt * 6);
      this.scatterOffset *= Math.exp(-dt * 6);
      this.ambushPower *= Math.exp(-dt * 6);

      if (a.mode === 'enter') {
        // 開場先把身體縮成緊實小球，再「綻放」成共鳴杯狀。
        if (!a.reformDone) {
          this.ballPower = (1 - THREE.MathUtils.smoothstep(t, 0.18, 0.95)) * 0.95;
          if (t > 0.9) {
            a.reformDone = true;
            this.ripples.spawn(this.pos, 0x8ffff0);
            this.sparks?.burst(this._tmpV1.set(this.pos.x, 1.35, this.pos.z), 0x8ffff0, 16);
          }
        } else {
          this.ballPower *= Math.exp(-dt * 5);
        }

        const from = a.enterFrom ?? 0;
        this.beaconPower = from + (1 - from) * THREE.MathUtils.smoothstep(t / 0.7, 0, 1);
        if (t >= 0.95) {
          this.ballPower = 0;
          a.mode = 'hold';
          a.t = 0;
        }
      } else if (a.mode === 'hold') {
        this.ballPower *= Math.exp(-dt * 5);
        this.beaconPower = 1;
      } else if (a.mode === 'exit') {
        this.ballPower *= Math.exp(-dt * 5);
        const from = a.exitFrom ?? 1;
        this.beaconPower = from * (1 - THREE.MathUtils.smoothstep(t / 1.0, 0, 1));
        if (t >= 1.0) {
          this.beaconPower = 0;
          this._abortIdleAction();
          this.idleTimer = 1.5;
        }
      }

      // 發波動作只在進入 hold 之後持續；exit 時停止再觸發。
      if (a.mode === 'hold' || (a.mode === 'enter' && t > 0.85)) {
        this._updateAttractBurst(dt, a);
      }

      if (this.beaconPower > 0.2 && a.mode !== 'exit') {
        this.preyHerd?.attractByWave(this.pos.x, this.pos.z, 17.0, 2.9, dt);
      }
    }
  }

  /** 發波吸引的肢體節奏：吸氣收緊 → 綻放釋放 → 回穩（單一連續值，不跳幀）。 */
  _updateAttractBurst(dt, a) {
    a.waveTimer -= dt;
    if (a.waveTimer <= 0 && !a.bursting && this.beaconPower > 0.25) {
      a.bursting = true;
      a.burstFired = false;
      a.burstT = 0;
    }
    if (!a.bursting) return;

    a.burstT += dt;
    const bt = a.burstT;
    if (bt < 0.45) {
      // 吸氣：傘帽與裙緣慢慢收緊（0 → 1）。
      this.waveShape = THREE.MathUtils.smoothstep(bt / 0.45, 0, 1);
      return;
    }

    if (!a.burstFired) {
      // 收緊到最緊的那一刻，把這一組波甩出去。
      a.burstFired = true;
      const waves = [
        { delay: 0.0, scale: 1.0, life: 1.9 },    // 第一道：最大、最慢
        { delay: 0.18, scale: 0.88, life: 1.45 }, // 第二道：縮小、加速追上
        { delay: 0.36, scale: 0.76, life: 1.05 }, // 第三道：最小、最快
      ];
      for (const w of waves) {
        this._spawnBeaconWave(w.delay, w.scale, w.life);
      }
      this.discharge(1.0);
      this.wobble = Math.max(this.wobble, 0.22);
      a.waveTimer = 2.6 + Math.random() * 0.8;
    }

    // 釋放：0.25 秒內由收緊（1）連續過渡到外張（-0.6）。
    const p = Math.min(1, (bt - 0.45) / 0.25);
    if (p < 1) {
      this.waveShape = 1 - THREE.MathUtils.smoothstep(p, 0, 1) * 1.6;
      return;
    }

    // 回穩：0.7 秒內從外張平滑回到中性。
    const q = Math.min(1, (bt - 0.70) / 0.7);
    this.waveShape = -0.6 * (1 - THREE.MathUtils.smoothstep(q, 0, 1));
    if (q >= 1) {
      a.bursting = false;
      a.burstFired = false;
      this.waveShape = 0;
    }
  }

  /** 打出一圈從身體擴散出去的地面共振波；delay 錯開時間、lifetime 越短跑越快 */
  _spawnBeaconWave(delay = 0, scaleMul = 1, lifetime = 1.75) {
    const item = this.waveRings[this.waveCursor];
    this.waveCursor = (this.waveCursor + 1) % this.waveRings.length;

    item.mesh.position.set(this.pos.x, 0.045, this.pos.z);
    item.mesh.material.color.setHex(this.waveCursor % 2 === 0 ? 0x35ffe0 : 0xffb35c);
    item.mesh.material.opacity = delay > 0 ? 0 : 0.7;
    item.mesh.scale.setScalar(0.5);
    item.mesh.visible = delay <= 0;
    item.delay = delay;
    item.life = 0;
    item.duration = lifetime;
    item.maxScale = 19.0 * scaleMul;

    if (delay <= 0) this.ripples.spawn(this.pos, 0xffb35c);
  }

  /** 更新地面共振波：延遲上場、向外擴散、逐漸變淡 */
  _updateBeaconWaves(dt) {
    for (const item of this.waveRings) {
      if (!item.mesh.visible && item.delay <= 0) continue;

      // 同一組波會錯開時間登場，輪到它才亮起來
      if (item.delay > 0) {
        item.delay -= dt;
        if (item.delay > 0) continue;
        item.delay = 0;
        item.life = 0;
        item.mesh.visible = true;
        item.mesh.material.opacity = 0.7;
        this.ripples.spawn(this.pos, 0xffb35c);
      }

      item.life += dt / item.duration;
      if (item.life >= 1) {
        item.mesh.visible = false;
        continue;
      }
      const t = item.life;
      item.mesh.scale.setScalar(0.5 + t * item.maxScale);
      item.mesh.material.opacity = Math.pow(1 - t, 1.35) * 0.62;
    }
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
        this.idleAction.type === 'none' &&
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
    const aim = this._tmpV1.set(preyPos.x, 0.45, preyPos.z);

    const from = this._tmpV2;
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
    const r = 1.8 + Math.random() * 0.8;
    const p = this._tmpV1.set(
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
    const p = this._tmpV1;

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

    // 先跑「分裂」、「狩獵」與「待機特殊動作」的狀態機
    this._updateSplit(dt, time);
    this._updateHunt(dt, time);

    const hunting = this.hunt.phase !== 'idle';
    const busy = hunting || this.split.active;
    this._updateIdleAction(dt, time, busy);
    this._updateBeaconWaves(dt);

    if (this.hunt.phase !== this._soundHuntPhase) {
      this._soundHuntPhase = this.hunt.phase;
      this.sound?.hunt(this.hunt.phase);
    }
    // 冬眠與誘捕的進場／離場音效已在 startIdleAction / _abortIdleAction 觸發，
    // 這裡只同步狀態，避免同一段聲音重複播放。
    this._soundIdleType = this.idleAction.type;
    if (this.idleAction.burstFired && !this._soundWaveFired) this.sound?.pulse();
    this._soundWaveFired = this.idleAction.burstFired;

    if (this.noticeTimer > 0) this.noticeTimer -= dt;

    // ── 1. 決策與水母傘帽推進節奏（收縮噴射 → 滑行舒張） ───────────
    const dx = this.target.x - this.pos.x;
    const dz = this.target.z - this.pos.z;
    const dist = Math.hypot(dx, dz);

    let targetPulse = 0;
    let targetThrust = 0;

    if (busy) {
      // 狩獵或分裂時停住，傘帽配合緊繃收束
      this.vel.multiplyScalar(Math.exp(-dt * 6.5));
      this.pulsePhase += dt * 3.0;
      targetPulse = Math.sin(this.pulsePhase) * 0.45;
    } else if (this.state === 'walk') {
      if (this.noticeTimer > 0) {
        // 極短的蓄力頓點：微微往下壓準備彈射
        this.vel.multiplyScalar(Math.exp(-dt * 8.0));
        targetPulse = -0.55;
      } else if (dist < 0.55) {
        this.state = 'idle';
        this.idleTimer = this.userTarget ? 1.6 : 1.2 + Math.random() * 2.2;
        if (this.userTarget) this.userTarget = null;
        this.landSquash = 0.7;
        this.wobble = 0.65;
        this.discharge(1.2);
      } else {
        // 水母脈衝推進週期：~0.9 拍/秒，收縮快、舒張慢
        this.pulsePhase += dt * 5.2;
        targetPulse = THREE.MathUtils.clamp(
          Math.sin(this.pulsePhase) + 0.22 * Math.sin(this.pulsePhase * 2.0),
          -1,
          1
        );
        // 推進噴射峰值落在傘帽收縮最緊的那段
        targetThrust = Math.pow(Math.max(0, Math.sin(this.pulsePhase - 0.35)), 1.5);

        const arriveScale = dist < 1.8 ? 0.38 + (dist / 1.8) * 0.62 : 1.0;
        const desiredSpeed = this.speedBase * (0.45 + 0.95 * targetThrust) * arriveScale;
        const desiredX = (dx / dist) * desiredSpeed;
        const desiredZ = (dz / dist) * desiredSpeed;

        // 噴射瞬間反應靈敏、滑行階段靠水的阻力柔和減速
        const accelK = 1 - Math.exp(-dt * (4.4 + targetThrust * 4.6));
        this.vel.x += (desiredX - this.vel.x) * accelK;
        this.vel.z += (desiredZ - this.vel.z) * accelK;
      }
    } else {
      // 待機時靠水感阻力滑停，傘帽維持輕柔的水母呼吸脈動
      this.vel.multiplyScalar(Math.exp(-dt * 2.6));
      this.pulsePhase += dt * (this.dormantPower > 0.3 ? 0.4 : 1.9);
      targetPulse = Math.sin(this.pulsePhase) * 0.26 * (1 - this.dormantPower * 0.9);
      if (this.idleAction.type === 'none') {
        this.idleTimer -= dt;
        if (this.idleTimer <= 0) this.pickTarget();

        // 待機時偶爾在身邊放一下電
        this.dischargeTimer -= dt;
        if (this.dischargeTimer <= 0) {
          this.discharge(0.7);
          this.dischargeTimer = 1.4 + Math.random() * 2.4;
        }
      }
    }

    this.pulseValue += (targetPulse - this.pulseValue) * (1 - Math.exp(-dt * 10));
    this.thrustPower += (targetThrust - this.thrustPower) * (1 - Math.exp(-dt * 9));

    // ── 2. 位移與邊界 ──────────────────────────────────────────────
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.sound?.move(dt, this.vel.length());
    this.pos.x = THREE.MathUtils.clamp(this.pos.x, b.x[0], b.x[1]);
    this.pos.z = THREE.MathUtils.clamp(this.pos.z, b.z[0], b.z[1]);

    const speed = Math.hypot(this.vel.x, this.vel.z);
    const speedNorm = Math.min(1, speed / this.speedBase);
    this.dragLag += (speedNorm - this.dragLag) * (1 - Math.exp(-dt * 4.2));

    // ── 3. 轉向：主方向流暢轉向，軀體與曳尾帶柔和彈簧延遲 ─────────
    let yawDelta = 0;
    if (speed > 0.12) {
      const targetYaw = Math.atan2(this.vel.x, this.vel.z);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 4.4));
      yawDelta = wrapAngle(this.yaw - prev);
    } else if (dist > 0.06) {
      const targetYaw = Math.atan2(dx, dz);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 2.6));
      yawDelta = wrapAngle(this.yaw - prev);
    }
    this.yawRate = yawDelta / Math.max(dt, 1e-4);

    // 狩獵中：整隻慢慢轉向被抓住的獵物
    if (hunting && this.hunt.prey) {
      const pp = this.hunt.prey.holder.position;
      const targetYaw = Math.atan2(pp.x - this.pos.x, pp.z - this.pos.z);
      const prev = this.yaw;
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 3.8));
      this.yawRate = wrapAngle(this.yaw - prev) / Math.max(dt, 1e-4);
    }

    const lag = wrapAngle(this.yaw - this.bodyYaw);
    this.bodyYaw += lag * (1 - Math.exp(-dt * 3.4));
    this.turnLean +=
      (THREE.MathUtils.clamp(this.yawRate * 0.055, -0.18, 0.18) - this.turnLean) *
      (1 - Math.exp(-dt * 5.5));

    // 推進時的流體拉伸與果凍餘震
    const targetStretch = speedNorm * 0.16 + this.thrustPower * 0.08;
    this.stretch += (targetStretch - this.stretch) * (1 - Math.exp(-dt * 4.5));
    const targetTrail = speedNorm * 0.10;
    this.trailOffset += (targetTrail - this.trailOffset) * (1 - Math.exp(-dt * 3.8));
    this.wobble *= Math.exp(-dt * 3.0);

    // ── 4. 水母浮力起伏 + 傘帽前傾姿態 + 待機特殊姿勢 ───────────────
    this.walkPhase += dt * (1.8 + speed * 2.2);
    const pulseLift = Math.max(0, this.pulseValue) * 0.08 + this.thrustPower * 0.16 * speedNorm;
    this.bob = (pulseLift + Math.sin(time * 1.5) * 0.025) * (1 - this.dormantPower * 0.88);
    this.bodyHolder.position.y =
      0.68 + this.dormantPower * 2.45 + this.ballPower * 0.26 - this.ambushPower * 0.16;

    this.landSquash = Math.max(0, this.landSquash - dt * 2.6);
    // 發波時只剩「傘帽收縮／綻放」的形變，身體不上下浮動（避免像抽搐）
    const squash = this.landSquash * 0.11 - this.waveShape * 0.05;

    this.group.position.set(this.pos.x, this.bob, this.pos.z);

    // ── 根腳：把身體撐高時，六隻腳從底部伸出去插進地面 ─────────────
    const legPower = this.dormantPower;
    const hipY = this.bodyHolder.position.y - 0.46;
    for (const leg of this.legs) {
      const visible = legPower > 0.02;
      leg.mesh.visible = visible;
      if (!visible) continue;

      const spread = 0.32 + legPower * 0.68;
      this._tmpV1.set(leg.hip.x, hipY, leg.hip.z);
      this._tmpV2.set(leg.foot.x * spread, 0.015, leg.foot.z * spread);
      this._tmpV3.subVectors(this._tmpV2, this._tmpV1);
      const len = this._tmpV3.length();
      if (len > 0.001) {
        this._tmpV3.multiplyScalar(1 / len);
        leg.mesh.position.copy(this._tmpV1);
        leg.mesh.quaternion.setFromUnitVectors(this._legDown, this._tmpV3);
        const thick = 1 + legPower * 0.3;
        leg.mesh.scale.set(thick, len, thick);
      }

      const rootShow = legPower > 0.5;
      for (const r of leg.rootlets) {
        r.mesh.visible = rootShow;
        if (!rootShow) continue;
        r.mesh.position.set(leg.foot.x * spread, 0.035, leg.foot.z * spread);
        r.mesh.quaternion.setFromUnitVectors(this._legDown, r.dir);
        const rr = (legPower - 0.5) / 0.5;
        r.mesh.scale.set(1, r.len * rr, 1);
      }
    }

    // 推進噴射時傘帽往前傾、滑行時優雅回仰，轉彎時側傾（冬眠時站直不動）
    const postureKeep = 1 - this.dormantPower * 0.95;
    this.bodyHolder.rotation.y = this.bodyYaw;
    this.bodyHolder.rotation.x =
      ((0.14 * this.thrustPower - 0.04 * (1 - this.thrustPower)) * speedNorm +
        Math.sin(this.pulsePhase) * 0.025) *
      postureKeep;
    this.bodyHolder.rotation.z = this.turnLean * postureKeep;

    // 吸食後的體型成長（平滑逼近目標）與吞嚥鼓脹
    this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 2.0));
    this.feedPulse *= Math.exp(-dt * 3.5);
    const grow = this.feedScale + this.feedPulse;

    // 細緻形變主要由 vertex shader 驅動；這裡疊加整體伸縮、分裂、伏擊壓扁與縮球旋轉
    const stretch = this.stretch + this.wobble * 0.10;
    const splitWave = this.split.active ? Math.sin(Math.min(1, this.split.t) * Math.PI) : 0;
    const ambushWide = 1 + this.ambushPower * 0.18;
    const ambushFlat = 1 - this.ambushPower * 0.34;
    if (this.ballPower > 0.25) {
      this.body.mesh.rotation.y += dt * (4.0 + this.ballPower * 9.0);
    } else {
      this.body.mesh.rotation.y = wrapAngle(this.yaw - this.bodyYaw);
    }
    this.body.mesh.scale.set(
      this.bodyRadius * grow * (1 + squash * 0.45) * (1 - stretch * 0.32) * (1 + splitWave * 0.58) * ambushWide,
      this.bodyRadius * grow * (1 - squash * 0.65) * (1 + this.wobble * 0.06) * (1 - splitWave * 0.24) * ambushFlat,
      this.bodyRadius * grow * (1 + squash * 0.35) * (1 + stretch * 0.65) * (1 + splitWave * 0.14) * ambushWide
    );
    this.body.mesh.position.set(
      0,
      this.pulseValue * 0.03 * postureKeep,
      -this.trailOffset
    );

    this.skirt.mesh.rotation.y = wrapAngle(this.yaw - this.bodyYaw);
    // waveShape > 0 收緊（裙緣往內、變高），< 0 綻放（裙緣往外、變扁）
    const skirtWaveXZ = 1 - this.waveShape * 0.10;
    const skirtWaveY = 1 + this.waveShape * 0.07;
    this.skirt.mesh.scale.set(
      (1 + this.landSquash * 0.14 + splitWave * 0.20) * grow * ambushWide * skirtWaveXZ,
      1 * grow * ambushFlat * skirtWaveY,
      (1 + this.landSquash * 0.14 + stretch * 0.55 + splitWave * 0.16) * grow * ambushWide * skirtWaveXZ
    );
    this.skirt.mesh.position.z = -this.trailOffset * 1.35;

    // ── 5. 著色器 / 機械 / 腺體動畫 ───────────────────────────────
    this.body.uniforms.uTime.value = time;
    this.body.uniforms.uWalk.value = speedNorm;
    this.body.uniforms.uPulse.value = THREE.MathUtils.clamp(
      this.pulseValue + this.waveShape * 0.5,
      -1,
      1
    );
    this.body.uniforms.uDrag.value = this.dragLag;
    this.body.uniforms.uDormant.value = this.dormantPower;
    this.body.uniforms.uBall.value = this.ballPower;
    this.body.uniforms.uScatter.value = this.scatterPower;
    this.body.uniforms.uBeacon.value = this.beaconPower;

    this.skirt.uniforms.uTime.value = time;
    this.skirt.uniforms.uWalk.value = speedNorm;
    this.skirt.uniforms.uPulse.value = THREE.MathUtils.clamp(
      this.pulseValue + this.waveShape * 0.5,
      -1,
      1
    );
    this.skirt.uniforms.uDrag.value = this.dragLag;
    this.skirt.uniforms.uDormant.value = this.dormantPower;
    this.skirt.uniforms.uHide.value = Math.max(
      this.ballPower,
      this.scatterPower,
      this.beaconPower * 0.9,
      this.ambushPower * 0.65
    );

    this.pool.uniforms.uTime.value = time;
    this.pool.uniforms.uLift.value = THREE.MathUtils.clamp(
      this.bob * 3.5 + this.dormantPower * 0.85 + this.scatterPower * 0.85 + this.ballPower * 0.6,
      0,
      1
    );

    // 齒輪隨水母每次收縮噴射同步加速咬合；冬眠時停轉、解體時飛散翻滾
    const preSpinBoost =
      this.idleAction.type === 'disassemble' && this.idleAction.t < 0.55 ? 4.2 : 0;
    const gearSpeed =
      (1.0 + this.thrustPower * 1.45 + preSpinBoost) *
      (1 - this.dormantPower * 0.96) *
      (1 - this.scatterPower * 0.98);
    this.gearRig.rotation.y +=
      dt * (0.08 + this.thrustPower * 0.35 + this.ballPower * 3.0) *
      (1 - this.dormantPower * 0.96) *
      (1 - this.scatterPower * 0.98);
    this.gearRig.rotation.x = -0.10 + Math.sin(time * 0.24) * 0.1 * postureKeep + this.thrustPower * 0.12;

    for (let i = 0; i < this.gears.length; i++) {
      const gear = this.gears[i];
      const d = this.gearDrift[i];
      const k = this.scatterOffset;
      const inBody = 1 - k;
      const pullIn = 1 - this.ballPower * 0.65;
      const arc = Math.sin(k * Math.PI) * (0.35 + d.scatterDist * 0.22);
      gear.mesh.position.set(
        (d.base.x + Math.sin(time * d.speed + d.phase) * d.ampX) * pullIn * inBody + d.land.x * k,
        (d.base.y + Math.sin(time * d.speed * 1.37 + d.phase * 1.7) * d.ampY) * pullIn * inBody + d.land.y * k + arc,
        (d.base.z + Math.cos(time * d.speed * 0.81 + d.phase * 2.1) * d.ampZ) * pullIn * inBody + d.land.z * k
      );
      gear.mesh.rotation.x =
        Math.sin(time * d.tumbleX + d.phase) * 1.1 * inBody + d.landSpinX * k;
      gear.mesh.rotation.y =
        Math.cos(time * d.tumbleY + d.phase * 1.4) * 1.3 * inBody + d.landSpinY * k;
      gear.update(dt, gearSpeed);
    }

    // 腺體與核心：冬眠暗下去、伏擊略暗潛伏、解體跟著往外散飛
    const glowFactor = (1 - this.dormantPower * 0.95) * (1 - this.ambushPower * 0.62);
    const breathe = 1 + Math.sin(time * 2.0) * 0.12 + this.thrustPower * 0.14;
    for (let i = 0; i < this.glands.length; i++) {
      const g = this.glands[i];
      const pulse = breathe + Math.sin(time * 3.1 + i * 2.0) * 0.1;
      const k = this.scatterOffset;
      const arc = Math.sin(k * Math.PI) * (0.4 + g.base * 0.2);
      g.orb.position.set(
        g.basePos.x * (1 - this.ballPower * 0.5) * (1 - k) + g.land.x * k,
        g.basePos.y * (1 - this.ballPower * 0.5) * (1 - k) + g.land.y * k + arc,
        g.basePos.z * (1 - this.ballPower * 0.5) * (1 - k) + g.land.z * k
      );
      g.halo.position.copy(g.orb.position);
      g.light.position.copy(g.orb.position);

      g.orb.scale.setScalar(pulse * (1 - this.dormantPower * 0.45));
      g.halo.scale.setScalar(g.base * pulse * 1.15 * (1 - this.dormantPower * 0.75));
      g.halo.material.opacity = 0.55 * glowFactor;
      g.light.intensity = (2.2 + Math.sin(time * 2.4 + i * 1.7) * 0.8 + this.thrustPower * 0.9) * glowFactor;
    }

    const sleepHeartbeat =
      this.dormantPower > 0.5 ? 0.12 + Math.pow(Math.max(0, Math.sin(time * 1.5)), 8) * 0.45 : 1;
    const coreK = this.scatterOffset;
    const coreArc = Math.sin(coreK * Math.PI) * 0.5;
    this.core.position.set(
      this.coreBasePos.x * (1 - this.ballPower * 0.5) * (1 - coreK) + this.coreLand.x * coreK,
      this.coreBasePos.y * (1 - this.ballPower * 0.5) * (1 - coreK) + this.coreLand.y * coreK + coreArc,
      this.coreBasePos.z * (1 - this.ballPower * 0.5) * (1 - coreK) + this.coreLand.z * coreK
    );
    this.core.scale.setScalar((1 + Math.sin(time * 2.6) * 0.16 + this.thrustPower * 0.18) * (1 - this.dormantPower * 0.4));
    this.core.material.opacity = 0.9 * glowFactor * sleepHeartbeat;

    const fxKeep = (1 - this.dormantPower * 0.95) * (1 - this.scatterPower * 0.9);

    // 體表閃爍：不定時在傘帽表面亮起一顆光點
    for (const g of this.glints) {
      g.timer -= dt;
      if (g.life < 1) g.life += dt / 0.18;
      if (g.timer <= 0 && g.life >= 1) {
        g.timer = 0.22 + Math.random() * 1.3;
        g.life = 0;
        const th = Math.random() * TAU;
        const ph = Math.acos(2 * Math.random() - 1);
        slimeSurfacePoint(th, ph, this._tmpV1, this.bodyRadius);
        g.sprite.position.copy(this._tmpV1);
        g.sprite.scale.setScalar(0.16 + Math.random() * 0.34);
      }
      g.sprite.material.opacity = Math.sin(Math.min(1, g.life) * Math.PI) * 0.95 * fxKeep;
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
      b.mesh.material.opacity = fade * 0.5 * fxKeep;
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
        arc.line.material.opacity = Math.sin(Math.min(1, arc.life) * Math.PI) * 0.95 * fxKeep;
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
