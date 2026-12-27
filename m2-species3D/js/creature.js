import * as THREE from '../vendor/three.module.js';
import { Gear } from './gear.js';
import { HuntRig } from './hunt.js';
import { ReproduceRig } from './reproduce.js';
import { TransformRig } from './effects.js';
import { createSlimeBody, createSlimePool, createSlimeSkirt, makeRadialTexture } from './slime.js';

const TAU = Math.PI * 2;

// 繁殖儀式三階段長度（秒）：聚合零件 → 注入能量 → 誕生
const REPRO_GATHER = 1.15;
const REPRO_CHANNEL = 1.5;
const REPRO_BIRTH = 0.9;
const REPRO_TOTAL = REPRO_GATHER + REPRO_CHANNEL + REPRO_BIRTH;

// 螢光橘雨傷害：依 RULES.md 每秒遞減 2%～5%（滿雨量時 4.5%/秒）
const RAIN_DAMAGE_PER_SEC = 0.045;
// 進化：一開始是小小一隻，每吃 3 隻升一階、體型變大、長出新器官；第 3 階（共 9 隻）固定
const EVOLUTION_MEALS = 3;
const MAX_EVOLUTION_STAGE = 3;
const BASE_BODY_SCALE = 0.72;
const EVOLUTION_SCALE_STEP = 0.58;
// 死亡解體後停留多久才接班（秒）
const DEATH_HANDOFF_DELAY = 3.6;
// R 重置進化「變身」演出（秒）——沿用繁殖儀式的零件與能量語彙（但沒有環狀物）：
//   charge  金屬零件從四面八方飛來、生物蓄光閃爍
//   channel 三道光束把能量灌進零件球、零件越轉越快
//   scatter 零件塌縮成爆閃（解放）＋生物解體四散
//   reform  零件再次匯聚＋能量注入＋塌縮（變身完成），碎片沿原路吸回並聚成新的最小個體
//   done    新個體誕生的餘暉（resetAnim.active 已為 false，只剩閃光與鏡頭回落）
const RESET_CHARGE_TIME = 1.15;
const RESET_CHANNEL_TIME = 1.0;
const RESET_SCATTER_TIME = 0.95;
const RESET_REFORM_GATHER_TIME = 0.72;
const RESET_REFORM_CHANNEL_TIME = 0.82;
const RESET_REFORM_BIRTH_TIME = 0.78;
const RESET_REFORM_TIME = RESET_REFORM_GATHER_TIME + RESET_REFORM_CHANNEL_TIME + RESET_REFORM_BIRTH_TIME;
const RESET_GATHER_A = RESET_REFORM_GATHER_TIME / RESET_REFORM_TIME;
const RESET_CHANNEL_A = (RESET_REFORM_GATHER_TIME + RESET_REFORM_CHANNEL_TIME) / RESET_REFORM_TIME;
const RESET_DONE_TIME = 0.85;
const RESET_TOTAL_TIME = RESET_CHARGE_TIME + RESET_CHANNEL_TIME + RESET_SCATTER_TIME + RESET_REFORM_TIME;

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
      sleepTimer: 1.4,
    };
    // R 重置進化（一次性演出，不屬於待機切換）：charge → channel → scatter → reform → done
    // 演出期間由 resetAnim 接管 scatter/ball/體型，結束那一刻才把進化數值歸零。
    this.resetAnim = {
      active: false,
      phase: 'none', // 'none' | 'charge' | 'channel' | 'scatter' | 'reform' | 'done'
      t: 0,
      p: 0,            // 目前相位內的進度 0..1（驅動 TransformRig／ReproduceRig）
      flash: 0,        // 平滑的閃光包絡 0..1
      flicker: 0,      // 加上高頻明滅後實際送進 shader 的值 0..1
      fromScale: BASE_BODY_SCALE,
      birthP: 0,       // reform 後段「變身完成」進度 0..1（之前為 0）
      releaseDone: false,
      channel2Started: false,
      afterT: 0,       // done 餘暉計時
      afterP: 1,       // done 餘暉進度 0..1
      screenFlash: 0,  // 主畫面白閃疊層強度（main.js 讀取）
      sparkTimer: 0,
      total: RESET_TOTAL_TIME,
    };
    this.dormantPower = 0;
    this.ballPower = 0;
    this.scatterPower = 0;
    this.beaconPower = 0;
    this.ambushPower = 0;
    // 第四面牆互動（撲鏡頭）：由 js/ambush.js 暫時鎖住移動與其他行為
    this.ambushLock = false;
    this.scatterOffset = 0;
    this.pendingMove = null;

    // ── 螢光橘雨傷害、生命值與進化 ───────────────────────────────────
    this.health = 1;          // 1 = 滿血，0 = 死亡
    this.weatherRain = 0;     // 由 main.js 每幀寫入的目前雨量（0..1）
    this.rainExposure = 0;    // 平滑後的實際淋雨量
    this.hurtVisual = 0;      // 0..1 體色暗沉程度（平滑）
    this.painPower = 0;       // 0..1 疼痛扭動強度（平滑）
    this.punchAge = 99;       // 距離上次被雨滴「揍扁」過了多久
    this.punchStrength = 1;
    this.punchClock = 0.16;   // 下次被揍的倒數
    this.punchSide = 1;
    this.dead = false;
    this.deathTimer = 0;
    this.invulnTimer = 0;     // 接班／重生後的短暫無敵
    this.evoFlash = 0;        // 進化時短暫亮起的閃光（1 → 0）
    this.mealsEaten = 0;      // 這一隻個體總共吃了幾隻獵物
    this.evolutionStage = 0;  // 0～3 階；每 3 隻升一階，第 3 階後固定
    this.onDeath = null;
    this.onSuccession = null;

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
      vortexPower: 0,
      rippleTimer: 0,
      grown: false,
      lastTarget: new THREE.Vector3(),
    };

    // 進化成長：一開始是一隻小小的幼體，每次進化（每吃 3 隻）整組軀體再放大一階。
    this.evoBaseScale = BASE_BODY_SCALE;
    this.feedScale = BASE_BODY_SCALE;
    this.feedTarget = BASE_BODY_SCALE;
    this.feedPulse = 0;
    // 吸引／托拽時整隻往前傾倒的姿態（0 = 平常、越大越前傾）
    this.huntLean = 0;
    this.huntRig = new HuntRig(scene, glowTexture);
    // R 重置進化的「變身」特效台：閃光（星芒、光刃、光柱）＋零件與能量匯聚（沿用繁殖儀式）
    this.transformRig = new TransformRig(scene, glowTexture);
    this.transformPartsRig = new ReproduceRig(scene, glowTexture);

    // ── 軀體容器 ────────────────────────────────────────────────────
    this.group = new THREE.Group();
    this.group.position.copy(this.pos);
    scene.add(this.group);

    this.bodyHolder = new THREE.Group();
    this.bodyHolder.position.y = 0.68;
    this.group.add(this.bodyHolder);

    // ── 繁殖儀式（零件聚合 → 注入能量 → 誕生新個體）──────────────────
    this.split = {
      active: false,
      t: 0,
      elapsed: 0,
      cooldown: 0,
      spawned: false,
      phase: 'none', // 'gather' | 'channel' | 'birth'
      center: new THREE.Vector3(),
    };
    // 舊的分裂光縫，現在改當「集氣時包覆全身的柔光」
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
    this.splitSeam.scale.set(2.2, 1.6, 1);
    this.splitSeam.position.y = 0.05;
    this.splitSeam.renderOrder = 9;
    this.splitSeam.visible = false;
    this.bodyHolder.add(this.splitSeam);
    this.reproduceRig = new ReproduceRig(scene, glowTexture);

    this.bodyRadius = 1.18;
    this.body = createSlimeBody({ radius: this.bodyRadius });
    this.bodyHolder.add(this.body.mesh);
    const glowTex = glowTexture ?? makeRadialTexture(256);

    // 水母內傘曳尾薄紗：藏進傘帽下緣、無接縫且隨游動往後拖曳
    this.skirt = createSlimeSkirt({ topRadius: 0.82, bottomRadius: 1.52, height: 0.74 });
    this.skirt.mesh.position.y = -0.34;
    this.bodyHolder.add(this.skirt.mesh);

    // ── 體內齒輪 ────────────────────────────────────────────────────
    // 原本四顆齒輪幾乎共平面，正面看很豐富、側面看卻只剩一條線。
    // 這裡拆成三組不同角度的傳動：正面主輪組、右側 90° 傘齒輪、後方小衛星輪，
    // 從任何角度看都看得到「有東西在咬合」。
    this.gears = [];
    this.gearRig = new THREE.Group();
    this.gearRig.rotation.set(-0.22, 0.18, 0.08);
    this.bodyHolder.add(this.gearRig);

    const gearDefs = [
      // 正面主輪組（原本的咬合鏈）
      { x: -0.50, y: -0.08, r: 0.48, teeth: 12, spin: 2.4, color: 0x77828a, z: -0.04 },
      { x: 0.30, y: -0.08, r: 0.32, teeth: 8, spin: -3.6, color: 0x9ba4a8, z: 0.02 },
      { x: -0.50, y: 0.68, r: 0.28, teeth: 7, spin: -4.11, color: 0x9a6228, z: 0.04, emissive: 0x241000 },
      { x: 0.30, y: 0.48, r: 0.24, teeth: 6, spin: 4.8, color: 0x707b80, z: 0.08 },
      // 右側 90° 傘齒輪：齒面朝側面，和主輪在同一點咬合
      { x: 0.58, y: 0.16, r: 0.26, teeth: 7, spin: -5.2, color: 0x8d969b, z: 0.0, tilt: [0, Math.PI / 2, 0] },
      { x: 0.58, y: -0.36, r: 0.17, teeth: 5, spin: 7.4, color: 0xb08a5a, z: 0.02, tilt: [0.35, Math.PI / 2, 0.2], emissive: 0x1e0d00 },
      // 後方小衛星輪：夾在兩層之間，讓內部看起來有前後縱深
      { x: -0.12, y: 0.34, r: 0.20, teeth: 6, spin: -6.2, color: 0x6c767c, z: -0.34, tilt: [0.6, -0.5, 0.3] },
      { x: -0.16, y: -0.42, r: 0.14, teeth: 4, spin: 8.1, color: 0x9c7a50, z: -0.30, tilt: [-0.5, 0.7, -0.2], emissive: 0x160a00 },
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
      // 每顆齒輪有自己的安裝座標系：散射時整顆連同傾角一起飛出去
      const mount = new THREE.Group();
      mount.position.set(d.x, d.y, d.z);
      const tilt = d.tilt ?? [0, 0, 0];
      mount.rotation.set(tilt[0], tilt[1], tilt[2]);
      mount.add(gear.mesh);
      this.gearRig.add(mount);
      this.gears.push(gear);

      // 每顆齒輪在體內有自己的漂移軌道：不在固定位置，而是慢慢繞、慢慢翻
      const sd = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        0.35 + Math.random() * 0.9,
        (Math.random() - 0.5) * 2
      ).normalize();
      this.gearDrift.push({
        mount,
        base: new THREE.Vector3(d.x, d.y, d.z),
        tilt,
        scatterDir: sd,
        scatterDist: 1.35 + Math.random() * 0.9,
        ampX: 0.008,
        ampY: 0.006,
        ampZ: 0.004,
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

    // 行星式衛星輪：兩顆小齒輪繞著主輪公轉，公轉時自己也自轉，
    // 讓「咬合」這件事不只在一個平面，而是整圈都看得到互動。
    this.orbitGears = [];
    const orbitDefs = [
      { radius: 0.62, r: 0.13, teeth: 4, orbitSpeed: 0.95, spin: 6.5, color: 0x9fb0b6, tilt: 0.0 },
      { radius: 0.52, r: 0.10, teeth: 4, orbitSpeed: -1.35, spin: -8.0, color: 0xc0945c, tilt: 0.42 },
    ];
    for (const od of orbitDefs) {
      const gear = new Gear({
        radius: od.r,
        teeth: od.teeth,
        color: od.color,
        spin: od.spin,
      });
      const mount = new THREE.Group();
      mount.rotation.set(od.tilt, 0, 0);
      const pivot = new THREE.Group();
      pivot.add(gear.mesh);
      mount.add(pivot);
      this.gearRig.add(mount);
      this.orbitGears.push({ gear, pivot, angle: Math.random() * Math.PI * 2, radius: od.radius, speed: od.orbitSpeed });
    }

    // 貫穿前後齒輪組的傳動軸：把「這幾顆齒輪其實在同一根軸上」講清楚。
    const shaftMat = new THREE.MeshPhysicalMaterial({
      color: 0x333a3f, metalness: 0.95, roughness: 0.26, clearcoat: 0.5, clearcoatRoughness: 0.2,
    });
    const driveShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.82, 8), shaftMat);
    driveShaft.rotation.x = Math.PI / 2;
    driveShaft.position.set(-0.16, 0.02, -0.16);
    this.gearRig.add(driveShaft);

    // ── 機械零件：電路板、電線、天線、線圈 ─────────────────────────
    this.mechRig = new THREE.Group();
    this.bodyHolder.add(this.mechRig);
    this.mechParts = this._buildMech(glowTex);

    // 蒸汽機式傳動採曲柄—連桿—滑塊，清楚呈現旋轉如何變成直線往返。
    const linkMat = new THREE.MeshStandardMaterial({ color: 0x747b7d, metalness: 0.82, roughness: 0.3 });

    // 蒸汽機式滑塊：偏心輪把旋轉轉成活塞直線往返，長連桿直接連到曲柄銷。
    this.engineRig = new THREE.Group();
    this.gearRig.add(this.engineRig);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.72, 12, 1, true), linkMat);
    barrel.rotation.z = Math.PI / 2;
    barrel.position.set(0.45, 0.88, 0.13);
    this.engineRig.add(barrel);
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.065, 0.27, 8), linkMat);
    exhaust.position.set(0.82, 1.16, 0.13);
    this.engineRig.add(exhaust);
    this.pistonHead = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.14, 12), linkMat);
    this.pistonHead.rotation.z = Math.PI / 2;
    this.pistonHead.position.set(0.46, 0.88, 0.13);
    this.engineRig.add(this.pistonHead);
    this.pistonRod = new THREE.Mesh(new THREE.BoxGeometry(1, 0.045, 0.045), linkMat);
    this.engineRig.add(this.pistonRod);
    this.crankPin = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), linkMat);
    this.engineRig.add(this.crankPin);

    // 中央機械器官：陀螺護環＋三支同步活塞＋發光傳動管。
    // 護環負責「穩定核心」，活塞把齒輪的旋轉拆成三種不同節奏，讓內部不只是一排齒輪。
    const innerMetal = new THREE.MeshPhysicalMaterial({
      color: 0x65747b,
      metalness: 0.92,
      roughness: 0.25,
      clearcoat: 0.6,
      clearcoatRoughness: 0.18,
    });
    const innerGlow = new THREE.MeshStandardMaterial({
      color: 0x1a5754,
      emissive: 0x23d9c1,
      emissiveIntensity: 1.2,
      metalness: 0.55,
      roughness: 0.3,
    });
    this.innerMechanics = {
      rig: new THREE.Group(),
      rings: [],
      pistons: [],
      rods: [],
      conduits: [],
    };
    this.gearRig.add(this.innerMechanics.rig);

    const cageDefs = [
      { tilt: [0.15, 0.0, 0.0], color: 0x2ce3cb },
      { tilt: [0.0, 0.55, 0.35], color: 0xffa64e },
      { tilt: [0.65, 0.0, -0.2], color: 0x70eaff },
    ];
    for (const c of cageDefs) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.43, 0.018, 6, 32), innerMetal.clone());
      ring.rotation.set(c.tilt[0], c.tilt[1], c.tilt[2]);
      ring.material.emissive.setHex(c.color);
      ring.material.emissiveIntensity = 0.45;
      this.innerMechanics.rig.add(ring);
      this.innerMechanics.rings.push(ring);
    }
    const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.17, 16), innerGlow);
    rotor.rotation.x = Math.PI / 2;
    rotor.position.set(0.0, 0.05, 0.06);
    this.innerMechanics.rig.add(rotor);
    this.innerMechanics.rotor = rotor;

    const pistonDefs = [
      { x: -0.46, z: -0.18, phase: 0.0, color: 0x30ffe0 },
      { x: 0.02, z: -0.26, phase: 2.1, color: 0xffad59 },
      { x: 0.48, z: -0.12, phase: 4.2, color: 0x72eaff },
    ];
    for (const p of pistonDefs) {
      const barrelMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.46, 10, 1, true), innerMetal);
      barrelMesh.position.set(p.x, -0.12, p.z);
      this.innerMechanics.rig.add(barrelMesh);
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.07, 10), innerGlow.clone());
      head.rotation.x = Math.PI / 2;
      head.position.set(p.x, 0.08, p.z);
      head.material.emissive.setHex(p.color);
      this.innerMechanics.rig.add(head);
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.42, 7), innerMetal);
      this.innerMechanics.rig.add(rod);
      this.innerMechanics.pistons.push({ barrel: barrelMesh, head, phase: p.phase, baseY: 0.08 });
      this.innerMechanics.rods.push(rod);
    }

    // 三條不同顏色的能量管把中央轉子接到外圍機械，讓視線能追到「能量從哪裡流出去」。
    const conduitColors = [0x24f4d0, 0xffa34e, 0x67dcff];
    for (let i = 0; i < 3; i++) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.05, 0.06),
        new THREE.Vector3((i - 1) * 0.22, 0.28, 0.02),
        new THREE.Vector3((i - 1) * 0.55, 0.52, 0.08),
      ]);
      const conduitMat = new THREE.MeshStandardMaterial({
        color: conduitColors[i], emissive: conduitColors[i], emissiveIntensity: 0.8,
        metalness: 0.45, roughness: 0.28,
      });
      const conduit = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.014, 5, false), conduitMat);
      this.innerMechanics.rig.add(conduit);
      this.innerMechanics.conduits.push(conduit);
    }

    // 廢蒸汽在軀體外緣冷凝成短命白灰色氣團；冬眠、解體時停止排氣。
    this.engineSmoke = [];
    this.steamTimer = 0.25;
    for (let i = 0; i < 14; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xb8b6ad,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 7;
      this.bodyHolder.add(sprite);
      this.engineSmoke.push({ sprite, velocity: new THREE.Vector3(), life: 1, duration: 1, baseScale: 0.2 });
    }

    // ── 螢光腺體 + 內部光源 ─────────────────────────────────────────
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

    // ── 進化器官：每升一階，身上就多長出一組構造，讓外觀越來越複雜 ──
    //   第 1 階：8 根青橘結晶棘刺（傘緣棘冠）
    //   第 2 階：6 片下垂共振膜鰭 + 環繞本體的共振光環
    //   第 3 階：6 根高聳星冠觸角（頂端帶發光晶粒）+ 外圈雙層星環
    const evoMatCyan = new THREE.MeshStandardMaterial({
      color: 0x2c7f78,
      emissive: 0x2fe6cf,
      emissiveIntensity: 1.4,
      roughness: 0.26,
      metalness: 0.28,
      transparent: true,
      opacity: 0.94,
    });
    const evoMatAmber = new THREE.MeshStandardMaterial({
      color: 0x8a5325,
      emissive: 0xff9a3c,
      emissiveIntensity: 1.25,
      roughness: 0.28,
      metalness: 0.22,
      transparent: true,
      opacity: 0.94,
    });
    const evoMatFin = new THREE.MeshStandardMaterial({
      color: 0x24736c,
      emissive: 0x33e8d2,
      emissiveIntensity: 0.85,
      roughness: 0.18,
      metalness: 0.12,
      transparent: true,
      opacity: 0.56,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const evoMatGlow = new THREE.MeshBasicMaterial({
      color: 0xffd27a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    evoMatCyan.userData.baseGlow = 1.4;
    evoMatAmber.userData.baseGlow = 1.25;
    evoMatFin.userData.baseGlow = 0.85;
    this.evoMaterials = [evoMatCyan, evoMatAmber, evoMatFin];
    this.evoMatGlow = evoMatGlow;
    this.evoTiers = [];
    this.evoRigs = new THREE.Group();
    this.bodyHolder.add(this.evoRigs);
    const evoUp = new THREE.Vector3(0, 1, 0);

    // 第 1 階：傘緣棘冠
    const evoTier1 = new THREE.Group();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.18;
      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(0.085, 0.48 + (i % 2) * 0.1, 6),
        i % 2 === 0 ? evoMatCyan : evoMatAmber
      );
      const dir = new THREE.Vector3(Math.cos(a) * 0.82, 0.58, Math.sin(a) * 0.82).normalize();
      spike.position.set(Math.cos(a) * 0.9, 0.02 + (i % 2) * 0.06, Math.sin(a) * 0.9);
      spike.quaternion.setFromUnitVectors(evoUp, dir);
      evoTier1.add(spike);
    }
    evoTier1.visible = false;
    this.evoRigs.add(evoTier1);
    this.evoTiers.push({ group: evoTier1, scale: 0, spin: 0.1, baseScale: 1 });

    // 第 2 階：共振膜鰭 + 光環
    const evoTier2 = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.32;
      const fin = new THREE.Mesh(new THREE.ConeGeometry(0.21, 0.72, 4, 1), evoMatFin);
      const dir = new THREE.Vector3(Math.cos(a) * 0.92, -0.28, Math.sin(a) * 0.92).normalize();
      fin.position.set(Math.cos(a) * 1.04, -0.24, Math.sin(a) * 1.04);
      fin.quaternion.setFromUnitVectors(evoUp, dir);
      fin.scale.set(1, 1, 0.42);
      evoTier2.add(fin);
    }
    const evoBand = new THREE.Mesh(new THREE.TorusGeometry(1.07, 0.022, 8, 64), evoMatCyan);
    evoBand.rotation.x = Math.PI / 2 + 0.16;
    evoBand.position.y = -0.1;
    evoTier2.add(evoBand);
    const evoBand2 = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.014, 6, 56), evoMatAmber);
    evoBand2.rotation.x = Math.PI / 2 - 0.22;
    evoBand2.rotation.z = 0.35;
    evoBand2.position.y = 0.16;
    evoTier2.add(evoBand2);
    evoTier2.visible = false;
    this.evoRigs.add(evoTier2);
    this.evoTiers.push({ group: evoTier2, scale: 0, spin: -0.14, baseScale: 1 });

    // 第 3 階：星冠觸角 + 外圈星環
    const evoTier3 = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.52;
      const r = 0.62 + (i % 2) * 0.12;
      const h = 0.95 + (i % 2) * 0.3;
      const spire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.016, 0.05, h, 6),
        i % 2 === 0 ? evoMatCyan : evoMatAmber
      );
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      spire.position.set(x, 0.34 + h * 0.42, z);
      spire.rotation.z = -Math.cos(a) * 0.3;
      spire.rotation.x = Math.sin(a) * 0.3;
      evoTier3.add(spire);
      const tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.075, 0), evoMatGlow);
      tip.position.set(x * 1.28, 0.38 + h * 0.92, z * 1.28);
      evoTier3.add(tip);
    }
    const evoHaloOuter = new THREE.Mesh(new THREE.TorusGeometry(1.24, 0.02, 8, 72), evoMatCyan);
    evoHaloOuter.rotation.x = Math.PI / 2 + 0.3;
    evoHaloOuter.position.y = 0.08;
    evoTier3.add(evoHaloOuter);
    const evoHaloInner = new THREE.Mesh(new THREE.TorusGeometry(1.08, 0.014, 6, 64), evoMatAmber);
    evoHaloInner.rotation.x = Math.PI / 2 - 0.34;
    evoHaloInner.rotation.z = -0.28;
    evoHaloInner.position.y = 0.2;
    evoTier3.add(evoHaloInner);
    evoTier3.visible = false;
    this.evoRigs.add(evoTier3);
    this.evoTiers.push({ group: evoTier3, scale: 0, spin: 0.18, baseScale: 1 });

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

    // ── 電力封存巢：休眠時合上的三道護環與頂部訊號針 ───────────────
    // 這些零件不是新的身體器官，而是把六支根腳、核心和地下電網連成一個休眠模式。
    this.hibernateRig = new THREE.Group();
    this.bodyHolder.add(this.hibernateRig);
    this.hibernateBands = [];
    const bandColors = [0x25d9c2, 0xff9a42, 0x58cfff];
    for (let i = 0; i < 3; i++) {
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(0.82 + i * 0.07, 0.018, 6, 36),
        new THREE.MeshStandardMaterial({
          color: bandColors[i],
          emissive: bandColors[i],
          emissiveIntensity: 0.4,
          metalness: 0.78,
          roughness: 0.28,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        })
      );
      band.rotation.x = Math.PI / 2;
      band.position.y = -0.16 + i * 0.34;
      band.renderOrder = 5;
      this.hibernateRig.add(band);
      this.hibernateBands.push(band);
    }
    const signalMat = new THREE.MeshStandardMaterial({
      color: 0x23383b,
      emissive: 0x26e5cd,
      emissiveIntensity: 0.75,
      metalness: 0.8,
      roughness: 0.25,
    });
    this.hibernateNeedle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.07, 0.62, 8),
      signalMat
    );
    this.hibernateNeedle.position.set(0, 0.72, -0.02);
    this.hibernateRig.add(this.hibernateNeedle);
    this.hibernateTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.065, 10, 8),
      new THREE.MeshBasicMaterial({
        color: 0x8ffff0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.hibernateTip.position.set(0, 1.05, -0.02);
    this.hibernateRig.add(this.hibernateTip);
    this.hibernateRig.visible = false;

    // 大型休眠舞台：地下電網啟動時，護環會放大成軌道式能量場。
    this.hibernateField = new THREE.Group();
    this.group.add(this.hibernateField);
    this.hibernateField.visible = false;
    this.hibernateOrbitRings = [];
    const orbitColors = [0x39ffe0, 0xffa24f, 0x79dfff];
    for (let i = 0; i < 3; i++) {
      const orbit = new THREE.Mesh(
        new THREE.TorusGeometry(1.55 + i * 0.42, 0.026, 6, 64),
        new THREE.MeshBasicMaterial({
          color: orbitColors[i],
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      orbit.rotation.set(i * 0.52, i * 0.76, i * 0.24);
      orbit.renderOrder = 8;
      this.hibernateField.add(orbit);
      this.hibernateOrbitRings.push(orbit);
    }

    // 半透明穹頂不是罩住本體，而是把休眠訊號投射到周圍空間。
    this.hibernateDome = new THREE.Mesh(
      new THREE.SphereGeometry(2.25, 24, 16),
      new THREE.MeshBasicMaterial({
        color: 0x4de8d1,
        wireframe: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.hibernateDome.scale.set(1, 0.72, 1);
    this.hibernateDome.renderOrder = 7;
    this.hibernateField.add(this.hibernateDome);

    // 六根能量柱沿著錨腳升起，讓「插入地下電網」從遠景也讀得出來。
    this.hibernatePylons = [];
    for (let i = 0; i < 6; i++) {
      const pylon = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, -1, 0),
          new THREE.Vector3(0, 0.18, 0),
        ]),
        new THREE.LineBasicMaterial({
          color: i % 2 ? 0xffa24f : 0x39ffe0,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      pylon.renderOrder = 8;
      this.hibernateField.add(pylon);
      this.hibernatePylons.push(pylon);
    }

    this.hibernatePulse = { active: false, t: 1, duration: 1.35 };
    this.hibernatePulseRings = [];
    for (let i = 0; i < 3; i++) {
      const pulseRing = new THREE.Mesh(
        new THREE.RingGeometry(0.84, 0.91, 72),
        new THREE.MeshBasicMaterial({
          color: i === 1 ? 0xffb35c : 0x39ffe0,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      pulseRing.rotation.x = -Math.PI / 2;
      pulseRing.position.y = 0.045;
      pulseRing.visible = false;
      pulseRing.renderOrder = 9;
      this.group.add(pulseRing);
      this.hibernatePulseRings.push(pulseRing);
    }

    // ── 磁流體休眠丘：休眠時沉回地下，只留一團向外刺出的黑色磁流體 ──
    // 像磁鐵水（ferrofluid）遇到強磁場：球丘與尖峰是一整片黑亮液體，
    // 隨著呼吸一波一波往外伸長、收縮，而不是一塊金屬水溝蓋。
    this.hibernateBurrow = new THREE.Group();
    this.group.add(this.hibernateBurrow);
    this.hibernateBurrow.visible = false;
    this._cableUp = new THREE.Vector3(0, 1, 0);

    // 磁流體材質：近黑、強 clearcoat 與環境反射；尖峰才會有濕亮金屬光。
    const ferroMat = new THREE.MeshPhysicalMaterial({
      color: 0x030405,
      roughness: 0.16,
      metalness: 0.22,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMap: this.scene?.environment ?? null,
      envMapIntensity: 1.35,
      emissive: 0x052420,
      emissiveIntensity: 0.2,
      transparent: true,
      opacity: 0,
    });
    this.hibernateFerroMat = ferroMat;

    // 主丘：下半被地面切掉的橢圓球丘，表面就是磁流體的液面。
    const burrowDomeGeo = new THREE.SphereGeometry(1.30, 56, 28, 0, Math.PI * 2, 0, Math.PI * 0.60);
    this.hibernateBurrowDome = new THREE.Mesh(burrowDomeGeo, ferroMat);
    this.hibernateBurrowDome.scale.set(1, 0.43, 1);
    this.hibernateBurrowDome.position.y = 0.012;
    this.hibernateBurrowDome.renderOrder = 6;
    this.hibernateBurrow.add(this.hibernateBurrowDome);

    // 貼在地上的薄磁液攤：不規則邊緣，讓丘體像液體攤開而不是硬邊底座。
    const puddleGeo = new THREE.CircleGeometry(1.72, 56);
    {
      const p = puddleGeo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const r = Math.hypot(x, y);
        if (r < 0.01) continue;
        const a = Math.atan2(y, x);
        const wobble =
          1 +
          0.07 * Math.sin(a * 5 + 1.3) +
          0.045 * Math.sin(a * 9 - 0.6) +
          0.03 * Math.sin(a * 13 + 2.2);
        p.setXY(i, x * wobble, y * wobble);
      }
      puddleGeo.computeVertexNormals();
    }
    // 薄磁液灘用比較不反光的版本，避免整片像鏡子一樣映成亮藍色。
    const puddleMat = new THREE.MeshPhysicalMaterial({
      color: 0x030405,
      roughness: 0.28,
      metalness: 0.1,
      clearcoat: 0.85,
      clearcoatRoughness: 0.16,
      envMap: this.scene?.environment ?? null,
      envMapIntensity: 0.55,
      transparent: true,
      opacity: 0,
    });
    this.hibernatePuddleMat = puddleMat;
    this.hibernateBurrowPuddle = new THREE.Mesh(puddleGeo, puddleMat);
    this.hibernateBurrowPuddle.rotation.x = -Math.PI / 2;
    this.hibernateBurrowPuddle.position.y = 0.022;
    this.hibernateBurrowPuddle.renderOrder = 6;
    this.hibernateBurrow.add(this.hibernateBurrowPuddle);

    // 尖錐幾何：底部寬、中段內收、頂端尖，像磁流體在磁場下的尖峰。
    {
      const pts = [
        new THREE.Vector2(0.001, 0.0),
        new THREE.Vector2(0.22, 0.0),
        new THREE.Vector2(0.20, 0.05),
        new THREE.Vector2(0.145, 0.16),
        new THREE.Vector2(0.085, 0.38),
        new THREE.Vector2(0.040, 0.64),
        new THREE.Vector2(0.014, 0.86),
        new THREE.Vector2(0.0, 1.0),
      ];
      const spikeGeo = new THREE.LatheGeometry(pts, 10);
      const count = 132;
      const spikes = new THREE.InstancedMesh(spikeGeo, ferroMat, count);
      spikes.frustumCulled = false;
      spikes.renderOrder = 6;
      this.hibernateBurrow.add(spikes);
      this.hibernateBurrowSpikes = spikes;

      const RX = 1.30;
      const RY = 1.30 * 0.43;
      const RZ = 1.30;
      const cosMax = Math.cos(Math.PI * 0.56);
      const up = new THREE.Vector3(0, 1, 0);
      const data = [];
      const dummy = new THREE.Object3D();
      for (let i = 0; i < count; i++) {
        // 黃金角均勻分佈在丘面（含側面），尖端朝外像整團磁流體在刺。
        const u = (i + 0.5) / count;
        const cosT = 1 - u * (1 - cosMax);
        const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
        const phi = i * 2.39996323 + (Math.random() - 0.5) * 0.22;
        const sp = Math.sin(phi);
        const cp = Math.cos(phi);
        const px = RX * sinT * cp;
        const pz = RZ * sinT * sp;
        const py = RY * cosT;
        // 橢球表面法線
        const normal = new THREE.Vector3(px / (RX * RX), py / (RY * RY), pz / (RZ * RZ)).normalize();
        // 側面尖峰稍微往斜上方抬，避免貼地伸太長
        normal.y += 0.16;
        normal.normalize();
        const quat = new THREE.Quaternion().setFromUnitVectors(up, normal);
        const pos = new THREE.Vector3(px, py + 0.012, pz).addScaledVector(normal, -0.075);
        const rim = THREE.MathUtils.smoothstep(cosT, 0.02, 0.45);
        const height = (0.42 + 0.42 * rim) * (0.78 + Math.random() * 0.42);
        const rad = (0.72 + Math.random() * 0.38) * (0.86 + 0.22 * rim);
        const ring = Math.acos(THREE.MathUtils.clamp(cosT, -1, 1)) / (Math.PI * 0.56);
        const s = {
          pos,
          quat,
          height,
          rad,
          ring,
          phase: Math.random() * Math.PI * 2,
          rate: 0.85 + Math.random() * 0.5,
        };
        data.push(s);
        dummy.position.copy(pos);
        dummy.quaternion.copy(quat);
        dummy.scale.set(rad, height * 0.5, rad);
        dummy.updateMatrix();
        spikes.setMatrixAt(i, dummy.matrix);
      }
      spikes.instanceMatrix.needsUpdate = true;
      this.hibernateBurrowSpikeData = data;
      this._ferroDummy = new THREE.Object3D();
    }

    // 底部磁力微光：一圈很淡的青色光暈，讓黑亮尖峰在暖沙地上有輪廓。
    this.hibernateBurrowGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(4.4, 4.4),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0x35ffe0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.hibernateBurrowGlow.rotation.x = -Math.PI / 2;
    this.hibernateBurrowGlow.position.y = 0.02;
    this.hibernateBurrowGlow.renderOrder = 4;
    this.hibernateBurrow.add(this.hibernateBurrowGlow);

    // 地面接縫：一圈柔邊陰影，讓磁流體灘「壓」在土上。
    const dirtMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      color: 0x2b2318,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.hibernateBurrowDirtMat = dirtMat;
    this.hibernateBurrowDirt = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 4.4), dirtMat);
    this.hibernateBurrowDirt.rotation.x = -Math.PI / 2;
    this.hibernateBurrowDirt.position.y = 0.014;
    this.hibernateBurrowDirt.renderOrder = 3;
    this.hibernateBurrow.add(this.hibernateBurrowDirt);

    // 基座周圍的土塊與碎石：把磁流體灘和地面接起來。
    const dirtRockMat = new THREE.MeshStandardMaterial({
      color: 0x5a4f3e,
      roughness: 0.98,
      metalness: 0.05,
      transparent: true,
      opacity: 0,
    });
    this.hibernateBurrowRockMat = dirtRockMat;
    this.hibernateBurrowRocks = [];
    const rockAngles = [0.10, 0.85, 1.55, 2.25, 2.95, 3.65, 4.35, 5.05, 5.70];
    for (let i = 0; i < rockAngles.length; i++) {
      const a = rockAngles[i] + (Math.random() - 0.5) * 0.18;
      const rr = 1.92 + Math.random() * 0.28;
      const size = 0.07 + Math.random() * 0.12;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(size, 0), dirtRockMat);
      rock.position.set(Math.cos(a) * rr, size * 0.22, Math.sin(a) * rr);
      rock.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      rock.scale.set(1 + Math.random() * 0.7, 0.32 + Math.random() * 0.18, 1 + Math.random() * 0.6);
      this.hibernateBurrow.add(rock);
      this.hibernateBurrowRocks.push(rock);
    }

    // 地面一圈發光基座：標出「這裡是磁場把牠吸回地下的地方」。
    this.hibernateBurrowRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.78, 0.017, 5, 72),
      new THREE.MeshBasicMaterial({
        color: 0x3fd8c2,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.hibernateBurrowRing.rotation.x = Math.PI / 2;
    this.hibernateBurrowRing.position.y = 0.035;
    this.hibernateBurrowRing.renderOrder = 9;
    this.hibernateBurrow.add(this.hibernateBurrowRing);

    // 地面電纜：五條從外圍往磁流體灘匯流，像把牠接回電磁線圈。
    this.hibernateBurrowCables = [];
    this.hibernateBurrowCableMat = new THREE.MeshStandardMaterial({
      color: 0x1b2f2d,
      emissive: 0x1a6a5c,
      emissiveIntensity: 0.55,
      metalness: 0.7,
      roughness: 0.45,
      transparent: true,
      opacity: 0,
    });
    const burrowCableGeo = new THREE.CylinderGeometry(0.016, 0.016, 1, 5);
    for (let i = 0; i < 5; i++) {
      const cable = new THREE.Mesh(burrowCableGeo, this.hibernateBurrowCableMat);
      cable.renderOrder = 8;
      this.hibernateBurrow.add(cable);
      this.hibernateBurrowCables.push(cable);
    }

    // 排氣用的蒸氣／孢子池：休眠時從尖峰縫隙慢慢吐出來。
    this.hibernatePuffs = [];
    for (let i = 0; i < 16; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xcfe8df,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 8;
      this.hibernateBurrow.add(sprite);
      this.hibernatePuffs.push({
        sprite,
        velocity: new THREE.Vector3(),
        life: 1,
        duration: 1,
        baseScale: 0.3,
      });
    }
    this.hibernateEmitTimer = 0.6;

    // ── 地上的黏液灘 + 接觸陰影 ────────────────────────────────────
    this.pool = createSlimePool({ radius: 3.6 });
    this.pool.mesh.position.set(this.pos.x, 0.012, this.pos.z);
    scene.add(this.pool.mesh);

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0x050a12,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      })
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.set(this.pos.x, 0.008, this.pos.z);
    this.shadow.scale.setScalar(4.6);
    this.shadow.renderOrder = 1;
    scene.add(this.shadow);
  }

  /**
   * 體內機械零件：電路板、電線、天線與線圈。
   * 全部塞在膠質軀體裡，靠半透明外膜透出來；不新增外部資產，電路板紋理
   * 也是用 Canvas 即時畫的（暗綠板、青色走線、金色焊墊）。
   */
  _buildMech(glowTex) {
    const group = this.mechRig;

    // ── 電路板 ────────────────────────────────────────────────────
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0a2220';
    ctx.fillRect(0, 0, 256, 256);
    // 走線：直角 + 45° 折線，像真的 PCB
    const traceColors = ['#38ffe6', '#1fb9a8', '#2a6f68'];
    for (let i = 0; i < 26; i++) {
      ctx.strokeStyle = traceColors[i % traceColors.length];
      ctx.lineWidth = 1 + (i % 3) * 0.6;
      ctx.globalAlpha = 0.55 + (i % 4) * 0.1;
      let x = 8 + Math.random() * 240;
      let y = 8 + Math.random() * 240;
      ctx.beginPath();
      ctx.moveTo(x, y);
      const steps = 2 + Math.floor(Math.random() * 3);
      for (let s = 0; s < steps; s++) {
        if (Math.random() < 0.5) x += (Math.random() - 0.5) * 90;
        else y += (Math.random() - 0.5) * 90;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // 焊墊
    ctx.globalAlpha = 1;
    for (let i = 0; i < 34; i++) {
      ctx.fillStyle = i % 4 === 0 ? '#ffcf6a' : '#79ffe9';
      const s = i % 4 === 0 ? 5 : 3;
      ctx.fillRect(Math.random() * 250, Math.random() * 250, s, s);
    }
    // 中央晶片
    ctx.fillStyle = '#16202a';
    ctx.fillRect(92, 88, 72, 72);
    ctx.strokeStyle = '#c8b06a';
    ctx.lineWidth = 2;
    ctx.strokeRect(96, 92, 64, 64);
    const circuitTex = new THREE.CanvasTexture(canvas);
    circuitTex.colorSpace = THREE.SRGBColorSpace;

    const pcbMat = new THREE.MeshStandardMaterial({
      map: circuitTex,
      emissive: 0xffffff,
      emissiveMap: circuitTex,
      emissiveIntensity: 0.85,
      roughness: 0.5,
      metalness: 0.35,
    });
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.5, 0.035), pcbMat);
    pcb.position.set(-0.02, -0.34, 0.34);
    pcb.rotation.set(-0.28, 0.1, 0.06);
    group.add(pcb);

    // 板上的元件
    const chipMat = new THREE.MeshStandardMaterial({ color: 0x0d1418, roughness: 0.6, metalness: 0.4 });
    for (const [cx, cy, w, h] of [[-0.18, -0.46, 0.14, 0.1], [0.18, -0.3, 0.1, 0.16], [0.06, -0.2, 0.08, 0.08]]) {
      const chip = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), chipMat);
      chip.position.set(cx, cy, 0.37);
      group.add(chip);
    }

    // ── 天線 ──────────────────────────────────────────────────────
    const antennae = [];
    const rodGeo = new THREE.CylinderGeometry(0.007, 0.013, 1, 5);
    rodGeo.translate(0, 0.5, 0);
    const rodMat = new THREE.MeshStandardMaterial({
      color: 0x2b3338,
      metalness: 0.9,
      roughness: 0.3,
      emissive: 0x0d4b43,
      emissiveIntensity: 0.5,
    });
    const tipMat = new THREE.MeshBasicMaterial({
      color: 0x9dfff2,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const antennaDefs = [
      { x: -0.26, z: -0.12, y: 0.58, len: 0.92, tilt: -0.34, phase: 0.0, color: 0x9dfff2, light: 0x35ffe0 },
      { x: 0.12, z: -0.3, y: 0.66, len: 0.66, tilt: 0.22, phase: 2.1, color: 0xffcf7a, light: 0xff9540 },
      { x: 0.34, z: 0.06, y: 0.5, len: 0.5, tilt: 0.42, phase: 4.2, color: 0x9dfff2, light: 0x35ffe0 },
    ];
    for (const ad of antennaDefs) {
      const mount = new THREE.Group();
      mount.position.set(ad.x, ad.y, ad.z);
      mount.rotation.set(ad.tilt, 0, ad.tilt * 0.4);
      const rod = new THREE.Mesh(rodGeo, rodMat);
      rod.scale.y = ad.len;
      mount.add(rod);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 6), tipMat.clone());
      tip.material.color.setHex(ad.color);
      tip.position.y = ad.len;
      mount.add(tip);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex,
        color: ad.light,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      }));
      halo.position.y = ad.len;
      halo.scale.setScalar(0.22);
      mount.add(halo);
      group.add(mount);
      antennae.push({ mount, tip, halo, baseTilt: ad.tilt, phase: ad.phase, len: ad.len });
    }

    // ── 電線：從板子拉到天線基部 ──────────────────────────────────
    const wireMat = new THREE.MeshStandardMaterial({
      color: 0x11181c,
      metalness: 0.3,
      roughness: 0.5,
      emissive: 0x0a4a42,
      emissiveIntensity: 0.85,
    });
    const wires = [];
    const wireRoutes = [
      [[-0.2, -0.5, 0.36], [-0.46, -0.2, 0.3], [-0.34, 0.24, 0.12], [-0.26, 0.56, -0.12]],
      [[0.16, -0.44, 0.36], [0.34, -0.1, 0.4], [0.26, 0.3, 0.2], [0.13, 0.64, -0.3]],
    ];
    for (const route of wireRoutes) {
      const curve = new THREE.CatmullRomCurve3(route.map((p) => new THREE.Vector3(...p)));
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.012, 4, false), wireMat);
      group.add(tube);
      wires.push(tube);
    }

    // ── 線圈與散熱管 ──────────────────────────────────────────────
    const coilMat = new THREE.MeshStandardMaterial({
      color: 0x8a5a26,
      emissive: 0x5a2400,
      emissiveIntensity: 0.9,
      metalness: 0.85,
      roughness: 0.35,
    });
    const coilCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 0.34, 8),
      new THREE.MeshStandardMaterial({ color: 0x2b3236, metalness: 0.9, roughness: 0.3 })
    );
    coilCore.position.set(0.52, -0.3, -0.2);
    coilCore.rotation.z = 0.24;
    group.add(coilCore);
    for (let i = 0; i < 5; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.012, 5, 12), coilMat);
      ring.position.set(0.52, -0.42 + i * 0.062, -0.2);
      ring.rotation.set(Math.PI / 2, 0, 0.24);
      group.add(ring);
    }

    return { pcbMat, antennae, wires, coilMat, rodMat };
  }


  setDestination(x, z, { isDrag = false } = {}) {
    if (this.dead) return;
    // R 重置進化演出期間不接受移動指令，避免打斷聚合
    if (this.resetAnim.active) return;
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
    if (this.dead) return false;
    if (this.split.active) return false;
    if (this.resetAnim.active) return false;
    if (this.idleAction.type === 'disassemble') return false;
    return raycaster.intersectObjects([this.body.mesh, this.skirt.mesh], false).length > 0;
  }

  /**
   * 被點到：開始繁殖儀式——
   *   ① 吸引四周的金屬零件從四面八方匯聚 → ② 像法師一樣把能量注入零件球 → ③ 誕生新個體。
   * 對外仍保留 triggerSplit 這個名字（原本的分裂入口）。
   */
  triggerSplit() {
    if (this.dead) return false;
    if (this.ambushLock) return false;
    if (this.resetAnim.active) return false;
    if (this.split.active || this.split.cooldown > 0) return false;

    this._abortHunt();
    this._abortIdleAction();

    // 儀式中心放在生物右後方偏上的地面（世界座標 +x、-z）：
    // 鏡頭固定從 +z 往 -z 看，這樣零件匯聚點會落在主生物右上方、畫面中央附近，
    // 不會因為生物剛好面向鏡頭而跑到畫面最下緣被按鈕擋住。
    const cx = THREE.MathUtils.clamp(this.pos.x + 1.7, -18.8, 18.8);
    const cz = THREE.MathUtils.clamp(this.pos.z - 1.35, -18.6, 2.2);

    this.split.active = true;
    this.split.t = 0;
    this.split.elapsed = 0;
    this.split.spawned = false;
    this.split.phase = 'gather';
    this.split.cooldown = REPRO_TOTAL + 2.6;
    this.split.center.set(cx, 0, cz);

    this.userTarget = null;
    this.target.set(cx, 0, cz); // 讓身體自然轉向法陣中心
    this.vel.multiplyScalar(0.12);
    this.state = 'idle';
    this.idleTimer = 1.0;

    this.landSquash = 0.9;
    this.wobble = 1.0;
    this.reproduceRig.begin(this.split.center);
    this.sound?.reproduce('start');
    return true;
  }

  /**
   * R 鍵：重置進化「變身」演出——像繁殖儀式一樣先讓金屬零件從四面八方匯聚、
   * 把能量注入零件球，再於爆閃中解放解體；接著零件再次匯聚、能量灌入，
   * 碎片沿原路吸回，在白閃中變身成 0 階、0.72 倍的新最小個體。
   * 全程只有零件、能量光束、閃光與火花，沒有任何環狀特效。
   * 演出期間鎖住狩獵、繁殖、待機行為、移動與淋雨傷害；
   * 真正的進化數值（已吃獵物、進化階段、體型、三階配件）會在聚合完成那一刻才歸零。
   * 不改變生命值、位置或目前的天氣。
   */
  resetEvolution() {
    if (this.dead || this.ambushLock || this.resetAnim.active) return false;

    this._abortHunt();
    if (this.split.active) this._cancelSplitForDeath();
    if (this.idleAction.type !== 'none') this._abortIdleAction();
    this.pendingMove = null;
    this.userTarget = null;
    this.noticeTimer = 0;
    this.target.copy(this.pos);
    this.state = 'idle';
    this.idleTimer = 1e6;
    this.vel.multiplyScalar(0.08);

    // 收掉其他姿態的殘留，讓蓄光與零件匯聚從完整身體開始
    this.dormantPower = 0;
    this.beaconPower = 0;
    this.ambushPower = 0;
    this.waveShape = 0;
    this.scatterOffset = 0;
    this.scatterPower = 0;
    this.ballPower = 0;
    this.hibernatePulse.active = false;
    for (const ring of this.hibernatePulseRings) ring.visible = false;
    this.huntRig.hideAll();

    const a = this.resetAnim;
    a.active = true;
    a.phase = 'charge';
    a.t = 0;
    a.p = 0;
    a.flash = 0;
    a.flicker = 0;
    a.fromScale = this.feedScale;
    a.birthP = 0;
    a.releaseDone = false;
    a.channel2Started = false;
    a.afterT = 0;
    a.afterP = 1;
    a.screenFlash = 0;
    a.sparkTimer = 0.04;

    // 碎片在演出期間發光，讓解體與吸回像一團能量
    for (const s of this.shards) s.mesh.material.emissiveIntensity = 1.5;

    // 第一輪零件匯聚：零件球懸在生物頭頂
    this.transformPartsRig.begin(
      this._tmpV1.set(this.pos.x, 0, this.pos.z),
      1.55 + 0.85 * a.fromScale
    );

    this.sound?.transform?.('charge');
    return true;
  }

  _updatePartsRig(dt, time, phase, p, originY) {
    const from = this._tmpV1.set(this.pos.x, originY, this.pos.z);
    this.transformPartsRig.update(dt, time, { phase, p, from });
  }

  /** R 重置進化「變身」狀態機（由 update() 每幀呼叫）。 */
  _updateResetAnim(dt, time) {
    const a = this.resetAnim;
    if (a.phase === 'none') return;

    // 變身完成的餘暉：新個體已可操作，閃光慢慢退去
    if (a.phase === 'done') {
      a.t += dt;
      a.afterT += dt;
      a.afterP = Math.min(1, a.afterT / RESET_DONE_TIME);
      a.flicker *= Math.exp(-dt * 4.2);
      a.screenFlash = 0;
      if (a.afterP >= 1) {
        a.phase = 'none';
        a.flicker = 0;
      }
      this._updateResetRig(dt, time);
      return;
    }

    if (!a.active) {
      this._updateResetRig(dt, time);
      return;
    }

    a.t += dt;
    const t = a.t;

    // 演出期間持續收掉其他姿態權重，避免休眠／誘捕／撲鏡頭殘影干擾
    const miscFade = Math.exp(-dt * 8);
    this.dormantPower *= miscFade;
    this.beaconPower *= miscFade;
    this.ambushPower *= miscFade;
    this.waveShape *= miscFade;

    if (a.phase === 'charge') {
      // 蓄光：零件從四面八方飛入的同時，生物高頻閃爍、越來越亮
      const p = Math.min(1, t / RESET_CHARGE_TIME);
      a.p = p;
      a.flash = 0.28 + 0.72 * THREE.MathUtils.smoothstep(p, 0, 1);
      const gate = Math.sin(t * TAU * (5.6 + p * 5.6) - 0.4) > -0.12 ? 1 : 0.1;
      a.flicker = a.flash * gate;
      a.screenFlash = 0.02 + 0.07 * a.flicker * (0.3 + 0.7 * p);
      this.scatterOffset = 0;
      this.scatterPower = 0;
      this.ballPower = 0;
      this.wobble = Math.max(this.wobble, 0.25 + p * 0.5);

      // 蓄光時體表噴出火花；越接近解放越密
      a.sparkTimer -= dt;
      if (a.sparkTimer <= 0) {
        a.sparkTimer = 0.11 - p * 0.06;
        const bp = this._tmpV1.set(this.pos.x, 0.78 * this.feedScale, this.pos.z);
        this.sparks?.burst(bp, Math.random() < 0.5 ? 0x9dfff0 : 0xffd58a, 2 + Math.round(p * 3));
      }

      this._updatePartsRig(dt, time, 'gather', p, 0.95 * this.feedScale);
      if (t >= RESET_CHARGE_TIME) {
        a.phase = 'channel';
        a.t = 0;
        a.p = 0;
        this.sound?.transform?.('channel');
      }
      this._updateResetRig(dt, time);
      return;
    }

    if (a.phase === 'channel') {
      // 能量注入：三道光束從生物核心匯入零件球，零件越轉越快，閃爍拉到最高頻
      const p = Math.min(1, t / RESET_CHANNEL_TIME);
      a.p = p;
      a.flash = 0.9 + 0.1 * p;
      const gate = Math.sin(t * TAU * (11.5 + p * 7.0) - 0.4) > -0.08 ? 1 : 0.16;
      a.flicker = a.flash * gate;
      a.screenFlash = 0.03 + 0.09 * p * p * (0.5 + 0.5 * Math.sin(t * 36));
      this.scatterOffset = 0;
      this.scatterPower = 0;
      this.ballPower = 0;
      this.wobble = Math.max(this.wobble, 0.5 + p * 0.5);

      a.sparkTimer -= dt;
      if (a.sparkTimer <= 0) {
        a.sparkTimer = 0.075 - p * 0.028;
        const bp = this._tmpV1.set(this.pos.x, 0.95 * this.feedScale, this.pos.z);
        this.sparks?.burst(bp, Math.random() < 0.5 ? 0x9dfff0 : 0xffd58a, 2 + Math.round(p * 3));
        const cy = this.transformPartsRig.clusterY;
        this.sparks?.burst(
          this._tmpV1.set(
            this.pos.x + (Math.random() - 0.5) * 0.5,
            cy + (Math.random() - 0.5) * 0.4,
            this.pos.z + (Math.random() - 0.5) * 0.5
          ),
          Math.random() < 0.5 ? 0x8ff8ff : 0xffc46b,
          2 + Math.round(p * 3)
        );
      }

      this._updatePartsRig(dt, time, 'channel', p, 0.95 * this.feedScale);
      if (t >= RESET_CHANNEL_TIME) {
        // 能量充滿 → 零件塌縮成爆閃，生物同步解放解體
        a.phase = 'scatter';
        a.t = 0;
        a.p = 0;
        a.flash = 1;
        a.flicker = 1;
        this._resetScatterBurst();
      }
      this._updateResetRig(dt, time);
      return;
    }

    // 解放之後閃光快速退去
    a.flash *= Math.exp(-dt * 8);
    a.flicker = a.flash;

    if (a.phase === 'scatter') {
      const p = Math.min(1, t / RESET_SCATTER_TIME);
      a.p = p;
      this.scatterOffset = 1 - Math.pow(1 - p, 2.6);
      this.scatterPower = THREE.MathUtils.smoothstep(p, 0, 0.12);
      this.ballPower = 0;
      a.screenFlash = p < 0.28 ? 0.58 * Math.pow(1 - p / 0.28, 2.2) : 0;
      this.wobble = Math.max(this.wobble, 0.35 * (1 - p));
      // 零件塌縮爆閃（ReproduceRig 的 birth 階段，flashK 自行隨 dt 推進）
      this._updatePartsRig(dt, time, 'birth', p, 0.42 * a.fromScale);
      if (p >= 1) {
        a.phase = 'reform';
        a.t = 0;
        a.p = 0;
        a.birthP = 0;
        a.releaseDone = false;
        a.channel2Started = false;
        this.scatterOffset = 1;
        this.scatterPower = 1;
        this.ballPower = 0;
        // 第二輪零件匯聚：以最小個體的位置為中心
        this.transformPartsRig.begin(
          this._tmpV1.set(this.pos.x, 0, this.pos.z),
          1.78
        );
        this.sound?.transform?.('gather');
      }
    } else if (a.phase === 'reform') {
      const p = Math.min(1, t / RESET_REFORM_TIME);
      a.p = p;

      if (p < RESET_GATHER_A) {
        // ① 零件再次從四面八方的地面與半空飛來，聚成零件球
        const gp = p / RESET_GATHER_A;
        a.birthP = 0;
        this.scatterOffset = 1;
        this.scatterPower = 1;
        this.ballPower = 0;
        a.flash = 0;
        a.flicker = 0;
        a.screenFlash = 0;
        this._updatePartsRig(dt, time, 'gather', gp, 0.42 * a.fromScale);
        a.sparkTimer -= dt;
        if (a.sparkTimer <= 0) {
          a.sparkTimer = 0.16;
          const cy = this.transformPartsRig.clusterY;
          this.sparks?.burst(
            this._tmpV1.set(
              this.pos.x + (Math.random() - 0.5) * 0.6,
              cy + (Math.random() - 0.5) * 0.4,
              this.pos.z + (Math.random() - 0.5) * 0.6
            ),
            Math.random() < 0.5 ? 0x8ff8ff : 0xffc46b,
            2
          );
        }
      } else if (p < RESET_CHANNEL_A) {
        // ② 三道光束再次把能量灌進零件球，零件高速旋轉收緊
        const cp = (p - RESET_GATHER_A) / (RESET_CHANNEL_A - RESET_GATHER_A);
        a.birthP = 0;
        this.scatterOffset = 1;
        this.scatterPower = 1;
        this.ballPower = 0;
        a.flash = 0;
        a.flicker = 0;
        a.screenFlash = 0.03 * cp * cp;
        this.wobble = Math.max(this.wobble, 0.3 + cp * 0.3);
        if (!a.channel2Started) {
          a.channel2Started = true;
          this.sound?.transform?.('channel');
        }
        this._updatePartsRig(dt, time, 'channel', cp, 0.42 * a.fromScale);
      } else {
        // ③ 變身完成：零件塌縮爆閃，碎片沿原路吸回，新個體在光中破繭而出
        const bp = Math.min(1, (p - RESET_CHANNEL_A) / (1 - RESET_CHANNEL_A));
        a.birthP = bp;
        if (!a.releaseDone) {
          a.releaseDone = true;
          this._resetReleaseBurst();
        }
        const e = bp * bp * (3 - 2 * bp);
        this.scatterOffset = 1 - e;
        this.scatterPower = 1 - e * 0.94;
        this.ballPower = Math.min(0.92, e * 0.92);
        const shrink = THREE.MathUtils.smoothstep(bp, 0, 0.9);
        this.feedScale = THREE.MathUtils.lerp(a.fromScale, BASE_BODY_SCALE, shrink);
        a.flicker = (0.45 + 0.55 * Math.pow(1 - bp, 1.4)) * (0.86 + 0.14 * Math.sin(t * 60));
        a.flash = a.flicker;
        a.screenFlash = 0.66 * Math.pow(1 - bp, 2.2);
        this.wobble = Math.max(this.wobble, 0.42 * e);
        this._updatePartsRig(dt, time, 'birth', bp, 0.42 * this.feedScale);
      }

      if (p >= 1) this._finishResetEvolution();
    }

    this._updateResetRig(dt, time);
  }

  _updateResetRig(dt, time) {
    // 閃光中心跟著 bodyHolder 的高度與縮球高度走
    const scale = this.feedScale;
    const coreY = (0.96 + this.ballPower * 0.26) * scale;
    this.transformRig.update(dt, time, this.resetAnim, this.pos.x, this.pos.z, scale, coreY);
  }

  /** 解放瞬間：零件塌縮爆閃＋火花（不用任何環狀衝擊波）。 */
  _resetScatterBurst() {
    this.sound?.transform?.('burst');
    const cy = this.transformPartsRig.clusterY ?? 1.95;
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0xeaffff, 30);
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0x8ff8ff, 22);
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0xffc46b, 18);
    const body = this._tmpV1.set(this.pos.x, 0.78 * this.feedScale, this.pos.z);
    this.sparks?.burst(body, 0x35ffe0, 22);
    this.sparks?.burst(body, 0xffd58a, 16);
    this.sparks?.burst(body, 0xeaffff, 12);
  }

  /** 變身完成爆閃：零件塌縮與碎片吸回同時炸出大量火花（不用任何環狀衝擊波）。 */
  _resetReleaseBurst() {
    this.sound?.transform?.('release');
    const cy = this.transformPartsRig.clusterY ?? 1.95;
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0xeaffff, 34);
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0x9dfff0, 24);
    this.sparks?.burst(this._tmpV1.set(this.pos.x, cy, this.pos.z), 0xffd58a, 22);
    const body = this._tmpV1.set(this.pos.x, 0.9 * Math.max(BASE_BODY_SCALE, this.feedScale), this.pos.z);
    this.sparks?.burst(body, 0xeaffff, 24);
    this.sparks?.burst(body, 0xffd58a, 18);
  }

  /** 聚合完成：這一刻才把進化數值歸零，用 0 階、0.72 倍的新個體破繭而出。 */
  _finishResetEvolution() {
    const a = this.resetAnim;

    this.evoBaseScale = BASE_BODY_SCALE;
    this.feedTarget = BASE_BODY_SCALE;
    this.feedScale = BASE_BODY_SCALE;
    this.feedPulse = 0;
    this.evoFlash = 1;
    this.mealsEaten = 0;
    this.evolutionStage = 0;
    for (const tier of this.evoTiers) {
      tier.scale = 0;
      tier.group.visible = false;
    }
    for (const s of this.shards) s.mesh.material.emissiveIntensity = 0.85;
    this.transformPartsRig.end();

    a.active = false;
    a.phase = 'done';
    a.t = 0;
    a.p = 0;
    a.flash = 0;
    a.flicker = 0.42; // 新個體帶著一層白光，於 done 餘暉中慢慢退去
    a.birthP = 1;
    a.releaseDone = false;
    a.afterT = 0;
    a.afterP = 0;
    a.screenFlash = 0;

    // 保留一點球化與散射權重，讓 _updateIdleAction 的 none 分支把它們快速淡出
    this.scatterOffset = 0;
    this.scatterPower = 0.05;
    this.ballPower = 0.9;

    this.landSquash = Math.max(this.landSquash, 1.0);
    this.wobble = Math.max(this.wobble, 0.95);
    this.pulsePhase = 0.25;
    this.state = 'idle';
    this.idleTimer = 1.6 + Math.random() * 1.2;

    this.sound?.evolve?.(0, false);
    const bp = this._tmpV1.set(this.pos.x, 0.86 * BASE_BODY_SCALE, this.pos.z);
    this.sparks?.burst(bp, 0xffd58a, 16);
    this.sparks?.burst(bp, 0x9dfff0, 12);
  }

  /** 把一根單位長度的圓柱拉成 from→to 的纜線。 */
  _stretchCable(cable, from, to) {
    this._tmpV3.subVectors(to, from);
    const len = this._tmpV3.length();
    if (len < 1e-4) {
      cable.visible = false;
      return;
    }
    cable.visible = true;
    this._tmpV3.multiplyScalar(1 / len);
    cable.position.copy(from).addScaledVector(this._tmpV3, len * 0.5);
    cable.quaternion.setFromUnitVectors(this._cableUp, this._tmpV3);
    cable.scale.set(1, len, 1);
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
    this.hunt.vortexPower = 0;
    this.huntRig.hideAll();
    this.idleTimer = 0.8;
  }

  /** 主動啟動某種待機特殊行為（按鍵 1/2/3 切換；同一個行為再按一次即離場） */
  startIdleAction(type) {
    if (this.dead) return false;
    if (this.ambushLock) return false;
    if (this.resetAnim.active) return false;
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
      a.sleepTimer = 1.4;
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
      a.sleepTimer = 1.4;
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
    this.hibernatePulse.active = false;
    for (const ring of this.hibernatePulseRings) ring.visible = false;
    for (const s of this.shards) s.mesh.visible = false;
    a.cooldown = Math.max(a.cooldown, 3.5);
  }

  /**
   * 待機特殊行為狀態機：
   *   1. disassemble：解體四散落地 → 維持散落（狀態切換）→ 再按一次才重組
   *   2. hibernate：收縮硬化 → 根腳錨定 → 樹幹向天空生長並築巢 → 地面脈衝 → 解除築巢甦醒
   *   3. attract：重組身體 → 打出地面共振波 → 吸引周遭小生物靠近
   */
  _updateIdleAction(dt, time, busy) {
    const a = this.idleAction;

    // R 重置進化演出期間：scatter / ball / 體型由 _updateResetAnim 接管，
    // 這裡只收斂其他姿態數值，避免 busy 分支把演出中的散射權重淡掉。
    if (this.resetAnim.active) {
      const fade = Math.exp(-dt * 6.0);
      this.dormantPower *= fade;
      this.beaconPower *= fade;
      this.ambushPower *= fade;
      this.waveShape *= fade;
      return;
    }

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
    } else if (a.type === 'hibernate') {
      this.ballPower *= Math.exp(-dt * 6);
      this.scatterPower *= Math.exp(-dt * 6);
      this.scatterOffset *= Math.exp(-dt * 6);
      this.beaconPower *= Math.exp(-dt * 6);
      this.ambushPower *= Math.exp(-dt * 6);

      // 根腳先伸出去插地、樹幹向天空生長築巢；進入 hold 後維持休眠巢，直到再按一次 2。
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
        // 休眠不是死亡：護環穩定核心，訊號針每隔一段時間向地面送出低頻脈衝。
        a.sleepTimer -= dt;
        if (a.sleepTimer <= 0) {
          a.sleepTimer = 3.0 + Math.random() * 1.4;
          this.hibernatePulse.active = true;
          this.hibernatePulse.t = 0;
          this.ripples?.spawn(this.pos, 0x2bbfb1);
          this.sparks?.burst(this._tmpV1.set(this.pos.x, 0.55, this.pos.z), 0x2bbfb1, 12);
          this.discharge(0.32);
        }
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

  /**
   * 四散黏液碎片：先拋物線飛出，再落到地面躺好。
   * 手動解體（idleAction.type === 'disassemble'）與 R 重置進化演出共用同一組散射動畫。
   */
  _updateScatterShards(time) {
    const k = this.scatterOffset;
    const showShards = k > 0.02;
    const glowing = this.resetAnim.active;
    for (const s of this.shards) {
      s.mesh.visible = showShards;
      if (!showShards) continue;

      s.mesh.material.emissiveIntensity = glowing
        ? 1.35 + 0.45 * Math.sin(time * 9 + s.phase * 2.2)
        : 0.85;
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
      // 爆炸感再加強：多色火花、體積更大的塵團與兩層漣漪
      this.sparks?.burst(burstPos, 0xffffff, 52);
      this.sparks?.burst(burstPos, 0x66fff0, 38);
      this.sparks?.burst(burstPos, 0xffc36a, 26);
      this.sparks?.burst(burstPos, 0x111111, 30);
      this.ripples?.spawn({ x: p.x, z: p.z }, 0xffffff);
      this.ripples?.spawn({ x: p.x, z: p.z }, 0x66fff0);
      this.ripples?.spawn({ x: p.x, z: p.z }, 0xffc36a);
      this.preyHerd?.collapse(h.impactPrey, { explode: true });
      h.impactPrey = null;
    }
    if (h.phase === 'shock') {
      h.phase = 'absorb';
      h.t = 0;
      h.grown = false;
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
        !this.ambushLock &&
        !this.resetAnim.active &&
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
      // 吸引：光罩從腳下炸開、吸力錐伸出去，獵物被慢慢拖向自己
      const t = Math.min(1, h.t / 1.35);
      const targetYaw = Math.atan2(preyPos.x - this.pos.x, preyPos.z - this.pos.z);
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 5.0));
      h.domePower = 0.45 + t * 0.8;
      h.beamPower = 0.25 + t * 0.5;
      h.vortexPower = t * 0.55;
      // 獵物只被拉到波紋前方，與膠體外緣保留安全距離，不會穿進本體。
      const attractGap = this.bodyRadius * this.feedScale + 1.05;
      const attractX = this.pos.x + Math.sin(this.yaw) * attractGap;
      const attractZ = this.pos.z + Math.cos(this.yaw) * attractGap;
      this.preyHerd.dragTo(h.prey, attractX, attractZ, 1 - Math.exp(-dt * 0.9));
      h.lastTarget.set(attractX, 0.45, attractZ);

      // 開場先往後仰、像吸氣一樣鼓起，讓「要開始了」看得出來
      this.landSquash = Math.max(this.landSquash, Math.sin(t * Math.PI) * 0.35);
      this.wobble = Math.max(this.wobble, 0.25 + t * 0.3);

      if (h.t >= 1.35) {
        h.phase = 'drag';
        h.t = 0;
      }
    } else if (h.phase === 'drag') {
      // 托拽：光束收緊、獵物被猛力拽到面前，嘴巴張到最大
      const t = Math.min(1, h.t / 1.6);
      h.domePower = 1.15 - t * 0.22;
      h.beamPower = 0.8;
      h.vortexPower = 0.72 + t * 0.28;

      // 拉到「全身波紋」的最前方；距離會隨進食後體型增加，避免接觸外膜。
      const frontDist = this.bodyRadius * this.feedScale + 1.05;
      const tx = this.pos.x + Math.sin(this.yaw) * frontDist;
      const tz = this.pos.z + Math.cos(this.yaw) * frontDist;
      this.preyHerd.dragTo(h.prey, tx, tz, 1 - Math.exp(-dt * (3.0 + t * 3.4)));
      h.lastTarget.set(tx, 0.45, tz);

      this.wobble = Math.max(this.wobble, 0.45 + t * 0.35);

      // 吸力錐上每隔一小段時間噴出一圈火花，像把獵物的能量剝下來
      h.rippleTimer -= dt;
      if (h.rippleTimer <= 0) {
        h.rippleTimer = 0.16;
        this.sparks?.burst(this._tmpV3.set(aim.x, 0.55, aim.z), t > 0.5 ? 0x9dfff0 : 0x6fa8b8, 5);
      }

      if (h.t >= 1.6) {
        h.phase = 'compress';
        h.t = 0;
      }
    } else if (h.phase === 'compress') {
      // 壓扁：先往後蓄力，再把獵物壓進身體前緣
      h.domePower = 0.62;
      h.beamPower = 1.0;
      h.vortexPower = 1.0;

      // 壓制仍停在嘴前安全線，電擊光束跨過最後一小段空間命中，不把獵物塞進身體。
      const frontDist = this.bodyRadius * this.feedScale + 0.95;
      const tx = this.pos.x + Math.sin(this.yaw) * frontDist;
      const tz = this.pos.z + Math.cos(this.yaw) * frontDist;
      this.preyHerd.dragTo(h.prey, tx, tz, 1 - Math.exp(-dt * 8.5));
      if (this.preyHerd.setCompress) this.preyHerd.setCompress(h.prey, Math.min(1, h.t / 0.85));
      h.lastTarget.set(tx, 0.42, tz);

      // 主體像咬合一樣強力擠壓；前半段顫抖、後半段整隻往下一沉
      const press = Math.sin(h.t * 24) * 0.5 + 0.5;
      const windup = Math.min(1, h.t / 0.45);
      this.landSquash = Math.max(this.landSquash, 0.55 + press * 0.9);
      this.wobble = Math.max(this.wobble, 0.7 + windup * 0.9);
      h.rippleTimer -= dt;
      if (h.rippleTimer <= 0) {
        h.rippleTimer = 0.1;
        this.sparks?.burst(this._tmpV3.set(aim.x, 0.5, aim.z), 0xffffff, 3);
      }

      if (h.t >= 0.9) {
        h.phase = 'shock';
        h.t = 0;

        this.huntRig.strike(from, aim.clone());

        const prey = h.prey;
        h.impactPrey = prey;
        h.prey = null;

        this.onImpact?.({ prey });

        // 命中時的三重地裂：三圈不同顏色的漣漪同時炸開
        this.ripples?.spawn({ x: aim.x, z: aim.z }, 0xffffff);
        this.ripples?.spawn({ x: aim.x, z: aim.z }, 0x66fff0);
        this.ripples?.spawn({ x: aim.x, z: aim.z }, 0xffb050);

        this.discharge(3.2);
        this.landSquash = 2.3;
        this.wobble = 2.4;
      }
    } else if (h.phase === 'shock') {
      h.beamPower = 0.12;
      h.domePower = 0;
      // 定格期間 dt=0；finalizeImpact 會推進到 absorb
      if (h.t >= 0.4) {
        h.phase = 'absorb';
        h.t = 0;
        h.grown = false;
      }
    } else if (h.phase === 'absorb') {
      // 吸食：把爆裂能量吸入體內，身體鼓脹變大
      h.beamPower *= Math.exp(-dt * 6);
      h.domePower = 0;
      h.vortexPower *= Math.exp(-dt * 5);

      const t = Math.min(1, h.t / 1.9);
      // 三次明顯的吞嚥脈衝，接著把獵物的能量收進體內。
      const swell = Math.sin(t * Math.PI * 3.6) * 0.22 * (1 - t * 0.34);
      this.feedPulse = swell;
      // 吃掉一隻就累積進化進度：每 3 隻升一階、體型跳一級；到第 3 階後固定不再變大。
      if (!h.grown) {
        h.grown = true;
        this.mealsEaten += 1;
        const nextStageAt = (this.evolutionStage + 1) * EVOLUTION_MEALS;
        if (this.evolutionStage < MAX_EVOLUTION_STAGE && this.mealsEaten >= nextStageAt) {
          this.evolutionStage += 1;
          this.feedTarget = this.evoBaseScale + this.evolutionStage * EVOLUTION_SCALE_STEP;
          this.evoFlash = 1;
          this.feedPulse = Math.max(this.feedPulse, 0.42);
          this.landSquash = Math.max(this.landSquash, 0.8);
          this.wobble = Math.max(this.wobble, 0.9);
          const bp = this._tmpV1.set(this.pos.x, 0.95 * this.feedScale, this.pos.z);
          this.ripples?.spawn(this.pos, 0xffd27a);
          this.ripples?.spawn(this.pos, 0x9dfff0);
          this.sparks?.burst(bp, 0xffd58a, 28);
          this.sparks?.burst(bp, 0x9dfff0, 18);
          this.sound?.evolve?.(
            this.evolutionStage / MAX_EVOLUTION_STAGE,
            this.evolutionStage >= MAX_EVOLUTION_STAGE
          );
        } else if (this.evolutionStage < MAX_EVOLUTION_STAGE) {
          this.evoFlash = Math.max(this.evoFlash, 0.28);
          this.sound?.evolve?.(this.evolutionStage / MAX_EVOLUTION_STAGE, false);
        }
      }
      this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 2.4));

      this.wobble = Math.max(this.wobble, (1 - t) * 0.5);
      this.dischargeTimer -= dt;
      if (this.dischargeTimer <= 0) {
        this.discharge(0.6);
        this.dischargeTimer = 0.12;
      }

      this.huntRig.aimBeam(h.lastTarget, from, h.beamPower);
      this.huntRig.absorb(h.lastTarget, from, Math.max(0.18, 1 - t * 0.72), time);

      if (h.t >= 1.9) {
        h.phase = 'recover';
        h.t = 0;
        this.huntRig.hideAll();
      }
      return;
    } else if (h.phase === 'recover') {
      h.beamPower *= Math.exp(-dt * 9);
      h.domePower *= Math.exp(-dt * 9);
      h.vortexPower *= Math.exp(-dt * 9);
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
    // 吸力錐與螺旋粒子：只在真正把獵物往嘴裡吸的階段開啟
    if (['attract', 'drag', 'compress'].includes(h.phase)) {
      this.huntRig.aimVortex(from, aim, h.vortexPower, time);
      this.huntRig.suction(from, aim, h.vortexPower, time);
    } else {
      this.huntRig.aimVortex(from, aim, 0, time);
      this.huntRig.suction(from, aim, 0, time);
    }
  }

  /**
   * 繁殖動畫：三階段時間軸（總長 REPRO_TOTAL 秒）
   *   gather  零件從四面八方螺旋飛入，聚成懸浮零件球
   *   channel 生物轉向零件球、三道光束注入能量，零件加速旋轉收緊
   *   birth   零件塌縮、爆閃，新個體從零件球中心誕生
   */
  _updateSplit(dt, time) {
    this.split.cooldown = Math.max(0, this.split.cooldown - dt);

    if (!this.split.active) {
      this.reproduceRig.update(dt, time, null);
      if (this.splitSeam.visible) {
        this.splitSeam.material.opacity *= Math.exp(-dt * 9);
        if (this.splitSeam.material.opacity < 0.02) this.splitSeam.visible = false;
      }
      return;
    }

    const s = this.split;
    s.elapsed += dt;
    s.t = Math.min(1, s.elapsed / REPRO_TOTAL);

    const GATHER = REPRO_GATHER;
    const CHANNEL = REPRO_CHANNEL;
    let phase;
    let p;
    if (s.elapsed < GATHER) {
      phase = 'gather';
      p = s.elapsed / GATHER;
    } else if (s.elapsed < GATHER + CHANNEL) {
      phase = 'channel';
      p = (s.elapsed - GATHER) / CHANNEL;
    } else {
      phase = 'birth';
      p = Math.min(1, (s.elapsed - GATHER - CHANNEL) / REPRO_BIRTH);
    }

    // 階段切換的演出與音效
    if (phase !== s.phase) {
      const prev = s.phase;
      s.phase = phase;
      const c = s.center;
      if (phase === 'channel') {
        this.sound?.reproduce('channel');
        this.sparks?.burst(new THREE.Vector3(this.pos.x, 0.95, this.pos.z), 0x9df6ff, 10);
      } else if (phase === 'birth' && (prev === 'channel' || !s.spawned)) {
        s.spawned = true;
        this.sound?.reproduce('birth');
        // 新個體在零件球中心的高處成形，再一邊飄離母體、一邊慢慢降到地面
        this.preyHerd?.spawnOffspring({ x: c.x, z: c.z }, 0.62, { awayFrom: this.pos, y: 1.85 });
        this.sparks?.burst(new THREE.Vector3(c.x, 1.15, c.z), 0xeaffff, 22);
        this.sparks?.burst(new THREE.Vector3(c.x, 1.55, c.z), 0x7ff9ff, 14);
        this.landSquash = 0.8;
        this.wobble = 1.0;
      }
    }

    // 集氣時包覆全身的柔光：越接近誕生越亮、帶高頻閃爍
    const channelP = phase === 'channel' ? p : phase === 'birth' ? 1 : 0;
    const gatherP = phase === 'gather' ? p : phase === 'birth' ? 1 : 0;
    let aura = phase === 'gather' ? gatherP * gatherP * 0.28 : phase === 'channel' ? 0.32 + channelP * 0.32 : 0.6;
    if (phase === 'channel') aura *= 0.82 + 0.18 * Math.sin(time * 16.0);
    if (phase === 'birth') aura *= Math.max(0, 1 - p * 2.2);
    this.splitSeam.visible = aura > 0.015;
    if (this.splitSeam.visible) {
      this.splitSeam.material.opacity = aura;
      const sc = 1 + channelP * 0.28 + (phase === 'birth' ? p * 1.6 : 0);
      this.splitSeam.scale.set(2.1 * sc, 1.55 * sc, 1);
    }

    // 從生物體內核心的位置送出能量光束（軀體座標 → 世界座標）
    const from = this._tmpV1.set(
      this.pos.x + Math.sin(this.yaw) * 0.42,
      0.98,
      this.pos.z + Math.cos(this.yaw) * 0.42
    );
    this.reproduceRig.update(dt, time, { phase, p, from });

    if (s.elapsed >= REPRO_TOTAL) {
      s.active = false;
      s.phase = 'none';
      s.spawned = false;
      this.reproduceRig.end();
      this.splitSeam.visible = false;
      this.userTarget = null;
      this.state = 'idle';
      this.idleTimer = 1.5 + Math.random() * 1.3;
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

  /** 由 main.js 每幀傳入目前天氣狀態（只取用雨量，作為螢光橘雨傷害來源）。 */
  setWeather(state) {
    this.weatherRain = THREE.MathUtils.clamp(state?.rain ?? 0, 0, 1);
  }

  /** 被螢光橘雨滴打到：觸發一次「像被揍扁」的彈簧擠壓與悶響。 */
  _rainPunch() {
    const damage = 1 - this.health;
    this.punchAge = 0;
    this.punchStrength = 0.72 + 0.28 * damage + Math.random() * 0.12;
    this.punchSide = Math.random() < 0.5 ? -1 : 1;
    this.punchClock = (0.34 + Math.random() * 0.26) * (1 - damage * 0.28);
    this.landSquash = Math.max(this.landSquash, 0.28);
    this.wobble = Math.max(this.wobble, 0.65);
    this.sound?.hurt?.(0.35 + damage * 0.5);

    // 打中時濺出一點暗橘色雨滴火花
    if (this.sparks && Math.random() < 0.55) {
      const g = this.feedScale;
      this._tmpV1.set(
        this.pos.x + (Math.random() - 0.5) * 0.9 * g,
        (0.65 + Math.random() * 0.35) * g,
        this.pos.z + (Math.random() - 0.5) * 0.9 * g
      );
      this.sparks.burst(this._tmpV1, 0xc68a4b, 3);
    }
  }

  /**
   * 螢光橘雨傷害與死亡流程：
   *   - 淋到雨時生命值每秒遞減（滿雨量 4.5%/秒，依 RULES.md 的 2%～5%）
   *   - 雨滴週期性地把牠「揍扁」、扭動，體色漸漸暗沉
   *   - 生命值歸零 → 解體散落地面 → 幾秒後由下一個小個體接班（沒有就生成新主體）
   *   - 躲進地底呼吸孔（冬眠）、解體中或撲鏡頭事件期間不受雨傷
   *   - 雨停後緩慢修復（RULES.md 的雨後養分修補）
   */
  _updateRainDamage(dt, time) {
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.evoFlash *= Math.exp(-dt * 2.2);
    this.punchAge += dt;

    const disassembling = this.idleAction.type === 'disassemble';
    const resetting = this.resetAnim.active;
    const sheltered = this.dormantPower > 0.62 || disassembling || resetting || this.ambushLock;

    if (this.dead) {
      this.rainExposure *= Math.exp(-dt * 5);
      this.deathTimer += dt;
      this.hurtVisual += (1 - this.hurtVisual) * (1 - Math.exp(-dt * 3.0));
      this.painPower *= Math.exp(-dt * 8);
      if (this.deathTimer >= DEATH_HANDOFF_DELAY) this._succession();
      return;
    }

    const raw = sheltered ? 0 : this.weatherRain;
    this.rainExposure += (raw - this.rainExposure) * (1 - Math.exp(-dt * 4.5));

    const takingDamage = this.rainExposure > 0.06 && this.invulnTimer <= 0 && !disassembling && !resetting;
    if (takingDamage) {
      const before = this.health;
      this.health = Math.max(0, this.health - RAIN_DAMAGE_PER_SEC * this.rainExposure * dt);
      this.punchClock -= dt * (0.95 + (1 - this.health) * 1.15);
      if (this.punchClock <= 0) this._rainPunch();
      if (this.health <= 0 && before > 0) {
        this._dieFromRain();
        return;
      }
    } else if (this.rainExposure < 0.05 && !disassembling && !resetting) {
      // 雨停後緩慢修復（RULES.md：雨後養分修補）
      this.health = Math.min(1, this.health + dt * 0.022);
      this.punchClock = Math.min(this.punchClock, 0.16);
    }

    const damage = 1 - this.health;
    const targetHurt = Math.max(damage, this.rainExposure * 0.42);
    this.hurtVisual += (targetHurt - this.hurtVisual) * (1 - Math.exp(-dt * 2.8));

    const targetPain = disassembling || resetting
      ? 0
      : Math.max(damage * 0.92, this.rainExposure * 0.6) * (this.invulnTimer > 0 ? 0.25 : 1);
    this.painPower += (targetPain - this.painPower) * (1 - Math.exp(-dt * 4.2));
  }

  /** 雨傷致死：取消進行中的事、進入解體流程，計時後接班。 */
  _dieFromRain() {
    if (this.dead) return;
    this.health = 0;
    this._cancelSplitForDeath();
    this._abortHunt();
    this.startIdleAction('disassemble');
    this.dead = true;
    this.deathTimer = 0;
    this.painPower = 0;
    this.punchAge = 99;
    this.hurtVisual = Math.max(this.hurtVisual, 0.82);
    this.sound?.hurt?.(1, true);
    this.onDeath?.({ x: this.pos.x, z: this.pos.z });
  }

  _cancelSplitForDeath() {
    if (!this.split.active) return;
    this.split.active = false;
    this.split.phase = 'none';
    this.split.spawned = false;
    this.reproduceRig.end();
    this.splitSeam.visible = false;
    this.split.cooldown = 1.0;
  }

  /** 死亡後：優先切換到附近可接班的小個體；沒有就生成一隻新的主體。 */
  _succession() {
    if (!this.dead) return;
    const deadX = this.pos.x;
    const deadZ = this.pos.z;
    const b = this.bounds;
    const next = this.preyHerd?.takeoverNear?.(deadX, deadZ, 24) ?? null;

    let nx;
    let nz;
    let inherited = false;
    if (next) {
      nx = THREE.MathUtils.clamp(next.x, b.x[0] + 0.6, b.x[1] - 0.6);
      nz = THREE.MathUtils.clamp(next.z, b.z[0] + 0.6, b.z[1] - 0.6);
      inherited = true;
    } else {
      // 場景裡沒有可接班的小個體 → 在屍體旁生成新的主體
      const side = deadX > 0 ? -2.2 : 2.2;
      nx = THREE.MathUtils.clamp(deadX + side, b.x[0] + 0.6, b.x[1] - 0.6);
      nz = THREE.MathUtils.clamp(deadZ + 0.8, b.z[0] + 0.6, b.z[1] - 0.6);
    }
    this._reviveAt(nx, nz, inherited, next?.size ?? 0);
  }

  /** 在指定位置以全新狀態重生（接班或新生成的主體），保留同一個主控物件。 */
  _reviveAt(x, z, inherited = false, inheritedSize = 0) {
    this._abortHunt();
    this._cancelSplitForDeath();
    this._abortIdleAction();

    this.dead = false;
    this.deathTimer = 0;
    this.health = 1;
    this.rainExposure = 0;
    this.hurtVisual = 0;
    this.painPower = 0;
    this.punchAge = 99;
    this.punchStrength = 0;
    this.punchClock = 0.18;
    this.invulnTimer = 2.4;

    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.target.set(x, 0, z);
    this.userTarget = null;
    this.pendingMove = null;
    this.noticeTimer = 0;
    this.state = 'idle';
    this.idleTimer = 1.6;
    this.yaw = Math.random() * TAU;
    this.bodyYaw = this.yaw;
    this.yawRate = 0;
    this.turnLean = 0;
    this.stretch = 0;
    this.wobble = 0;
    this.landSquash = 0;

    // 新個體從小小的幼體重新開始進化；若接班的小個體有覓食長大，起點會略大一些。
    const inheritedBoost = inherited && inheritedSize > 0
      ? THREE.MathUtils.clamp(inheritedSize / 0.66, 0.9, 1.45)
      : 1;
    this.evoBaseScale = BASE_BODY_SCALE * inheritedBoost;
    this.feedScale = this.evoBaseScale;
    this.feedTarget = this.evoBaseScale;
    this.feedPulse = 0;
    this.evoFlash = 0.5;
    this.mealsEaten = 0;
    this.evolutionStage = 0;
    for (const tier of this.evoTiers) {
      tier.scale = 0;
      tier.group.visible = false;
    }

    const a = this.idleAction;
    a.type = 'none';
    a.mode = 'none';
    a.after = null;
    a.t = 0;
    a.burstDone = false;
    a.burstFired = false;
    a.bursting = false;
    a.waveTimer = 0;
    a.reformDone = false;
    a.cooldown = 0;
    this.dormantPower = 0;
    this.ballPower = 0;
    this.scatterPower = 0;
    this.scatterOffset = 0;
    this.beaconPower = 0;
    this.ambushPower = 0;
    this.waveShape = 0;

    this.hunt.phase = 'idle';
    this.hunt.t = 0;
    this.hunt.prey = null;
    this.hunt.impactPrey = null;
    this.hunt.domePower = 0;
    this.hunt.beamPower = 0;
    this.hunt.vortexPower = 0;
    this.hunt.grown = false;
    this.hunt.cooldown = 2.0;

    this.split.active = false;
    this.split.phase = 'none';
    this.split.spawned = false;
    this.split.cooldown = 0;
    this.reproduceRig.end();
    this.splitSeam.visible = false;

    const ra = this.resetAnim;
    ra.active = false;
    ra.phase = 'none';
    ra.t = 0;
    ra.p = 0;
    ra.flash = 0;
    ra.flicker = 0;
    ra.birthP = 0;
    ra.releaseDone = false;
    ra.channel2Started = false;
    ra.afterT = 0;
    ra.afterP = 1;
    ra.screenFlash = 0;
    this.transformRig.update(0, 0, ra, this.pos.x, this.pos.z, this.feedScale, 0.96 * this.feedScale);
    this.transformPartsRig.end();
    for (const s of this.shards) s.mesh.material.emissiveIntensity = 0.85;

    this.group.position.set(x, 0, z);
    this.group.quaternion.identity();
    this.group.scale.setScalar(1);
    this.bodyHolder.scale.setScalar(1);
    this.bodyHolder.rotation.set(0, this.yaw, 0);
    this.bodyHolder.position.x = 0;
    this.huntRig.hideAll();

    // 接班／誕生閃光
    this.ripples?.spawn(this.pos, inherited ? 0xffc36a : 0x8ffff0);
    this.sparks?.burst(this._tmpV1.set(x, 1.0, z), 0xffd08a, 22);
    this.sparks?.burst(this._tmpV1.set(x, 1.35, z), 0x8ffff0, 14);
    this.sound?.evolve?.(0, false);
    this.onSuccession?.({ inherited, x, z });
  }

  update(dt, time) {
    const b = this.bounds;

    // 先跑「分裂」、「狩獵」、「R 重置進化」與「待機特殊動作」的狀態機
    this._updateSplit(dt, time);
    this._updateHunt(dt, time);
    this._updateResetAnim(dt, time);

    const hunting = this.hunt.phase !== 'idle';
    const busy = hunting || this.split.active || this.ambushLock || this.resetAnim.active;
    if (this.ambushLock) this.state = 'idle';
    this._updateIdleAction(dt, time, busy);
    this._updateScatterShards(time);
    this._updateBeaconWaves(dt);
    this._updateRainDamage(dt, time);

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
      if (this.idleAction.type === 'none' && !this.resetAnim.active) {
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
    // 休眠時只升高到「錨定」高度，不再像被長腳抬到半空；護環會包住硬化核心。
    // 休眠（地底呼吸孔）時身體往下沉，頭頂剛好縮進圓頂底下。
    // 身體變大時，整組軀體（含齒輪與腺體）同步放大，沉入地底時也要沉得更深。
    const growBase = this.feedScale;
    this.bodyHolder.position.y =
      (0.68 - this.dormantPower * 1.28 + this.ballPower * 0.26 - this.ambushPower * 0.16) * growBase;

    this.landSquash = Math.max(0, this.landSquash - dt * 2.6);
    // 發波時只剩「傘帽收縮／綻放」的形變，身體不上下浮動（避免像抽搐）
    const squash = this.landSquash * 0.11 - this.waveShape * 0.05;

    this.group.position.set(this.pos.x, this.bob, this.pos.z);

    // ── 根腳：把身體撐高時，六隻腳從底部伸出去插進地面 ─────────────
    const legPower = this.dormantPower;
    const sleepBeat = legPower > 0.02 ? 0.5 + 0.5 * Math.sin(time * 1.35) : 0;
    // 舊護環場景關閉，休眠視覺改為「地底呼吸孔」：圓頂、肋條、排氣管與地面電纜。
    this.hibernateRig.visible = false;
    this.hibernateField.visible = false;
    for (const band of this.hibernateBands) band.visible = false;
    this.hibernateNeedle.visible = false;
    this.hibernateTip.visible = false;

    // 呼吸：吸氣慢、吐氣短，用不對稱脈衝讓它像在呼吸而不是閃燈。
    const breath = 0.5 + 0.5 * Math.sin(time * 1.15);
    const breathPuff = Math.pow(breath, 3);
    const burrowGrow = THREE.MathUtils.smoothstep(legPower, 0.02, 0.96);
    const burrowVisible = legPower > 0.012;
    this.hibernateBurrow.visible = burrowVisible;

    if (burrowVisible) {
      // 只在水平方向隨生長放大；垂直方向留給呼吸起伏與尖峰伸縮。
      // 主體進化變大時，呼吸孔也跟著放大，才不會被巨大的軀體蓋住。
      const burrowGrowScale = 0.72 + burrowGrow * 0.28;
      this.hibernateBurrow.scale.set(
        burrowGrowScale * growBase,
        (1 + breathPuff * 0.03) * growBase,
        burrowGrowScale * growBase
      );

      // 磁場脈衝：每次週期性脈衝時，整團尖峰一起往外爆刺一下。
      if (this.hibernatePulse.active) {
        this.hibernatePulse.t += dt / this.hibernatePulse.duration;
        if (this.hibernatePulse.t >= 1) this.hibernatePulse.active = false;
      }
      const pulse = this.hibernatePulse.active
        ? Math.sin(Math.PI * THREE.MathUtils.clamp(this.hibernatePulse.t, 0, 1))
        : 0;

      // 黑亮材質：呼吸時微微透出青色，脈衝時更亮；尖峰伸縮交給下面的實例矩陣。
      this.hibernateFerroMat.opacity = legPower * 0.98;
      this.hibernateFerroMat.emissiveIntensity = legPower * (0.10 + breathPuff * 0.26 + pulse * 0.35);
      this.hibernatePuddleMat.opacity = legPower * 0.96;

      const spikes = this.hibernateBurrowSpikes;
      const spikeData = this.hibernateBurrowSpikeData;
      const dummy = this._ferroDummy;
      // 磁場強度：呼吸高峰與脈衝時整團向外刺得更長。
      const drive = 0.16 + 0.72 * breathPuff + 0.62 * pulse;
      for (let i = 0; i < spikeData.length; i++) {
        const s = spikeData[i];
        // 從丘頂往邊緣擴散的一圈圈波紋 + 每根尖峰的細顫
        const wave = 0.5 + 0.5 * Math.sin(time * 2.4 - s.ring * 6.2 + s.phase * 0.35);
        const flutter = 0.5 + 0.5 * Math.sin(time * (6.5 + s.rate * 3.5) + s.phase * 2.1);
        const len = s.height * burrowGrow * (0.30 + drive * (0.55 + 0.45 * wave) + flutter * 0.08);
        const rad = s.rad * (1.08 - 0.16 * Math.min(1, len / Math.max(0.001, s.height)));
        dummy.position.copy(s.pos);
        dummy.quaternion.copy(s.quat);
        dummy.scale.set(Math.max(0.02, rad), Math.max(0.02, len), Math.max(0.02, rad));
        dummy.updateMatrix();
        spikes.setMatrixAt(i, dummy.matrix);
      }
      spikes.instanceMatrix.needsUpdate = true;

      // 薄磁液灘隨著呼吸與脈衝稍微張開。
      this.hibernateBurrowPuddle.scale.set(1 + breathPuff * 0.035 + pulse * 0.07, 1 + breathPuff * 0.02, 1);

      this.hibernateBurrowGlow.material.opacity = legPower * (0.07 + breathPuff * 0.15 + pulse * 0.26);
      this.hibernateBurrowDirtMat.opacity = legPower * 0.5;
      this.hibernateBurrowRockMat.opacity = legPower;

      this.hibernateBurrowRing.material.opacity = legPower * (0.12 + breathPuff * 0.24 + pulse * 0.36);
      this.hibernateBurrowRing.scale.setScalar(1 + breathPuff * 0.05 + pulse * 0.12);
      this.hibernateBurrowCableMat.opacity = legPower * (0.55 + breathPuff * 0.3);

      // 五條地面電纜從外圍匯流到磁流體灘邊緣。
      for (let i = 0; i < this.hibernateBurrowCables.length; i++) {
        const a = i * Math.PI * 2 / 5 + 0.2;
        this._tmpV1.set(Math.cos(a) * 2.45, 0.03, Math.sin(a) * 2.45);
        this._tmpV2.set(Math.cos(a) * 1.62, 0.05, Math.sin(a) * 1.62);
        this._stretchCable(this.hibernateBurrowCables[i], this._tmpV1, this._tmpV2);
      }

      // 排氣：每 2.6–4 秒從尖峰縫隙吐出蒸氣與孢子。
      this.hibernateEmitTimer -= dt;
      if (this.hibernateEmitTimer <= 0) {
        this.hibernateEmitTimer = 2.6 + Math.random() * 1.4;
        const a = Math.random() * Math.PI * 2;
        const r = 0.35 + Math.random() * 0.85;
        const vx = Math.cos(a) * r;
        const vz = Math.sin(a) * r;
        const vy = 0.559 * Math.sqrt(Math.max(0, 1 - (r / 1.30) * (r / 1.30))) + 0.18;

        const count = 2 + Math.floor(Math.random() * 2);
        for (let k = 0; k < count; k++) {
          const puff = this.hibernatePuffs.find((item) => !item.sprite.visible);
          if (!puff) break;
          puff.sprite.position.set(
            vx + (Math.random() - 0.5) * 0.18,
            vy + (Math.random() - 0.5) * 0.08,
            vz + (Math.random() - 0.5) * 0.18
          );
          puff.velocity.set(
            (Math.random() - 0.5) * 0.18,
            0.5 + Math.random() * 0.32,
            (Math.random() - 0.5) * 0.18
          );
          puff.baseScale = 0.22 + Math.random() * 0.16;
          puff.duration = 1.3 + Math.random() * 0.7;
          puff.life = 0;
          puff.sprite.visible = true;
        }

        // 火花用世界座標
        this._tmpV1.set(vx, vy - 0.08, vz);
        this.hibernateBurrow.localToWorld(this._tmpV2.copy(this._tmpV1));
        this.sparks?.burst(this._tmpV2, 0x7dffe6, 5);
      }
    }

    // 排氣池每幀更新：即使剛解除休眠，也要讓最後幾團煙散完。
    for (const puff of this.hibernatePuffs) {
      if (!puff.sprite.visible) continue;
      puff.life += dt / puff.duration;
      if (puff.life >= 1) {
        puff.sprite.visible = false;
        continue;
      }
      const t = puff.life;
      puff.sprite.position.addScaledVector(puff.velocity, dt);
      puff.velocity.x += dt * 0.08;
      puff.sprite.scale.setScalar(puff.baseScale * (1 + t * 3.4));
      puff.sprite.material.opacity = (1 - t) * 0.26;
    }

    const hipY = this.bodyHolder.position.y - 0.46;
    for (const leg of this.legs) {
      // 沉入地底時腿會收回去，只剩地面上的呼吸孔。
      const visible = legPower < 0.45;
      leg.mesh.visible = visible;
      if (!visible) continue;

      const spread = 0.22 + legPower * 0.3;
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
        leg.mesh.material.emissiveIntensity = 0.25 + sleepBeat * 0.85;
      }

      const rootShow = false;
      for (const r of leg.rootlets) {
        r.mesh.visible = rootShow;
        if (!rootShow) continue;
        r.mesh.position.set(leg.foot.x * spread, 0.035, leg.foot.z * spread);
        r.mesh.quaternion.setFromUnitVectors(this._legDown, r.dir);
        const rr = (legPower - 0.5) / 0.5;
        r.mesh.scale.set(1, r.len * rr, 1);
        r.mesh.material.emissiveIntensity = 0.35 + sleepBeat * 1.1;
      }
    }

    // 吸食後的體型成長（平滑逼近目標）與吞嚥鼓脹；整組軀體（含體內齒輪、腺體）一起放大。
    // R 重置進化演出期間體型由 _updateResetAnim 控制縮小，這裡不插值以免打架。
    if (!this.resetAnim.active) {
      this.feedScale += (this.feedTarget - this.feedScale) * (1 - Math.exp(-dt * 2.0));
    }
    this.feedPulse *= Math.exp(-dt * 3.5);
    const grow = this.feedScale + this.feedPulse;
    this.bodyHolder.scale.setScalar(grow);

    // 螢光橘雨疼痛：像被連續揍扁的彈簧形變 + 高頻扭動
    let punch = 0;
    if (this.punchAge < 1.0) {
      const pa = this.punchAge;
      punch = pa < 0.06 ? pa / 0.06 : Math.exp(-(pa - 0.06) * 7.2) * Math.cos((pa - 0.06) * 22.0);
      punch *= this.punchStrength;
    }
    const hurtWriggle = this.painPower;
    const painXZ = Math.min(1.7, Math.max(0.58, 1 + punch * 0.30));
    const painY = Math.min(1.38, Math.max(0.42, 1 - punch * 0.46));
    const wrTwist = hurtWriggle * 0.055 * Math.sin(time * 12.8 + 2.1);
    const wrRoll = hurtWriggle * (0.22 * Math.sin(time * 11.7) + 0.08 * Math.sin(time * 19.3 + 1.1));
    const wrPitch = hurtWriggle * 0.14 * Math.sin(time * 14.6 + 0.7);
    const wrYaw = hurtWriggle * 0.16 * Math.sin(time * 9.9 + 0.3);
    const wrShiftX = hurtWriggle * 0.09 * Math.sin(time * 13.4 + 0.5);

    // 推進噴射時傘帽往前傾、滑行時優雅回仰，轉彎時側傾（冬眠時站直不動）
    const postureKeep = 1 - this.dormantPower * 0.95;
    // 捕獵吸引：整隻朝獵物壓低前傾，並帶一點左右搜尋的擺頭
    const huntPose =
      this.hunt.phase === 'attract' ? 1 :
      this.hunt.phase === 'drag' ? 1.2 :
      this.hunt.phase === 'compress' ? 1.15 : 0;
    this.huntLean += (huntPose * 0.34 - this.huntLean) * (1 - Math.exp(-dt * 6.0));
    const searchWobble = this.hunt.phase === 'attract' ? Math.sin(time * 4.6) * 0.075 : 0;
    this.bodyHolder.position.x = wrShiftX;
    this.bodyHolder.rotation.y = this.bodyYaw + searchWobble + wrYaw;
    this.bodyHolder.rotation.x =
      ((0.14 * this.thrustPower - 0.04 * (1 - this.thrustPower)) * speedNorm +
        Math.sin(this.pulsePhase) * 0.025) *
      postureKeep +
      this.huntLean * postureKeep +
      wrPitch;
    this.bodyHolder.rotation.z = this.turnLean * postureKeep + wrRoll;

    // 細緻形變主要由 vertex shader 驅動；這裡疊加整體伸縮、分裂、伏擊壓扁與縮球旋轉
    const stretch = this.stretch + this.wobble * 0.10;
    const splitWave = this.split.active
      ? Math.sin(Math.min(1, this.split.t) * Math.PI) * (0.7 + 0.3 * Math.sin(time * 8.0))
      : 0;
    const ambushWide = 1 + this.ambushPower * 0.18;
    const ambushFlat = 1 - this.ambushPower * 0.34;
    // 捕獵吸引程度（0 = 平常）：決定色素體往前凸、也決定本體略微前窄後長
    const huntingAttract = this.hunt.phase === 'attract'
      ? THREE.MathUtils.smoothstep(this.hunt.t, 0, 0.3) * 1.25
      : this.hunt.phase === 'drag'
        ? 1.2
        : this.hunt.phase === 'compress'
          ? 1.1
          : 0;
    if (this.ballPower > 0.25) {
      this.body.mesh.rotation.y += dt * (4.0 + this.ballPower * 9.0);
    } else {
      this.body.mesh.rotation.y = wrapAngle(this.yaw - this.bodyYaw);
    }
    this.body.mesh.scale.set(
      this.bodyRadius * painXZ * (1 + wrTwist) * (1 + squash * 0.45) * (1 - stretch * 0.32) * (1 + splitWave * 0.58) * ambushWide * (1 - huntingAttract * 0.08),
      this.bodyRadius * painY * (1 - squash * 0.65) * (1 + this.wobble * 0.06) * (1 - splitWave * 0.24) * ambushFlat * (1 - huntingAttract * 0.05),
      this.bodyRadius * painXZ * (1 - wrTwist) * (1 + squash * 0.35) * (1 + stretch * 0.65) * (1 + splitWave * 0.14) * ambushWide * (1 + huntingAttract * 0.24)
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
      (1 + this.landSquash * 0.14 + splitWave * 0.20) * painXZ * (1 + wrTwist) * ambushWide * skirtWaveXZ,
      1 * Math.max(0.6, 1 - punch * 0.28) * ambushFlat * skirtWaveY,
      (1 + this.landSquash * 0.14 + stretch * 0.55 + splitWave * 0.16) * painXZ * (1 - wrTwist) * ambushWide * skirtWaveXZ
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
    // 繁殖時身體表面亮起共振波紋（借用誘捕的 uBeacon 著色器波段）
    const reproBeacon = this.split.active
      ? Math.sin(Math.min(1, this.split.t) * Math.PI) * 0.78
      : 0;
    this.body.uniforms.uBeacon.value = Math.max(this.beaconPower, reproBeacon);
    this.body.uniforms.uHuntAttract.value = huntingAttract;
    this.body.uniforms.uHurt.value = this.hurtVisual;
    const evolveVisual = THREE.MathUtils.clamp(
      this.evolutionStage / MAX_EVOLUTION_STAGE + this.evoFlash * 0.35,
      0,
      1
    );
    this.body.uniforms.uEvolve.value = evolveVisual;
    this.body.uniforms.uPain.value = THREE.MathUtils.clamp(
      this.painPower + Math.max(0, punch) * 0.45,
      0,
      1
    );
    // R 重置進化的高頻閃爍（0..1）：同步餵給軀體、裙緣與腳下黏液灘
    // done 階段新個體仍帶著一層白光慢慢退去，所以 phase 不等於 none 都送進 shader
    const resetFlash = this.resetAnim.phase !== 'none' ? this.resetAnim.flicker : 0;
    this.body.uniforms.uFlash.value = resetFlash;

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
    this.skirt.uniforms.uHurt.value = this.hurtVisual;
    this.skirt.uniforms.uPain.value = this.painPower;
    this.skirt.uniforms.uEvolve.value = evolveVisual;
    this.skirt.uniforms.uFlash.value = resetFlash;

    this.pool.uniforms.uTime.value = time;
    this.pool.uniforms.uHurt.value = this.hurtVisual;
    this.pool.uniforms.uFlash.value = resetFlash;
    // 休眠是沉入地底，不是被抬起來，所以黏液灘不再跟著升高。
    this.pool.uniforms.uLift.value = THREE.MathUtils.clamp(
      this.bob * 3.5 + this.scatterPower * 0.85 + this.ballPower * 0.6,
      0,
      1
    );

    // 齒輪隨水母每次收縮噴射同步加速咬合；冬眠時停轉、解體時飛散翻滾
    const resetPhase = this.resetAnim.phase;
    const resetSpin = resetPhase === 'charge' || resetPhase === 'channel'
      ? 3.4 * (0.4 + this.resetAnim.flash)
      : 0;
    const preSpinBoost =
      (this.idleAction.type === 'disassemble' && this.idleAction.t < 0.55 ? 4.2 : 0) + resetSpin;
    // 繁殖時齒輪加速咬合，像把機械能量整個催起來
    const reproSpin =
      this.split.active
        ? this.split.phase === 'channel' ? 2.9 : this.split.phase === 'gather' ? 1.5 : 1.0
        : 0;
    const gearSpeed =
      (1.0 + this.thrustPower * 1.45 + preSpinBoost + reproSpin) *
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
      d.mount.position.set(
        (d.base.x + Math.sin(time * d.speed + d.phase) * d.ampX) * pullIn * inBody + d.land.x * k,
        (d.base.y + Math.sin(time * d.speed * 1.37 + d.phase * 1.7) * d.ampY) * pullIn * inBody + d.land.y * k + arc,
        (d.base.z + Math.cos(time * d.speed * 0.81 + d.phase * 2.1) * d.ampZ) * pullIn * inBody + d.land.z * k
      );
      // 基礎傾角 + 散射翻滾：齒輪不再全部貼在同一個平面
      d.mount.rotation.set(
        d.tilt[0] + d.landSpinX * k + d.tumbleX * k,
        d.tilt[1] + d.landSpinY * k + d.tumbleY * k,
        d.tilt[2] + d.tumbleZ * k
      );
      gear.update(dt, gearSpeed);
    }

    // 衛星齒輪：繞著主輪公轉，公轉一圈會咬過主輪的每一段齒
    const orbitAlive = 1 - this.dormantPower * 0.95 - this.scatterPower;
    for (let i = 0; i < this.orbitGears.length; i++) {
      const o = this.orbitGears[i];
      o.angle += dt * o.speed * Math.max(0, gearSpeed) * orbitAlive * 0.6;
      o.pivot.position.set(Math.cos(o.angle) * o.radius, Math.sin(o.angle) * o.radius, 0.07);
      // 衛星齒輪隨進化階段陸續長出來：第 1 階多一顆、第 2 階再多一顆
      o.pivot.visible = this.scatterOffset < 0.35 && this.evolutionStage >= i + 1;
      o.gear.update(dt, gearSpeed);
    }

    // 機械零件：天線擺動、電路板呼吸、線圈發熱；解體時整組縮掉
    const mechAwake = Math.max(0, (1 - this.dormantPower) * (1 - this.scatterPower));
    for (const a of this.mechParts.antennae) {
      a.mount.rotation.x = a.baseTilt + Math.sin(time * 1.6 + a.phase) * 0.06 * mechAwake + this.thrustPower * 0.14;
      a.mount.rotation.z = a.baseTilt * 0.4 + Math.cos(time * 1.25 + a.phase) * 0.07 * mechAwake + this.turnLean * 0.6;
      const pulse = 0.5 + 0.5 * Math.sin(time * 3.2 + a.phase);
      a.tip.material.opacity = (0.45 + pulse * 0.5) * mechAwake;
      a.halo.material.opacity = 0.4 * pulse * mechAwake;
    }
    this.mechParts.pcbMat.emissiveIntensity =
      (0.18 + 0.82 * (0.6 + 0.4 * Math.sin(time * 2.1))) * (0.15 + 0.85 * mechAwake);
    this.mechParts.coilMat.emissiveIntensity =
      (0.15 + 0.85 * (0.5 + 0.5 * Math.sin(time * 5.6))) * (0.15 + 0.85 * mechAwake);
    this.mechParts.rodMat.emissiveIntensity = 0.3 + 0.4 * mechAwake;
    this.mechRig.scale.setScalar(THREE.MathUtils.clamp(1 - this.scatterPower * 0.98, 0.02, 1));
    this.mechRig.rotation.y = Math.sin(time * 0.4) * 0.06;
    const crankAngle = this.gears[2].wheel.rotation.z;
    const crankX = -0.50 + Math.cos(crankAngle) * 0.17;
    const crankY = 0.68 + Math.sin(crankAngle) * 0.17;
    const pistonX = 0.43 + Math.cos(crankAngle) * 0.14;
    this.crankPin.position.set(crankX, crankY, 0.15);
    this.pistonHead.position.x = pistonX;
    const rodDx = pistonX - crankX;
    const rodDy = 0.88 - crankY;
    this.pistonRod.position.set((pistonX + crankX) * 0.5, (0.88 + crankY) * 0.5, 0.15);
    this.pistonRod.scale.x = Math.sqrt(rodDx * rodDx + rodDy * rodDy);
    this.pistonRod.rotation.z = Math.atan2(rodDy, rodDx);

    // 中央陀螺護環和三支活塞各自有不同相位，讓內部出現「同步但不整齊」的機械節奏。
    const inner = this.innerMechanics;
    const innerAlive = Math.max(0, mechAwake);
    inner.rig.visible = innerAlive > 0.02;
    inner.rotor.rotation.z += dt * gearSpeed * 2.8;
    inner.rotor.rotation.y = Math.sin(time * 1.7) * 0.14;
    for (let i = 0; i < inner.rings.length; i++) {
      const ring = inner.rings[i];
      ring.rotation.z += dt * gearSpeed * (i % 2 ? -0.8 : 0.55);
      ring.material.emissiveIntensity = (0.22 + 0.72 * (0.5 + 0.5 * Math.sin(time * 3.0 + i))) * innerAlive;
    }
    for (let i = 0; i < inner.pistons.length; i++) {
      const piston = inner.pistons[i];
      const y = piston.baseY + Math.sin(time * (4.2 + i * 0.25) * Math.max(0.2, gearSpeed) + piston.phase) * 0.105 * innerAlive;
      piston.head.position.y = y;
      const rod = inner.rods[i];
      rod.position.set(piston.head.position.x, (piston.barrel.position.y + y) * 0.5, piston.head.position.z);
      rod.scale.y = Math.max(0.1, Math.abs(y - piston.barrel.position.y) * 2.0);
      rod.quaternion.setFromUnitVectors(this._tmpV1.set(0, 1, 0), this._tmpV2.set(0, y - piston.barrel.position.y, 0).normalize());
      piston.head.material.emissiveIntensity = (0.55 + 0.8 * (0.5 + 0.5 * Math.sin(time * 5.0 + piston.phase))) * innerAlive;
    }

    const exhaustOn = gearSpeed > 0.35 && this.dormantPower < 0.35 && this.scatterPower < 0.2;
    this.steamTimer -= dt;
    if (exhaustOn && this.steamTimer <= 0) {
      const puff = this.engineSmoke.find((item) => !item.sprite.visible);
      if (puff) {
        puff.sprite.position.set(0.82 + (Math.random() - 0.5) * 0.16, 1.30, 0.12);
        puff.velocity.set(0.14 + Math.random() * 0.2, 0.48 + Math.random() * 0.28, 0.06 + (Math.random() - 0.5) * 0.14);
        puff.baseScale = 0.18 + Math.random() * 0.12;
        puff.duration = 0.72 + Math.random() * 0.42;
        puff.life = 0;
        puff.sprite.visible = true;
      }
      this.steamTimer = 0.22 + Math.random() * 0.30;
    }
    for (const puff of this.engineSmoke) {
      if (!puff.sprite.visible) continue;
      puff.life += dt / puff.duration;
      if (puff.life >= 1) {
        puff.sprite.visible = false;
        continue;
      }
      const t = puff.life;
      puff.sprite.position.addScaledVector(puff.velocity, dt);
      puff.sprite.scale.setScalar(puff.baseScale * (1 + t * 2.0));
      puff.sprite.material.opacity = (1 - t) * 0.20;
    }

    // 進化器官：每一階的附肢慢慢「長出來」，解體、縮球、冬眠或死亡時收回去；
    // 受傷時也會跟內部腺體一起變暗。
    const evoHide = Math.max(
      this.dead ? 1 : 0,
      THREE.MathUtils.smoothstep(this.scatterPower, 0.02, 0.2),
      THREE.MathUtils.smoothstep(this.ballPower, 0.18, 0.55),
      THREE.MathUtils.smoothstep(this.dormantPower, 0.12, 0.5)
    );
    const evoGlowScale = (0.35 + 0.65 * evolveVisual) * (1 - this.hurtVisual * 0.72) * (1 + resetFlash * 2.2);
    for (const mat of this.evoMaterials) {
      mat.emissiveIntensity = mat.userData.baseGlow * evoGlowScale;
    }
    this.evoMatGlow.opacity = THREE.MathUtils.clamp(
      0.55 + 0.4 * evolveVisual - this.hurtVisual * 0.4 + resetFlash * 0.4,
      0.12,
      0.98
    );
    for (let i = 0; i < this.evoTiers.length; i++) {
      const tier = this.evoTiers[i];
      const target = this.evolutionStage > i ? 1 : 0;
      tier.scale += (target - tier.scale) * (1 - Math.exp(-dt * 3.2));
      const show = tier.scale > 0.015 && evoHide < 0.96;
      tier.group.visible = show;
      if (!show) continue;
      const s = tier.scale * (1 - evoHide) * (1 + this.evoFlash * 0.12);
      tier.group.scale.setScalar(Math.max(0.001, s * tier.baseScale));
      tier.group.rotation.y = time * tier.spin + i * 0.4;
      tier.group.rotation.x = Math.sin(time * 1.1 + i) * 0.03;
      tier.group.position.y = Math.sin(time * 1.6 + i * 1.3) * 0.025;
    }

    // 腺體與核心：冬眠暗下去、伏擊略暗潛伏、解體跟著往外散飛；繁殖集氣時整體更亮
    const reproGlow = this.split.active ? Math.sin(Math.min(1, this.split.t) * Math.PI) : 0;
    const glowFactor =
      (1 - this.dormantPower * 0.95) *
      (1 - this.ambushPower * 0.62) *
      (1 - this.hurtVisual * 0.72) *
      (1 + reproGlow * 0.55) *
      (1 + evolveVisual * 0.45) *
      (1 + resetFlash * 1.6);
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
      g.halo.scale.setScalar(g.base * pulse * 1.15 * (1 - this.dormantPower * 0.75) * (1 + resetFlash * 0.35));
      g.halo.material.opacity = Math.min(1, 0.55 * glowFactor);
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
    const ingestGlow =
      this.hunt.phase === 'absorb'
        ? 1 + 0.75 * (0.5 + 0.5 * Math.sin(time * 18))
        : 1 + reproGlow * 0.35;
    this.core.scale.setScalar((1 + Math.sin(time * 2.6) * 0.16 + this.thrustPower * 0.18) * ingestGlow * (1 - this.dormantPower * 0.4));
    this.core.material.opacity = Math.min(1, 0.9 * glowFactor * sleepHeartbeat * ingestGlow);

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
    const shadowScale = 4.6 * this.feedScale * (1 - this.bob * 1.4);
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
