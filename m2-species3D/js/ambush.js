import * as THREE from '../vendor/three.module.js';

/**
 * 第四面牆互動：主生物突然「一團包到鏡頭面前」，
 * 整團半透明黏液像布一樣罩住整個視野，把我們包在裡面；
 * 包覆完成之後，觸手才從身體內部慢慢浮現，一條一條伸向鏡頭「戳戳」，
 * 每戳一下鏡頭就震動、表面甩出青橘色波動光，最後再退回原位。
 *
 * 流程（總長 4.4 秒）：
 *   0.00–0.50  察覺：原地壓低、身體鼓脹一團、面向鏡頭蓄勢
 *   0.50–1.00  撲躍：整團沿拋物線罩向鏡頭，越靠近越大、邊緣黏液暗角從四周收攏
 *   1.00–3.35  包覆：整團貼在鏡頭前；1.02 秒後觸手才從體內長出，
 *              依序伸到鏡頭前戳點（每次有咬合聲、鏡頭震動與波動光）
 *   3.35–3.90  撤退：觸手縮回、整團沿拋物線彈回原位
 *   3.90–4.40  落地：餘震消退，解除鎖定
 *
 * 只在主生物閒置／漫遊（沒有狩獵、繁殖、待機特殊動作）時才會自動觸發，
 * 也可以按「5」或點底部「撲鏡頭」按鈕主動呼叫。
 */

const NOTICE_END = 0.5;
const LEAP_END = 1.0;
const COVER_END = 3.35;
const RETREAT_END = 3.9;
const TOTAL = 4.4;

// 觸手開始從體內冒出的時間（必須在包覆完成後）
const TENTACLE_APPEAR = 1.02;

// 戳向鏡頭的時間（絕對秒數）
const BITE_TIMES = [1.32, 1.72, 2.12, 2.5, 2.86, 3.12];

// 波動光：撲到臉上與每次戳擊時各甩出一組三圈（青／橘加色光環）
const WAVE_BURSTS = [1.0, ...BITE_TIMES];
const WAVE_DELAYS = [0, 0.16, 0.34];
const WAVE_SCALES = [1.0, 0.86, 0.72];
const WAVE_LIVES = [1.15, 0.94, 0.76];

// 觸手配置：fx / fy 是螢幕上的相對位置（±1 = 畫面半寬／半高）
//   poke 指定這條觸手負責第幾個戳擊時刻（-1 = 只擺動不戳）
const TENTACLE_DEFS = [
  { fx: -0.46, fy: 0.44, phase: 0.2, poke: 0 },
  { fx: 0.52, fy: 0.3, phase: 1.4, poke: 1 },
  { fx: -0.3, fy: -0.5, phase: 2.6, poke: 2 },
  { fx: 0.34, fy: -0.52, phase: 3.7, poke: 3 },
  { fx: -0.62, fy: -0.06, phase: 4.5, poke: 4 },
  { fx: 0.6, fy: -0.14, phase: 5.4, poke: 5 },
  { fx: 0.04, fy: 0.58, phase: 0.9, poke: -1 },
];
const TENTACLE_SEGMENTS = 10;

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInQuad(t) {
  return t * t;
}

function makeSoftGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.25, 'rgba(255, 226, 184, 0.82)');
  grad.addColorStop(0.55, 'rgba(255, 160, 84, 0.3)');
  grad.addColorStop(1, 'rgba(255, 120, 40, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

export class AmbushSystem {
  constructor({ scene, camera, creature, ripples, sparks, sound, overlay, glowTexture }) {
    this.scene = scene;
    this.camera = camera;
    this.creature = creature;
    this.ripples = ripples;
    this.sparks = sparks;
    this.sound = sound;
    this.overlay = overlay;
    this.glowTexture = glowTexture || null;

    this.active = false;
    this.t = 0;
    this.phase = 'idle';
    this.timeScale = 1;

    // 自動觸發計時：第一次比較快（約 16–28 秒），之後每 28–48 秒一次
    this.autoTimer = 16 + Math.random() * 12;
    this.cooldown = 0;

    // 鏡頭震動與側傾（main.js 會加到相機上）
    this.shakeX = 0;
    this.shakeY = 0;
    this.roll = 0;

    this._bitesDone = 0;
    this._startPos = new THREE.Vector3();
    this._tmpPos = new THREE.Vector3();
    this._tmpPos2 = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._basisX = new THREE.Vector3();
    this._basisY = new THREE.Vector3();
    this._basisZ = new THREE.Vector3();
    this._basisMat = new THREE.Matrix4();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._camPos = new THREE.Vector3();
    this._faceQuat = new THREE.Quaternion();
    this._coverQuat = new THREE.Quaternion();
    this._identityQuat = new THREE.Quaternion();
    this._tv1 = new THREE.Vector3();
    this._tv2 = new THREE.Vector3();
    this._tv3 = new THREE.Vector3();
    this._tv4 = new THREE.Vector3();

    // ── 觸手：包覆之後才從體內冒出來，伸向鏡頭戳點 ─────────────────
    this._buildTentacles();

    // ── 波動光：貼在生物身體前方的青橘色擴散光環（不是口器） ────────
    this._buildWaveRings();
  }

  // ── 建構：觸手 ────────────────────────────────────────────────────
  _buildTentacles() {
    // 三種由深到亮的材質：根部藏在體內暗處，中段透出青綠，尖端帶橘金亮光
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x081416,
      emissive: 0x0d5e54,
      emissiveIntensity: 1.1,
      roughness: 0.3,
      metalness: 0.25,
      transparent: true,
      opacity: 0.96,
    });
    const midMat = new THREE.MeshStandardMaterial({
      color: 0x0c2220,
      emissive: 0x23d4bd,
      emissiveIntensity: 1.5,
      roughness: 0.24,
      metalness: 0.25,
      transparent: true,
      opacity: 0.95,
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0x241508,
      emissive: 0xffa040,
      emissiveIntensity: 2.0,
      roughness: 0.22,
      metalness: 0.2,
      transparent: true,
      opacity: 0.95,
    });
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0xfff0d2,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    const glowMat = new THREE.SpriteMaterial({
      map: this.glowTexture || makeSoftGlowTexture(),
      color: 0xffc890,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.tentacleMats = { baseMat, midMat, tipMat, orbMat, glowMat };

    // 每節都是「起點粗、終點細」的圓滑圓錐，原點在起點、往 +Y 長 1 單位；相接處略重疊
    const segGeo = new THREE.CylinderGeometry(0.72, 1.0, 1, 10, 1, true);
    segGeo.translate(0, 0.5, 0);
    const tipGeo = new THREE.ConeGeometry(1, 1, 12, 1);
    tipGeo.translate(0, 0.5, 0);
    const orbGeo = new THREE.SphereGeometry(1, 12, 10);

    this.tentacles = [];
    for (let i = 0; i < TENTACLE_DEFS.length; i++) {
      const def = TENTACLE_DEFS[i];
      const segments = [];
      for (let j = 0; j < TENTACLE_SEGMENTS; j++) {
        const mat = j < 3 ? baseMat : j < 7 ? midMat : tipMat;
        const mesh = new THREE.Mesh(segGeo, mat);
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.renderOrder = 9;
        this.creature.group.add(mesh);
        segments.push(mesh);
      }
      const cone = new THREE.Mesh(tipGeo, tipMat);
      cone.visible = false;
      cone.frustumCulled = false;
      cone.renderOrder = 10;
      this.creature.group.add(cone);

      const orb = new THREE.Mesh(orbGeo, orbMat);
      orb.visible = false;
      orb.frustumCulled = false;
      orb.renderOrder = 12;
      this.creature.group.add(orb);

      // 尖端柔光（Sprite 永遠面向鏡頭，戳到眼前時才不會變成一顆白球）
      const glow = new THREE.Sprite(glowMat);
      glow.visible = false;
      glow.frustumCulled = false;
      glow.renderOrder = 13;
      this.creature.group.add(glow);

      // 預先配置貝茲曲線取樣點（每幀重複使用）
      const points = [];
      for (let j = 0; j <= TENTACLE_SEGMENTS; j++) points.push(new THREE.Vector3());

      this.tentacles.push({ def, segments, cone, orb, glow, points });
    }
  }

  // ── 建構：波動光環 ────────────────────────────────────────────────
  _buildWaveRings() {
    this.waveRings = [];
    const geo = new THREE.RingGeometry(0.935, 1.0, 72);
    const total = WAVE_BURSTS.length * WAVE_DELAYS.length;
    for (let i = 0; i < total; i++) {
      const burst = Math.floor(i / WAVE_DELAYS.length);
      const k = i % WAVE_DELAYS.length;
      const mat = new THREE.MeshBasicMaterial({
        color: (burst + k) % 2 === 0 ? 0x45ffe4 : 0xffbe6e,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      // 生物本地 +Z 面向鏡頭；放在靠近身體中心處，光環由體內往外擴散
      mesh.position.set(0, 0.68, 0.4);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 11;
      this.creature.group.add(mesh);
      this.waveRings.push({
        mesh,
        spawnT: WAVE_BURSTS[burst] + WAVE_DELAYS[k],
        life: WAVE_LIVES[k],
        maxScale: WAVE_SCALES[k],
      });
    }
  }

  /** 依目前事件時間更新波動光：由中心向外擴散、變淡（除錯 seek 也能正確顯示） */
  _updateWaveRings(t, cover = null) {
    const bodyR = cover ? cover.bodyR : 1.18;
    const depth = bodyR * 0.32;
    const cy = cover ? cover.centerY : 0.68;
    for (const item of this.waveRings) {
      item.mesh.position.set(0, cy, depth);
      const u = (t - item.spawnT) / item.life;
      if (u < 0 || u >= 1) {
        item.mesh.visible = false;
        continue;
      }
      item.mesh.visible = true;
      // 從身體大小的 1/4 開始擴散，最大約到鏡頭半高的 1.6 倍
      item.mesh.scale.setScalar(bodyR * (0.24 + u * (0.28 + 1.05 * item.maxScale)));
      item.mesh.material.opacity = Math.pow(1 - u, 1.5) * 0.62;
    }
  }

  /** 現在是否可以觸發（生物忙於狩獵／繁殖／解體／冬眠／誘捕／其他事件時不觸發） */
  canTrigger(blocked = false) {
    if (blocked || this.active || this.cooldown > 0) return false;
    const c = this.creature;
    if (!c || c.ambushLock || c.dead) return false;
    if (c.resetAnim?.active) return false;
    if (c.hunt.phase !== 'idle') return false;
    if (c.split.active) return false;
    if (c.idleAction.type !== 'none') return false;
    return true;
  }

  /** 主動觸發（按鈕／按鍵 5／隨機計時共用）；成功回傳 true */
  trigger(force = false) {
    if (!force && !this.canTrigger(false)) return false;
    if (this.active) return false;
    const c = this.creature;
    // R 重置進化演出期間不得被打斷（連 debugSeek 的 force 也不行）
    if (c.resetAnim?.active) return false;
    this.active = true;
    this.t = 0;
    this.phase = 'notice';
    this._bitesDone = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.roll = 0;

    c.ambushLock = true;
    // 停住、面向鏡頭方向；保留目前位置作為跳回來的落點
    c.userTarget = null;
    c.target.copy(c.pos);
    c.state = 'idle';
    c.idleTimer = 1e6;
    c.vel.multiplyScalar(0.1);
    this._startPos.set(c.pos.x, 0, c.pos.z);

    this.sound?.ambush('notice');
    return true;
  }

  update(dt, time, blocked = false) {
    // 自動觸發計時器
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt * this.timeScale);
    if (!this.active) {
      this.shakeX = 0;
      this.shakeY = 0;
      this.roll = 0;
      if (blocked) return;
      this.autoTimer -= dt;
      if (this.autoTimer <= 0) {
        if (this.canTrigger(blocked)) {
          this.trigger();
        } else {
          this.autoTimer = 2.0 + Math.random() * 2.0;
        }
      }
      if (this.overlay) this.overlay.style.opacity = '0';
      this._updateWaveRings(-1);
      this._hideTentacles();
      return;
    }

    const step = dt * this.timeScale;
    const prevT = this.t;
    if (step > 0) this.t = Math.min(TOTAL, this.t + step);
    const t = this.t;

    // 進入各階段時的音效與事件
    if (prevT < NOTICE_END && t >= NOTICE_END) {
      this.sound?.ambush('leap');
    }
    if (prevT < LEAP_END && t >= LEAP_END) {
      this.sound?.ambush('slam');
    }
    if (prevT < COVER_END && t >= COVER_END) {
      this.sound?.ambush('retreat');
    }
    if (prevT < RETREAT_END && t >= RETREAT_END) {
      this.sound?.ambush('land');
      this._landingBurst();
    }

    // 戳擊（觸手伸到鏡頭前戳一下）
    while (this._bitesDone < BITE_TIMES.length && t >= BITE_TIMES[this._bitesDone]) {
      this.sound?.ambush('chomp', this._bitesDone);
      this._bitesDone++;
    }

    this._applyPose(time, t);

    if (t >= TOTAL) this._finish();
  }

  _landingBurst() {
    const c = this.creature;
    const p = this._tmpPos.set(c.pos.x, 0.1, c.pos.z);
    this.ripples?.spawn(c.pos, 0x8ffff0);
    this.sparks?.burst(p.setY(0.75), 0x8ffff0, 14);
    c.landSquash = 0.9;
  }

  _hideTentacles() {
    if (!this.tentacles) return;
    for (const t of this.tentacles) {
      for (const seg of t.segments) seg.visible = false;
      t.cone.visible = false;
      t.orb.visible = false;
      t.glow.visible = false;
    }
  }

  _finish() {
    const c = this.creature;
    this.active = false;
    this.phase = 'idle';
    c.ambushLock = false;
    c.ambushPower = 0;
    this.cooldown = 1.5;
    this.autoTimer = 26 + Math.random() * 20;
    this.shakeX = 0;
    this.shakeY = 0;
    this.roll = 0;
    if (this.overlay) {
      this.overlay.style.opacity = '0';
      this._setOverlayVars(1.02, 0, 0, 0);
    }
    for (const item of this.waveRings) item.mesh.visible = false;
    this._hideTentacles();
    // 立刻把群組還原到地面原位（下一幀 creature.update 也會再設一次）
    c.group.position.set(c.pos.x, 0, c.pos.z);
    c.group.quaternion.identity();
    c.group.scale.setScalar(1);
    c.state = 'walk';
    c.idleTimer = 0.6;
  }

  _setOverlayVars(wrap, pokeAlpha, pokeX, pokeY) {
    if (!this.overlay) return;
    this.overlay.style.setProperty('--wrap', wrap.toFixed(3));
    this.overlay.style.setProperty('--poke-alpha', pokeAlpha.toFixed(3));
    this.overlay.style.setProperty('--poke-x', `${pokeX.toFixed(1)}%`);
    this.overlay.style.setProperty('--poke-y', `${pokeY.toFixed(1)}%`);
  }

  /** 相機座標基底：f 往場景、r 向右、u 向上、camPos 相機世界座標 */
  _readCamera() {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this._camPos.setFromMatrixPosition(cam.matrixWorld);
    const e = cam.matrixWorld.elements;
    this._right.set(e[0], e[1], e[2]).normalize();
    this._up.set(e[4], e[5], e[6]).normalize();
    this._fwd.set(-e[8], -e[9], -e[10]).normalize();
  }

  /** 建立「面向鏡頭」的旋轉：生物本地 +Z 朝向相機 */
  _faceQuatFrom(point, target) {
    // z = 生物指向相機；x = up × z；y = z × x
    this._basisZ.subVectors(target, point).normalize();
    this._basisX.crossVectors(this._up, this._basisZ).normalize();
    this._basisY.crossVectors(this._basisZ, this._basisX).normalize();
    this._basisMat.makeBasis(this._basisX, this._basisY, this._basisZ);
    this._tmpQuat.setFromRotationMatrix(this._basisMat);
    return this._tmpQuat;
  }

  /** 包覆階段貼在鏡頭前的目標位置（回傳 group 原點；以身體大小自適應距離） */
  _coverPose(localTime, outPos, outQuat) {
    const c = this.creature;
    // 身體中心與半徑（跟著進化體型變大；鏡頭距離也跟著拉開，維持整團罩滿畫面）
    const centerY = Math.max(0.24, c.bodyHolder.position.y || 0.68);
    const feed = c.feedScale || 1;
    const bodyR = Math.max(0.4, c.bodyRadius * feed);
    const S = 1.0;

    // 戳擊脈衝：每戳一下整團往鏡頭壓近並鼓脹，像把臉貼得更緊
    let lunge = 0;
    let pokeFlash = 0;
    for (const b of BITE_TIMES) {
      const dtb = localTime - (b - LEAP_END);
      if (dtb >= 0) {
        const close = Math.exp(-dtb * 3.8);
        lunge += close * 0.19;
        pokeFlash += close * 0.5;
      } else {
        // 戳下去之前慢慢後縮蓄力
        const pre = THREE.MathUtils.clamp(1 + dtb / 0.18, 0, 1);
        lunge -= pre * 0.06;
      }
    }
    const swayX = Math.sin(localTime * 1.8) * 0.075 + Math.sin(localTime * 4.3) * 0.018;
    const swayY = Math.cos(localTime * 2.2) * 0.06;
    const bulge = 1 + pokeFlash * 0.042 + Math.sin(localTime * 3.1) * 0.012;
    const scale = S * bulge;
    // 鏡頭到身體中心的距離：整團大小約佔滿畫面、前緣永遠留一點空間不會穿過近裁剪面
    const dist = bodyR * 2.0 + 0.3 - lunge * bodyR * 0.7;

    outPos
      .copy(this._camPos)
      .addScaledVector(this._fwd, dist)
      .addScaledVector(this._right, swayX * bodyR * 0.55)
      .addScaledVector(this._up, swayY * bodyR * 0.55);

    this._faceQuatFrom(outPos, this._camPos);
    outQuat.copy(this._tmpQuat);
    // 身體中心在本地 y = centerY；把整團往下修正讓肚子對準螢幕中心
    outPos.addScaledVector(this._basisY, -centerY * scale);

    // 加一點扭動
    this._tmpQuat.copy(outQuat);
    const rollQ = new THREE.Quaternion().setFromAxisAngle(this._basisZ, Math.sin(localTime * 1.3) * 0.09);
    outQuat.copy(rollQ).multiply(this._tmpQuat);

    return {
      scale,
      bulge,
      biteFlash: pokeFlash,
      lunge,
      bodyR,
      centerY,
      dist,
      cameraZ: dist / scale,
    };
  }

  /** 戳擊脈衝：戳前微微後縮，戳出瞬間拉滿再慢慢收回 */
  _pokePulse(t, tp) {
    const d = t - tp;
    if (d < -0.16) return 0;
    if (d < 0) return -0.24 * smoothstep(-0.16, 0, d);
    const up = smoothstep(0, 0.05, d);
    const decay = Math.exp(-Math.max(0, d - 0.06) * 5.0);
    return up * decay;
  }

  /**
   * 更新觸手：包覆完成後才從體內浮現，平時只從半透明身體裡隱約透出，
   * 被分配到戳擊時刻的觸手會快速刺向鏡頭（本地 +Z）再縮回。
   */
  _updateTentacles(t, time, cover) {
    const cam = this.camera;
    const aspect = cam.aspect || 1.6;
    const halfTan = Math.tan(THREE.MathUtils.degToRad((cam.fov || 45) * 0.5));
    const centerY = cover.centerY;
    const camZ = cover.cameraZ;
    const bodyR = cover.bodyR;

    // 螢幕比例 (fx, fy) 在深度 z 對應的本地座標；fx / fy 以畫面半寬 / 半高為 1
    const screenToLocal = (fx, fy, z, out) => {
      const d = Math.max(0.04, camZ - z);
      const halfH = d * halfTan;
      out.x = fx * halfH * aspect;
      out.y = centerY + fy * halfH;
      out.z = z;
      return out;
    };

    // 觸手根部藏進身體內側；尖端戳向鏡頭前留一段距離，避免管身近到透視變形
    const rootZ = bodyR * 0.4;
    const tipGapWorld = 0.4 + bodyR * 0.16;
    const zFar = camZ - tipGapWorld / cover.scale;
    const p0 = this._tv1;
    const p1 = this._tv2;
    const p2 = this._tv3;

    this.tentacleMats.baseMat.emissiveIntensity = 1.0 + 0.2 * Math.sin(time * 3.4);
    this.tentacleMats.midMat.emissiveIntensity = 1.4 + 0.28 * Math.sin(time * 4.1 + 1.2);
    this.tentacleMats.tipMat.emissiveIntensity = 1.85 + 0.4 * Math.sin(time * 5.2 + 0.6);
    this.tentacleMats.glowMat.opacity = 0.72 + 0.14 * Math.sin(time * 7.5);

    for (let i = 0; i < this.tentacles.length; i++) {
      const ten = this.tentacles[i];
      const def = ten.def;
      const tStart = TENTACLE_APPEAR + i * 0.045;
      const appear = smoothstep(tStart, tStart + 0.34, t);
      const retract = 1 - smoothstep(COVER_END - 0.3, COVER_END - 0.04, t);
      const live = appear * retract;
      if (live <= 0.008) {
        for (const seg of ten.segments) seg.visible = false;
        ten.cone.visible = false;
        ten.orb.visible = false;
        ten.glow.visible = false;
        continue;
      }

      const poke = def.poke >= 0 ? this._pokePulse(t, BITE_TIMES[def.poke]) : 0;
      const pokePos = Math.max(0, poke);
      const rest = 0.42 + 0.05 * Math.sin(time * 1.7 + def.phase) + 0.04 * Math.sin(time * 2.3 + def.phase * 1.7);
      // ext：0 藏在體內 → 慢慢滑出約 0.42 隱約可見 → 1 戳到鏡頭前；出場與收回都沿長度滑動
      const ext = THREE.MathUtils.clamp(appear * retract * (rest + poke * 0.62), 0, 1.04);
      const zTip = rootZ + (zFar - rootZ) * ext;

      // 根部在身體內部、靠近中心；尖端維持在指定的螢幕位置
      const rootCurlX = Math.sin(time * 1.1 + def.phase) * 0.02;
      const rootCurlY = Math.cos(time * 1.4 + def.phase * 1.3) * 0.02;
      screenToLocal(
        def.fx * 0.4 + rootCurlX,
        def.fy * 0.4 + rootCurlY,
        rootZ + Math.sin(time * 1.8 + def.phase) * bodyR * 0.02,
        p0
      );

      const tipWiggle = 0.028 + pokePos * 0.03;
      const tipCurlX = Math.sin(time * 4.3 + def.phase * 1.6) * tipWiggle;
      const tipCurlY = Math.cos(time * 3.7 + def.phase) * tipWiggle;
      const tipScale = 0.94 + pokePos * 0.06;
      screenToLocal(
        def.fx * tipScale + tipCurlX,
        def.fy * tipScale + tipCurlY + pokePos * 0.03 * Math.sin(time * 26 + def.phase),
        zTip,
        p2
      );

      // 中段控制點：向旁邊彎一下，讓觸手有柔軟的曲線而不是直線
      const curl = Math.sin(time * 2.6 + def.phase * 1.9) * 0.13 * (1 - pokePos * 0.65);
      const curl2 = Math.cos(time * 2.2 + def.phase) * 0.09 * (1 - pokePos * 0.65);
      const zMid = rootZ + (zTip - rootZ) * 0.56;
      screenToLocal(
        def.fx * (0.68 + 0.16 * ext) + curl,
        def.fy * (0.68 + 0.16 * ext) + curl2,
        zMid,
        p1
      );

      // 貝茲曲線取樣
      const pts = ten.points;
      const N = TENTACLE_SEGMENTS;
      for (let j = 0; j <= N; j++) {
        const s = j / N;
        const u = 1 - s;
        pts[j].set(
          u * u * p0.x + 2 * u * s * p1.x + s * s * p2.x,
          u * u * p0.y + 2 * u * s * p1.y + s * s * p2.y,
          u * u * p0.z + 2 * u * s * p1.z + s * s * p2.z
        );
      }

      const baseRad = bodyR * 0.036 * (0.62 + 0.38 * live) * (1 + pokePos * 0.14);
      const dir = this._tv4;
      for (let j = 0; j < N; j++) {
        const seg = ten.segments[j];
        const a = pts[j];
        const b = pts[j + 1];
        dir.subVectors(b, a);
        const len = dir.length();
        if (len < 1e-4) {
          seg.visible = false;
          continue;
        }
        dir.multiplyScalar(1 / len);
        const s = j / N;
        const rad = baseRad * (1 - Math.pow(s, 0.85) * 0.8);
        seg.visible = true;
        seg.position.copy(a);
        seg.quaternion.setFromUnitVectors(UP, dir);
        seg.scale.set(rad, len * 1.14, rad);
      }

      // 尖端錐刺 + 發光點（大小跟著與鏡頭的距離縮放，戳到眼前仍是小光點而不是大燈泡）
      dir.subVectors(pts[N], pts[N - 1]);
      if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
      dir.normalize();
      const tipLen = baseRad * 2.6 * (1 + pokePos * 0.7);
      const tipRad = baseRad * 0.3 * (1 + pokePos * 0.15);
      ten.cone.visible = true;
      ten.cone.position.copy(pts[N]);
      ten.cone.quaternion.setFromUnitVectors(UP, dir);
      ten.cone.scale.set(tipRad, tipLen, tipRad);

      const depthLocal = Math.max(0.05, camZ - zTip);
      ten.orb.visible = true;
      ten.orb.position.copy(pts[N]).addScaledVector(dir, tipLen * 0.7);
      ten.orb.scale.setScalar(depthLocal * 0.012 * (0.8 + 0.5 * pokePos));
      ten.glow.visible = true;
      ten.glow.position.copy(pts[N]).addScaledVector(dir, tipLen * 0.72);
      const glowSize = depthLocal * (0.075 + 0.05 * pokePos) * (0.7 + 0.3 * live);
      ten.glow.scale.set(glowSize * 1.25, glowSize * 1.25, 1);
    }
  }

  _applyPose(time, t) {
    const c = this.creature;
    this._readCamera();

    // 相機震動與側傾（給下一幀 main.js 的 camera 用）
    let shake = 0.02;
    let rollT = 0;
    let overlayOpacity = 0;
    let wrapScale = 1.06;
    let flatten = 0;

    // 地面初始位置（生物 group 原點）
    const ground = this._tmpPos2.set(this._startPos.x, 0, this._startPos.z);

    // 準備包覆姿態（不管哪個階段都要有當下參考）
    const coverLocal = Math.max(0, Math.min(COVER_END - LEAP_END, t - LEAP_END));
    const coverPos = new THREE.Vector3();
    const coverQuat = new THREE.Quaternion();
    const coverInfo = this._coverPose(coverLocal, coverPos, coverQuat);
    const S_COVER = coverInfo.scale;

    if (t < NOTICE_END) {
      // ── 察覺：原地壓低、整團鼓起來蓄勢，面向鏡頭 ──
      this.phase = 'notice';
      const p = smoothstep(0, 1, t / NOTICE_END);
      flatten = 0.65 * p;
      const pulse = Math.sin(time * 10.5) * 0.03 * p;
      c.group.position.copy(ground);
      this._faceQuatFrom(ground, this._camPos);
      c.group.quaternion.slerpQuaternions(this._identityQuat, this._tmpQuat, p * 0.85);
      c.group.scale.set(
        1 + p * 0.16 + pulse,
        1 - p * 0.22 - pulse,
        1 + p * 0.16 + pulse
      );
      shake = 0.015 + p * 0.045;
      overlayOpacity = 0;
      wrapScale = 1.06;
    } else if (t < LEAP_END) {
      // ── 撲躍：整團像一團黏液罩向鏡頭，越近越大、邊緣暗角從四周收攏 ──
      this.phase = 'leap';
      const raw = (t - NOTICE_END) / (LEAP_END - NOTICE_END);
      const p = easeInQuad(raw);
      flatten = 0.55 * (1 - raw * 0.5);
      const pos = new THREE.Vector3().lerpVectors(ground, coverPos, p);
      pos.addScaledVector(UP, Math.sin(Math.PI * raw) * 2.6);
      c.group.position.copy(pos);
      this._faceQuatFrom(pos, this._camPos);
      c.group.quaternion.copy(this._tmpQuat);
      const s = THREE.MathUtils.lerp(1.02, S_COVER, p);
      const wobble = Math.sin(Math.PI * raw) * 0.06;
      const stretch = 1 + Math.sin(Math.PI * raw) * 0.14;
      c.group.scale.set(
        s / Math.sqrt(stretch) * (1 + wobble),
        s * stretch * (1 - wobble * 0.6),
        s / Math.sqrt(stretch) * (1 + wobble)
      );
      shake = 0.05 + raw * raw * 0.3;
      overlayOpacity = smoothstep(0.42, 1.0, raw) * 0.6;
      wrapScale = THREE.MathUtils.lerp(1.42, 1.02, smoothstep(0, 1, raw));
    } else if (t < COVER_END) {
      // ── 包覆：整團罩滿鏡頭，觸手從體內一根根冒出來戳向我們 ──
      this.phase = 'cover';
      flatten = 0;
      c.group.position.copy(coverPos);
      c.group.quaternion.copy(coverQuat);
      c.group.scale.setScalar(S_COVER);

      // 戳擊脈衝（不做口器，靠整團壓近、觸手戳點、波動光與鏡頭震動）
      let bitePulse = 0;
      for (const b of BITE_TIMES) {
        const rel = t - b;
        if (rel >= 0) bitePulse += Math.exp(-rel * 5.6);
      }
      shake = 0.085 + bitePulse * 0.34;
      rollT = Math.sin(time * 1.4) * 0.035 + bitePulse * Math.sin(time * 37) * 0.035;
      overlayOpacity = THREE.MathUtils.clamp(
        0.56 + bitePulse * 0.2 + Math.sin(time * 2.1) * 0.03,
        0,
        0.86
      );
      wrapScale = 0.98 + 0.025 * Math.sin(time * 1.9) + 0.05 * Math.exp(-coverLocal * 4.0);
    } else if (t < RETREAT_END) {
      // ── 撤退：整團往後彈回地面，觸手收回、暗角散開 ──
      this.phase = 'retreat';
      const raw = (t - COVER_END) / (RETREAT_END - COVER_END);
      const p = smoothstep(0, 1, raw);
      flatten = 0.25 * (1 - raw);
      const pos = new THREE.Vector3().lerpVectors(coverPos, ground, p);
      pos.addScaledVector(UP, Math.sin(Math.PI * raw) * 2.4);
      c.group.position.copy(pos);
      this._faceQuatFrom(pos, this._camPos);
      c.group.quaternion.copy(this._tmpQuat);
      const s = THREE.MathUtils.lerp(S_COVER, 1, smoothstep(0, 0.85, raw));
      const stretch = 1 + Math.sin(Math.PI * raw) * 0.12;
      c.group.scale.set(s / Math.sqrt(stretch), s * stretch, s / Math.sqrt(stretch));
      shake = 0.2 * (1 - raw) + 0.02;
      overlayOpacity = (1 - smoothstep(0, 0.65, raw)) * 0.58;
      wrapScale = THREE.MathUtils.lerp(1.0, 1.36, smoothstep(0, 1, raw));
    } else {
      // ── 落地收尾 ──
      this.phase = 'recover';
      const p = THREE.MathUtils.clamp((t - RETREAT_END) / (TOTAL - RETREAT_END), 0, 1);
      c.group.position.copy(ground);
      this._faceQuatFrom(ground, this._camPos);
      c.group.quaternion.copy(this._identityQuat).slerp(this._tmpQuat, 1 - p);
      c.group.scale.setScalar(1);
      shake = 0.045 * (1 - p);
      overlayOpacity = 0;
      wrapScale = 1.06;
    }

    c.ambushPower = flatten;

    this.shakeX = (Math.random() - 0.5) * 2 * shake;
    this.shakeY = (Math.random() - 0.5) * 2 * shake * 0.8;
    this.roll = rollT + (Math.random() - 0.5) * shake * 0.12;

    if (this.phase === 'cover') {
      this._updateTentacles(t, time, coverInfo);
    } else {
      this._hideTentacles();
    }
    this._updateWaveRings(t, coverInfo);

    // 戳擊閃光：用最近一次戳擊的觸手位置，在畫面上閃一下被戳到的亮點
    let pokeAlpha = 0;
    let pokeX = 50;
    let pokeY = 50;
    for (let i = 0; i < TENTACLE_DEFS.length; i++) {
      const def = TENTACLE_DEFS[i];
      if (def.poke < 0) continue;
      const p = this._pokePulse(t, BITE_TIMES[def.poke]);
      if (p > 0.01 && p > pokeAlpha) {
        pokeAlpha = p;
        pokeX = 50 + def.fx * 44;
        pokeY = 50 - def.fy * 44;
      }
    }
    pokeAlpha = this.phase === 'cover' ? Math.min(0.9, pokeAlpha) : 0;

    if (this.overlay) {
      this.overlay.style.opacity = overlayOpacity.toFixed(3);
      this._setOverlayVars(wrapScale, pokeAlpha, pokeX, pokeY);
    }
  }

  /** 除錯 / 截圖驗證用：固定在第 N 秒的姿態（不會自動推進） */
  debugSeek(seconds) {
    if (!this.active) this.trigger(true);
    this.timeScale = 0;
    this.t = THREE.MathUtils.clamp(seconds, 0, TOTAL - 0.001);
    this._bitesDone = BITE_TIMES.filter((b) => b <= this.t).length;
    this._applyPose(performance.now() / 1000, this.t);
  }
}
