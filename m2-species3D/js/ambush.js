import * as THREE from '../vendor/three.module.js';

/**
 * 第四面牆互動：主生物突然像蜘蛛一樣撲到鏡頭臉上，
 * 整隻貼在鏡頭前、身上的齒輪與電路零件直接「督」在我們臉上，
 * 並發出像覓食／誘捕時那樣一圈圈擴散的青橘色波動光，咀嚼幾下後再跳回原本位置。
 *
 * 流程（總長 4.4 秒）：
 *   0.00–0.50  察覺：停下、壓低、八隻蜘蛛長腳撐開，面向鏡頭
 *   0.50–1.00  撲躍：從地面沿拋物線撲向鏡頭，身體逐漸放大
 *   1.00–3.35  包覆：整隻貼在鏡頭前、零件佔滿畫面、黏液暗角罩住四周，
 *              每咬一次就往前壓近並甩出一組三圈波動光（每次有咬合聲與鏡頭震動）
 *   3.35–3.90  撤退：沿拋物線跳回原本位置
 *   3.90–4.40  落地：收腳、餘震消退，解除鎖定
 *
 * 只在主生物閒置／漫遊（沒有狩獵、繁殖、待機特殊動作）時才會自動觸發，
 * 也可以按「4」或點底部「撲鏡頭」按鈕主動呼叫。
 */

const NOTICE_END = 0.5;
const LEAP_END = 1.0;
const COVER_END = 3.35;
const RETREAT_END = 3.9;
const TOTAL = 4.4;

// 包覆階段的咬合時間（絕對秒數）
const BITE_TIMES = [1.22, 1.86, 2.46, 3.0];
// 波動光：撲到臉上與每次咬合時各甩出一組三圈（與誘捕共振波同款青／橘配色）
const WAVE_BURSTS = [1.0, ...BITE_TIMES];
const WAVE_DELAYS = [0, 0.16, 0.34];
const WAVE_SCALES = [1.0, 0.86, 0.72];
const WAVE_LIVES = [1.15, 0.94, 0.76];

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInQuad(t) {
  return t * t;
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

    // ── 蜘蛛長腳：掛在生物 group 底下，跟身體一起飛 ─────────────────
    this._buildSpiderLegs();

    // ── 波動光：貼在生物身體前方的青橘色擴散光環（不是口器） ────────
    this._buildWaveRings();
  }

  // ── 建構：蜘蛛腳 ─────────────────────────────────────────────────
  _buildSpiderLegs() {
    const legMat = new THREE.MeshStandardMaterial({
      color: 0x060b0c,
      emissive: 0x0a4a44,
      emissiveIntensity: 0.55,
      roughness: 0.26,
      metalness: 0.5,
      transparent: true,
      opacity: 0.97,
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0x0b1414,
      emissive: 0x19b8a4,
      emissiveIntensity: 0.85,
      roughness: 0.22,
      metalness: 0.55,
      transparent: true,
      opacity: 0.96,
    });

    // 每節都是「起點粗、終點細」的圓錐，原點在起點、往 +Y 長 1 單位
    const segGeo = new THREE.CylinderGeometry(0.34, 1.0, 1, 5, 1, false);
    segGeo.translate(0, 0.5, 0);
    const tipGeo = new THREE.ConeGeometry(1, 1, 5, 1);
    tipGeo.translate(0, 0.5, 0);

    this.spiderLegs = [];
    const count = 8;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + Math.PI / 8;
      const upper = new THREE.Mesh(segGeo, legMat);
      const lower = new THREE.Mesh(segGeo, legMat);
      const tip = new THREE.Mesh(tipGeo, tipMat);
      for (const m of [upper, lower, tip]) {
        m.visible = false;
        m.frustumCulled = false;
        m.castShadow = false;
        m.receiveShadow = false;
        this.creature.group.add(m);
      }
      this.spiderLegs.push({
        angle: a,
        upper,
        lower,
        tip,
        phase: Math.random() * TAU,
      });
    }
  }

  // ── 建構：波動光環 ────────────────────────────────────────────────
  _buildWaveRings() {
    this.waveRings = [];
    const geo = new THREE.RingGeometry(0.86, 1.0, 72);
    const total = WAVE_BURSTS.length * WAVE_DELAYS.length;
    for (let i = 0; i < total; i++) {
      const burst = Math.floor(i / WAVE_DELAYS.length);
      const k = i % WAVE_DELAYS.length;
      const mat = new THREE.MeshBasicMaterial({
        color: (burst + k) % 2 === 0 ? 0x35ffe0 : 0xffb35c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      // 生物本地 +Z 面向鏡頭；放在身體前方、鏡頭之前，光環才不會被身體擋住
      mesh.position.set(0, 0.68, 1.28);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 11;
      this.creature.group.add(mesh);
      this.waveRings.push({
        mesh,
        spawnT: WAVE_BURSTS[burst] + WAVE_DELAYS[k],
        life: WAVE_LIVES[k],
        maxScale: 1.02 * WAVE_SCALES[k],
      });
    }
  }

  /** 依目前事件時間更新波動光：由中心向外擴散、變淡（除錯 seek 也能正確顯示） */
  _updateWaveRings(t) {
    for (const item of this.waveRings) {
      const u = (t - item.spawnT) / item.life;
      if (u < 0 || u >= 1) {
        item.mesh.visible = false;
        continue;
      }
      item.mesh.visible = true;
      item.mesh.scale.setScalar(0.16 + u * item.maxScale);
      item.mesh.material.opacity = Math.pow(1 - u, 1.35) * 0.72;
    }
  }

  /** 現在是否可以觸發（生物忙於狩獵／繁殖／解體／冬眠／誘捕／其他事件時不觸發） */
  canTrigger(blocked = false) {
    if (blocked || this.active || this.cooldown > 0) return false;
    const c = this.creature;
    if (!c || c.ambushLock) return false;
    if (c.hunt.phase !== 'idle') return false;
    if (c.split.active) return false;
    if (c.idleAction.type !== 'none') return false;
    return true;
  }

  /** 主動觸發（按鈕／按鍵 4／隨機計時共用）；成功回傳 true */
  trigger(force = false) {
    if (!force && !this.canTrigger(false)) return false;
    if (this.active) return false;
    const c = this.creature;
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

    // 咬合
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

  _finish() {
    const c = this.creature;
    this.active = false;
    this.phase = 'idle';
    c.ambushLock = false;
    this.cooldown = 1.5;
    this.autoTimer = 26 + Math.random() * 20;
    this.shakeX = 0;
    this.shakeY = 0;
    this.roll = 0;
    if (this.overlay) this.overlay.style.opacity = '0';
    for (const item of this.waveRings) item.mesh.visible = false;
    for (const leg of this.spiderLegs) {
      leg.upper.visible = false;
      leg.lower.visible = false;
      leg.tip.visible = false;
    }
    // 立刻把群組還原到地面原位（下一幀 creature.update 也會再設一次）
    c.group.position.set(c.pos.x, 0, c.pos.z);
    c.group.quaternion.identity();
    c.group.scale.setScalar(1);
    c.state = 'walk';
    c.idleTimer = 0.6;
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

  /** 包覆階段貼在鏡頭前的目標位置（回傳 group 原點） */
  _coverPose(localTime, outPos, outQuat) {
    // localTime: 0 = 剛撲到鏡頭前，COVER_END-NOTICE_END? 以秒計
    const D = 2.04;
    const S = 1.1;
    // 咬合脈衝：每咬一次身體往鏡頭再壓近一點並鼓脹，讓零件更貼上臉
    let lunge = 0;
    let biteFlash = 0;
    for (const b of BITE_TIMES) {
      const dtb = localTime - (b - LEAP_END);
      if (dtb >= 0) {
        const close = Math.exp(-dtb * 4.2);
        lunge += close * 0.2;
        biteFlash += close * 0.5;
      } else {
        // 咬下去之前的 0.2 秒慢慢後縮蓄力
        const pre = THREE.MathUtils.clamp(1 + dtb / 0.2, 0, 1);
        lunge -= pre * 0.09;
      }
    }
    const swayX = Math.sin(localTime * 1.8) * 0.075 + Math.sin(localTime * 4.3) * 0.018;
    const swayY = Math.cos(localTime * 2.2) * 0.06;
    const scale = S * (1 + biteFlash * 0.05 + Math.sin(localTime * 3.1) * 0.012);
    const dist = D - lunge;

    // 鏡頭正前方中心點偏一點
    outPos
      .copy(this._camPos)
      .addScaledVector(this._fwd, dist)
      .addScaledVector(this._right, swayX)
      .addScaledVector(this._up, swayY);

    // 先算面向鏡頭的旋轉（+Z 指向相機）
    this._faceQuatFrom(outPos, this._camPos);
    outQuat.copy(this._faceQuatFrom(outPos, this._camPos));

    // 身體中心在 group 本地 y≈0.68，往本地 y 反向修正讓肚子對準螢幕中心
    outPos.addScaledVector(this._basisY, -0.68 * scale);

    // 加一點扭動
    this._tmpQuat.copy(outQuat);
    const rollQ = new THREE.Quaternion().setFromAxisAngle(this._basisZ, Math.sin(localTime * 1.3) * 0.09);
    outQuat.copy(rollQ).multiply(this._tmpQuat);

    return { scale, biteFlash, lunge };
  }

  _applyPose(time, t) {
    const cam = this.camera;
    const c = this.creature;
    this._readCamera();

    // 相機震動與側傾（給下一幀 main.js 的 camera 用）
    let shake = 0.02;
    let rollT = 0;
    let overlayOpacity = 0;

    // 目前階段的參數
    let legOpen = 0;

    // 地面初始位置（生物 group 原點）
    const ground = this._tmpPos2.set(this._startPos.x, 0, this._startPos.z);

    // 準備包覆姿態（不管哪個階段都要有當下參考）
    const coverLocal = Math.max(0, Math.min(COVER_END - LEAP_END, t - LEAP_END));
    const coverPos = new THREE.Vector3();
    const coverQuat = new THREE.Quaternion();
    const coverInfo = this._coverPose(coverLocal, coverPos, coverQuat);
    const S_COVER = coverInfo.scale;

    if (t < NOTICE_END) {
      // ── 察覺：原地壓低、面向鏡頭、長腳張開 ──
      this.phase = 'notice';
      const p = smoothstep(0, 1, t / NOTICE_END);
      legOpen = 0.25 + p * 0.55;
      const crouch = 1 - p * 0.14;
      c.group.position.copy(ground);
      this._faceQuatFrom(ground, this._camPos);
      c.group.quaternion.slerpQuaternions(this._identityQuat, this._tmpQuat, p * 0.85);
      c.group.scale.set(1 + p * 0.05, crouch, 1 + p * 0.05);
      shake = 0.015 + p * 0.035;
      overlayOpacity = 0;
    } else if (t < LEAP_END) {
      // ── 撲躍：拋物線衝向鏡頭，越近越大 ──
      this.phase = 'leap';
      const raw = (t - NOTICE_END) / (LEAP_END - NOTICE_END);
      const p = easeInQuad(raw);
      legOpen = 0.8 + raw * 0.2;
      const pos = new THREE.Vector3().lerpVectors(ground, coverPos, p);
      pos.addScaledVector(UP, Math.sin(Math.PI * raw) * 3.4);
      c.group.position.copy(pos);
      this._faceQuatFrom(pos, this._camPos);
      c.group.quaternion.copy(this._tmpQuat);
      const s = THREE.MathUtils.lerp(1, S_COVER, p);
      // 空中拉長、擠壓一點
      const stretch = 1 + Math.sin(Math.PI * raw) * 0.16;
      c.group.scale.set(s / Math.sqrt(stretch), s * stretch, s / Math.sqrt(stretch));
      shake = 0.05 + raw * raw * 0.34;
      overlayOpacity = smoothstep(0.55, 1.0, raw) * 0.42;
    } else if (t < COVER_END) {
      // ── 包覆：貼在鏡頭前咀嚼 ──
      this.phase = 'cover';
      legOpen = 1.02 + Math.sin(time * 3.4) * 0.03;
      c.group.position.copy(coverPos);
      c.group.quaternion.copy(coverQuat);
      c.group.scale.setScalar(S_COVER);

      // 咬合脈衝（不做口器，只讓身體往前壓近、波動光與鏡頭震動一起爆開）
      let bitePulse = 0;
      for (const b of BITE_TIMES) {
        const rel = t - b;
        if (rel >= 0) bitePulse += Math.exp(-rel * 6.5);
      }
      shake = 0.085 + bitePulse * 0.3;
      rollT = Math.sin(time * 1.4) * 0.035 + bitePulse * Math.sin(time * 37) * 0.03;
      overlayOpacity = THREE.MathUtils.clamp(0.44 + bitePulse * 0.2 + Math.sin(time * 2.1) * 0.04, 0, 0.82);
    } else if (t < RETREAT_END) {
      // ── 撤退：往後彈回地面 ──
      this.phase = 'retreat';
      const raw = (t - COVER_END) / (RETREAT_END - COVER_END);
      const p = smoothstep(0, 1, raw);
      legOpen = 1.0 - raw * 0.45;
      const pos = new THREE.Vector3().lerpVectors(coverPos, ground, p);
      pos.addScaledVector(UP, Math.sin(Math.PI * raw) * 3.2);
      c.group.position.copy(pos);
      this._faceQuatFrom(pos, this._camPos);
      c.group.quaternion.copy(this._tmpQuat);
      const s = THREE.MathUtils.lerp(S_COVER, 1, smoothstep(0, 0.85, raw));
      const stretch = 1 + Math.sin(Math.PI * raw) * 0.14;
      c.group.scale.set(s / Math.sqrt(stretch), s * stretch, s / Math.sqrt(stretch));
      shake = 0.2 * (1 - raw) + 0.02;
      overlayOpacity = (1 - smoothstep(0, 0.7, raw)) * 0.5;
    } else {
      // ── 落地收尾 ──
      this.phase = 'recover';
      const p = THREE.MathUtils.clamp((t - RETREAT_END) / (TOTAL - RETREAT_END), 0, 1);
      legOpen = 0.55 * (1 - p);
      c.group.position.copy(ground);
      this._faceQuatFrom(ground, this._camPos);
      c.group.quaternion.copy(this._identityQuat).slerp(this._tmpQuat, 1 - p);
      c.group.scale.setScalar(1);
      shake = 0.045 * (1 - p);
      overlayOpacity = 0;
    }

    this.shakeX = (Math.random() - 0.5) * 2 * shake;
    this.shakeY = (Math.random() - 0.5) * 2 * shake * 0.8;
    this.roll = rollT + (Math.random() - 0.5) * shake * 0.12;

    this._updateSpiderLegs(legOpen, time, t);
    this._updateWaveRings(t);

    if (this.overlay) {
      this.overlay.style.opacity = overlayOpacity.toFixed(3);
    }
  }

  _updateSpiderLegs(open, time, t) {
    const visible = open > 0.02;
    for (let i = 0; i < this.spiderLegs.length; i++) {
      const leg = this.spiderLegs[i];
      leg.upper.visible = visible;
      leg.lower.visible = visible;
      leg.tip.visible = visible && open > 0.3;
      if (!visible) continue;

      const a = leg.angle;
      const cx = Math.cos(a);
      const sy = Math.sin(a);
      // 根部在傘帽周圍
      const rootX = cx * 0.98;
      const rootY = 0.68 + sy * 0.82;
      const root = this._tmpPos.set(rootX, rootY, -0.02);

      // 上半節：往外、稍微往前
      const quiver = Math.sin(time * 5.2 + leg.phase) * 0.05 * open;
      const upperDir = this._tmpPos2
        .set(cx + quiver * sy, sy * 0.9 - quiver * cx, 0.34)
        .normalize();
      const upperLen = (1.15 + (i % 2) * 0.22) * open;
      const knee = new THREE.Vector3().copy(root).addScaledVector(upperDir, upperLen);

      // 下半節：朝鏡頭方向（本地 +Z）彎過來，尖端往內扣住鏡頭邊緣
      const bend = Math.sin(time * 4.1 + leg.phase) * 0.08 * open;
      const lowerDir = new THREE.Vector3(
        -cx * 0.26 + bend * -sy,
        -sy * 0.26 + bend * cx,
        1.0
      ).normalize();
      const lowerLen = (2.0 + (i % 3) * 0.18) * open;
      const foot = new THREE.Vector3().copy(knee).addScaledVector(lowerDir, lowerLen);

      this._placeLegSeg(leg.upper, root, knee, 0.085 * (0.7 + open * 0.3));
      this._placeLegSeg(leg.lower, knee, foot, 0.06 * (0.7 + open * 0.3));
      // 尖爪
      const tipDir = lowerDir;
      leg.tip.position.copy(foot);
      leg.tip.quaternion.setFromUnitVectors(UP, tipDir);
      leg.tip.scale.set(0.035, 0.3 * open, 0.035);
    }
  }

  _placeLegSeg(mesh, a, b, radius) {
    const dir = this._tmpV ?? (this._tmpV = new THREE.Vector3());
    dir.subVectors(b, a);
    const len = dir.length();
    if (len < 1e-4) {
      mesh.visible = false;
      return;
    }
    dir.multiplyScalar(1 / len);
    mesh.position.copy(a);
    mesh.quaternion.setFromUnitVectors(UP, dir);
    mesh.scale.set(radius, len, radius);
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
