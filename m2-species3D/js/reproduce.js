import * as THREE from '../vendor/three.module.js';
import { Gear } from './gear.js';

const CLUSTER_Y = 1.95;

/**
 * 繁殖儀式（零件匯聚 → 注入能量 → 誕生新個體）的視覺元件。
 *
 * 三個階段：
 *   1. gather  —— 生物停下；四周的金屬零件從四面八方（地面左右前後、
 *                  甚至半空中）被吸過來，螺旋收攏成一團懸浮的零件球。
 *   2. channel —— 生物像法師一樣把能量注入零件球：三道光束從生物核心
 *                  匯入零件球，零件越轉越快、往中心收緊。
 *   3. birth   —— 零件往中心塌縮、爆閃，新個體在零件球中心誕生。
 *
 * 這個類別只負責「畫」與時間軸上的漸變；什麼時候切換階段、
 * 新個體要在哪裡生成，由 creature.js 的狀態機決定。
 * 刻意不使用地面法陣、圓環、光環或衝擊環等環狀元素。
 */
export class ReproduceRig {
  constructor(scene, glowTexture) {
    this.glowTexture = glowTexture ?? null;
    this.root = new THREE.Group();
    scene.add(this.root);

    this.active = false;
    this.phase = 'none';
    this.center = new THREE.Vector3();
    // 零件球中心的基準高度（R 重置進化時可依生物体型調整）
    this.clusterY = CLUSTER_Y;
    this.phaseT = 0;
    this.flashK = 0;

    // ── 零件球核心：發光小球 + 大光暈 ───────────────────────────────
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0xd8ffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.core = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 14), this.coreMat);
    this.core.visible = false;
    this.core.renderOrder = 7;
    this.root.add(this.core);

    this.coreHaloMat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0x9ff6ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.coreHalo = new THREE.Sprite(this.coreHaloMat);
    this.coreHalo.visible = false;
    this.coreHalo.renderOrder = 8;
    this.root.add(this.coreHalo);

    // ── 被吸來的金屬零件（齒輪、六角螺母、金屬板、螺栓） ─────────────
    this.parts = [];
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x9aa5ad,
      metalness: 0.9,
      roughness: 0.28,
      emissive: 0x0b2a2e,
      emissiveIntensity: 0.55,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xb08a52,
      metalness: 0.88,
      roughness: 0.3,
      emissive: 0x2a1604,
      emissiveIntensity: 0.6,
    });
    const rustMat = new THREE.MeshStandardMaterial({
      color: 0x7d5a3c,
      metalness: 0.6,
      roughness: 0.55,
      emissive: 0x1a0d04,
      emissiveIntensity: 0.45,
    });
    const nutGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.075, 6);
    const plateGeo = new THREE.BoxGeometry(0.30, 0.055, 0.21);
    const boltGeo = new THREE.CylinderGeometry(0.038, 0.038, 0.32, 6);

    const partDefs = [
      { kind: 'gear', radius: 0.31, teeth: 9, spin: 2.4, color: 0x8b98a1, emissive: 0x06282b },
      { kind: 'nut', mat: steelMat },
      { kind: 'bolt', mat: brassMat },
      { kind: 'plate', mat: rustMat },
      { kind: 'gear', radius: 0.24, teeth: 7, spin: -3.4, color: 0xa4adb1, emissive: 0x06282b },
      { kind: 'nut', mat: brassMat },
      { kind: 'bolt', mat: steelMat },
      { kind: 'plate', mat: steelMat },
      { kind: 'gear', radius: 0.20, teeth: 6, spin: 4.2, color: 0xb08a52, emissive: 0x2a1604 },
      { kind: 'nut', mat: steelMat },
      { kind: 'bolt', mat: steelMat },
      { kind: 'plate', mat: brassMat },
      { kind: 'gear', radius: 0.17, teeth: 6, spin: -4.8, color: 0x98a2aa, emissive: 0x06282b },
      { kind: 'nut', mat: rustMat },
      { kind: 'bolt', mat: brassMat },
      { kind: 'plate', mat: rustMat },
      { kind: 'nut', mat: steelMat },
      { kind: 'bolt', mat: steelMat },
    ];

    for (let i = 0; i < partDefs.length; i++) {
      const d = partDefs[i];
      let mesh;
      let gear = null;
      if (d.kind === 'gear') {
        gear = new Gear({
          radius: d.radius,
          teeth: d.teeth,
          thickness: 0.065,
          color: d.color,
          spin: d.spin,
          emissive: d.emissive,
        });
        mesh = gear.mesh;
      } else if (d.kind === 'nut') {
        mesh = new THREE.Mesh(nutGeo, d.mat);
      } else if (d.kind === 'plate') {
        mesh = new THREE.Mesh(plateGeo, d.mat);
      } else {
        mesh = new THREE.Mesh(boltGeo, d.mat);
      }
      mesh.visible = false;
      this.root.add(mesh);

      // 黃金角把零件平均散在 360° 方位；半徑與高度再用偽隨機拉開，
      // 讓零件真的從左右前後、地面到半空四面八方匯聚過來。
      const golden = i * 2.399963;
      const r1 = Math.sin(i * 12.9898 + 4.1) * 0.5 + 0.5;
      const r2 = Math.sin(i * 78.233 + 1.7) * 0.5 + 0.5;
      const r3 = Math.sin(i * 39.425 + 9.3) * 0.5 + 0.5;
      this.parts.push({
        mesh,
        gear,
        kind: d.kind,
        // 起點：四面八方、不同高度與距離
        startAngle: golden,
        startR: 3.9 + r1 * 3.4,
        startY: 0.22 + r2 * r2 * 4.8,
        swirl: (i % 2 === 0 ? 1 : -1) * (1.2 + r1 * 2.1),
        delay: r3 * 0.3,
        arc: 0.2 + r2 * 0.5,
        // 聚攏後在零件球裡的位置
        orbitAngle: golden,
        orbitR: 0.42 + r2 * 0.5,
        orbitY: -0.48 + r1 * 0.96,
        orbitDir: i % 2 === 0 ? 1 : -1,
        orbitSpeed: 0.8 + r2 * 1.2,
        wobble: 0.6 + r1 * 1.6,
        wobblePhase: i * 1.7,
        tumble: [0.4 + r2 * 1.2, 0.5 + r1 * 1.4, 0.3 + r3],
        collapseFrom: new THREE.Vector3(),
        baseRot: new THREE.Euler(r1 * 2, r2 * 2, r3 * 3),
      });
    }

    // ── 能量光束：三條從生物核心匯入零件球的光柱 ───────────────────
    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    this.beams = [];
    const beamDefs = [
      { color: 0x8ff8ff, radius: 0.045, opacity: 0.85 },
      { color: 0xffc46b, radius: 0.032, opacity: 0.75 },
      { color: 0xeaffff, radius: 0.022, opacity: 0.9 },
    ];
    for (const d of beamDefs) {
      const mat = new THREE.MeshBasicMaterial({
        color: d.color,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(beamGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 6;
      this.root.add(mesh);
      this.beams.push({ mesh, mat, radius: d.radius, baseOpacity: d.opacity });
    }

    // ── 沿光束流動的能量光點 ─────────────────────────────────────────
    this.motes = [];
    const moteColors = [0x9df8ff, 0xffd08a, 0xeaffff];
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: moteColors[i % moteColors.length],
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 8;
      this.root.add(sprite);
      const h1 = Math.sin(i * 91.7 + 1.3) * 0.5 + 0.5;
      const h2 = Math.sin(i * 47.3 + 5.1) * 0.5 + 0.5;
      const h3 = Math.sin(i * 13.9 + 7.7) * 0.5 + 0.5;
      this.motes.push({
        sprite,
        mat,
        seed: i / 16,
        spin: (i % 2 === 0 ? 1 : -1) * (0.7 + (i % 5) * 0.16),
        // gather 時各自從不同方位、不同高度飄向零件球
        spread: new THREE.Vector3((h1 - 0.5) * 6.2, 0.35 + h2 * 3.0, (h3 - 0.5) * 6.2),
      });
    }

    // ── 誕生瞬間：爆閃光球、點光源 ───────────────────────────────────
    this.flashMat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0xeaffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.flash = new THREE.Sprite(this.flashMat);
    this.flash.visible = false;
    this.flash.renderOrder = 11;
    this.root.add(this.flash);

    this.light = new THREE.PointLight(0x9ff4ff, 0, 15, 2);
    this.light.visible = false;
    this.root.add(this.light);

    // 暫存向量（避免每幀 new）
    this._dir = new THREE.Vector3();
    this._mid = new THREE.Vector3();
    this._perpA = new THREE.Vector3();
    this._perpB = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._altUp = new THREE.Vector3(1, 0, 0);
    this._pos = new THREE.Vector3();
    this._to = new THREE.Vector3();
  }

  /** 開始儀式：所有零件先藏起來，等待從四面八方飛入。clusterY 可覆寫零件球基準高度。 */
  begin(center, clusterY = CLUSTER_Y) {
    this.center.copy(center);
    this.clusterY = clusterY;
    this.active = true;
    this.phase = 'gather';
    this.phaseT = 0;
    this.flashK = 0;

    for (const part of this.parts) {
      part.mesh.visible = false;
      part.mesh.scale.setScalar(1);
      part.orbitAngle = part.orbitAngle % (Math.PI * 2);
    }
    for (const beam of this.beams) beam.mesh.visible = false;
    for (const mote of this.motes) mote.sprite.visible = false;
    this.core.visible = false;
    this.coreHalo.visible = false;
    this.flash.visible = false;
    this.light.visible = false;
    this.light.intensity = 0;
  }

  /** 結束儀式：全部藏起來、關掉燈光。 */
  end() {
    this.active = false;
    this.phase = 'none';
    this.core.visible = false;
    this.coreHalo.visible = false;
    this.flash.visible = false;
    this.light.visible = false;
    this.light.intensity = 0;
    for (const part of this.parts) part.mesh.visible = false;
    for (const beam of this.beams) beam.mesh.visible = false;
    for (const mote of this.motes) mote.sprite.visible = false;
  }

  _onPhase(next) {
    if (next === 'channel') {
      // 接續 gather 結尾的角度，零件球才不會跳一下
      for (const part of this.parts) {
        part.orbitAngle = part.startAngle + part.swirl;
      }
    } else if (next === 'birth') {
      this.flashK = 0;
      for (const part of this.parts) {
        part.collapseFrom.copy(part.mesh.position);
      }
    }
    this.phase = next;
    this.phaseT = 0;
  }

  /**
   * 每幀更新。
   * @param {number} dt 幀間隔（秒）
   * @param {number} time 全域時間
   * @param {{ phase: string, p: number, from: THREE.Vector3 } | null} state
   *   phase: 'gather' | 'channel' | 'birth'；p: 該階段 0~1 進度；from: 生物核心世界座標
   */
  update(dt, time, state) {
    if (!state) {
      if (this.active) this.end();
      return;
    }
    if (!this.active) this.begin(this.center);
    const phase = state.phase;
    if (phase !== this.phase) this._onPhase(phase);
    this.phaseT += dt;

    const p = THREE.MathUtils.clamp(state.p, 0, 1);
    const center = this.center;
    const cx = center.x;
    const cz = center.z;

    // 各階段的能量與高度
    let power = 1;
    let charge = 0;
    const baseY = this.clusterY;
    let clusterY = baseY;
    let flash = 0;

    if (phase === 'gather') {
      power = THREE.MathUtils.smoothstep(p, 0.01, 0.28);
      charge = p * 0.32;
      clusterY = baseY - 0.15 + p * 0.28 + Math.sin(time * 2.2) * 0.03;
    } else if (phase === 'channel') {
      power = 1;
      charge = 0.32 + 0.68 * THREE.MathUtils.smoothstep(p, 0, 1);
      clusterY = baseY + 0.13 + p * 0.16 + Math.sin(time * 3.4) * 0.035;
    } else if (phase === 'birth') {
      this.flashK += dt / 0.9;
      const k = Math.min(1, this.flashK);
      power = 1 - THREE.MathUtils.smoothstep(k, 0, 0.72);
      charge = 1;
      clusterY = baseY + 0.28;
      flash = Math.pow(1 - k, 1.6);
    }

    // ── 零件球核心與光暈 ────────────────────────────────────────────
    const coreAlive = phase !== 'birth' || this.flashK < 0.35;
    this.core.visible = coreAlive && power > 0.02;
    this.core.position.set(cx, clusterY, cz);
    const corePulse = 0.5 + 0.5 * Math.sin(time * 6.5);
    let coreScale = 0.32 + p * 0.32 + charge * 0.26 + corePulse * 0.05;
    if (phase === 'birth') coreScale = 0.9 + Math.min(1, this.flashK) * 1.3;
    this.core.scale.setScalar(Math.max(0.05, coreScale));
    this.coreMat.opacity =
      phase === 'birth' ? Math.max(0, 1 - this.flashK * 3.2) : power * (0.35 + charge * 0.55);
    this.coreMat.color.setHex(phase === 'birth' ? 0xffffff : 0xd8ffff);

    this.coreHalo.visible = this.core.visible;
    this.coreHalo.position.set(cx, clusterY, cz);
    const haloScale = 1.5 + charge * 2.9 + corePulse * 0.35 + (phase === 'birth' ? this.flashK * 5 : 0);
    this.coreHalo.scale.setScalar(haloScale);
    this.coreHaloMat.opacity =
      phase === 'birth'
        ? Math.max(0, Math.pow(1 - Math.min(1, this.flashK), 1.8))
        : power * (0.16 + charge * 0.36) * (0.85 + corePulse * 0.3);

    // ── 金屬零件：四面八方螺旋飛入 → 聚成零件球 → 往中心塌縮 ────────
    for (const part of this.parts) {
      const mesh = part.mesh;
      if (phase === 'gather') {
        const raw = (p - part.delay) / Math.max(0.3, 0.9 - part.delay * 0.6);
        const k = THREE.MathUtils.clamp(raw, 0, 1);
        if (raw <= 0) {
          mesh.visible = false;
          continue;
        }
        mesh.visible = true;
        const e = k * k * (3 - 2 * k);
        const a = part.startAngle + part.swirl * e;
        const r = THREE.MathUtils.lerp(part.startR, part.orbitR, e);
        const y =
          THREE.MathUtils.lerp(part.startY, clusterY + part.orbitY, e) +
          Math.sin(e * Math.PI) * part.arc;
        mesh.position.set(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r);
        mesh.rotation.set(
          part.baseRot.x + k * part.tumble[0] * 5 + time * 0.4,
          part.baseRot.y + k * part.tumble[1] * 5 + time * 0.3,
          part.baseRot.z + k * part.tumble[2] * 5
        );
        mesh.scale.setScalar(THREE.MathUtils.lerp(0.45, 1.08, e) * THREE.MathUtils.smoothstep(k, 0, 0.12));
        if (part.gear) part.gear.update(dt, 0.6 + e * 2.2);
      } else if (phase === 'channel') {
        mesh.visible = true;
        part.orbitAngle += dt * part.orbitDir * part.orbitSpeed * (0.9 + charge * 3.1);
        const r =
          part.orbitR * (1.14 - charge * 0.36) +
          Math.sin(time * part.wobble + part.wobblePhase) * 0.045;
        const y =
          clusterY +
          part.orbitY * (1.0 - charge * 0.2) +
          Math.sin(time * 2.3 + part.wobblePhase) * 0.06;
        mesh.position.set(cx + Math.cos(part.orbitAngle) * r, y, cz + Math.sin(part.orbitAngle) * r);
        mesh.rotation.set(
          part.baseRot.x + time * part.tumble[0] * (0.5 + charge * 1.3),
          part.baseRot.y + time * part.tumble[1] * (0.5 + charge * 1.3),
          part.baseRot.z + time * part.tumble[2] * (0.5 + charge * 1.3)
        );
        mesh.scale.setScalar(THREE.MathUtils.lerp(0.9, 1.08, charge));
        if (part.gear) part.gear.update(dt, 0.9 + charge * 4.2);
      } else if (phase === 'birth') {
        const k = Math.min(1, this.flashK);
        if (k > 0.34) {
          mesh.visible = false;
          continue;
        }
        mesh.visible = true;
        const ck = k / 0.34;
        const e = ck * ck;
        this._to.set(cx, clusterY, cz);
        mesh.position.lerpVectors(part.collapseFrom, this._to, e);
        mesh.rotation.x += dt * 9;
        mesh.rotation.y += dt * 7;
        mesh.scale.setScalar(THREE.MathUtils.lerp(1.0, 0.15, e));
        if (part.gear) part.gear.update(dt, 3.5);
      }
    }

    // ── 三道光束：從生物核心匯入零件球 ──────────────────────────────
    const from = state.from;
    let beamPower = 0;
    if (phase === 'gather') {
      beamPower = Math.max(0, (p - 0.58) / 0.42) * 0.36;
    } else if (phase === 'channel') {
      beamPower = 0.66 + 0.34 * THREE.MathUtils.smoothstep(p, 0, 0.35) + Math.sin(time * 15) * 0.05;
    } else if (phase === 'birth') {
      beamPower = Math.max(0, 0.85 * (1 - this.flashK * 5));
    }

    this._to.set(cx, clusterY, cz);
    this._dir.subVectors(this._to, from);
    const beamLen = this._dir.length();
    const beamAlive = beamPower > 0.01 && beamLen > 0.05;
    if (beamAlive) {
      this._dir.multiplyScalar(1 / beamLen);
      if (Math.abs(this._dir.y) > 0.92) this._perpA.crossVectors(this._dir, this._altUp);
      else this._perpA.crossVectors(this._dir, this._up);
      this._perpA.normalize();
      this._perpB.crossVectors(this._dir, this._perpA).normalize();

      for (let i = 0; i < this.beams.length; i++) {
        const beam = this.beams[i];
        beam.mesh.visible = true;
        const phaseA = time * (1.8 + i * 0.7) + i * 2.094;
        const wobble = Math.sin(time * 5.2 + i * 1.9) * 0.05;
        const fromOff = 0.16 + wobble;
        const toOff = 0.05;
        const sx = from.x + this._perpA.x * Math.cos(phaseA) * fromOff + this._perpB.x * Math.sin(phaseA) * fromOff;
        const sy = from.y + this._perpA.y * Math.cos(phaseA) * fromOff + this._perpB.y * Math.sin(phaseA) * fromOff;
        const sz = from.z + this._perpA.z * Math.cos(phaseA) * fromOff + this._perpB.z * Math.sin(phaseA) * fromOff;
        const ex = this._to.x + this._perpA.x * Math.cos(phaseA + 2.1) * toOff + this._perpB.x * Math.sin(phaseA + 2.1) * toOff;
        const ey = this._to.y + this._perpA.y * Math.cos(phaseA + 2.1) * toOff + this._perpB.y * Math.sin(phaseA + 2.1) * toOff;
        const ez = this._to.z + this._perpA.z * Math.cos(phaseA + 2.1) * toOff + this._perpB.z * Math.sin(phaseA + 2.1) * toOff;

        this._mid.set((sx + ex) * 0.5, (sy + ey) * 0.5, (sz + ez) * 0.5);
        const dx = ex - sx;
        const dy = ey - sy;
        const dz = ez - sz;
        const len = Math.hypot(dx, dy, dz) || 1;
        this._dir.set(dx / len, dy / len, dz / len);
        beam.mesh.position.copy(this._mid);
        beam.mesh.quaternion.setFromUnitVectors(this._up, this._dir);
        const flicker = 0.85 + Math.sin(time * 17 + i * 2.3) * 0.15;
        const r = beam.radius * (0.8 + beamPower * 0.55) * flicker;
        beam.mesh.scale.set(r, len, r);
        beam.mat.opacity = beam.baseOpacity * beamPower * flicker;
      }
    } else {
      for (const beam of this.beams) beam.mesh.visible = false;
    }

    // ── 能量光點：gather 時從各方位被吸向零件球；channel 沿光束匯入 ──
    const motesOn = beamAlive && phase !== 'birth';
    for (let i = 0; i < this.motes.length; i++) {
      const mote = this.motes[i];
      mote.sprite.visible = motesOn;
      if (!motesOn) continue;
      const speed = phase === 'channel' ? 0.42 + charge * 0.35 : 0.32;
      const t = (time * speed + mote.seed) % 1;
      let ox;
      let oy;
      let oz;
      if (phase === 'gather') {
        const stretch = 0.7 + 0.5 * Math.sin(mote.seed * 6.283);
        ox = cx + mote.spread.x * stretch;
        oy = mote.spread.y;
        oz = cz + mote.spread.z * stretch;
      } else {
        ox = from.x;
        oy = from.y;
        oz = from.z;
      }
      const ease = t * t * (3 - 2 * t);
      const bx = THREE.MathUtils.lerp(ox, this._to.x, ease);
      const by = THREE.MathUtils.lerp(oy, this._to.y, ease);
      const bz = THREE.MathUtils.lerp(oz, this._to.z, ease);
      const swirlR = Math.sin(t * Math.PI) * (phase === 'gather' ? 0.42 : 0.42);
      const sa = mote.seed * Math.PI * 2 + time * 4.2 * mote.spin;
      this._perpA.set(1, 0, 0);
      this._perpB.set(0, 0, 1);
      this._pos.set(
        bx + this._perpA.x * Math.cos(sa) * swirlR + this._perpB.x * Math.sin(sa) * swirlR,
        by + Math.sin(t * Math.PI) * 0.28,
        bz + this._perpA.z * Math.cos(sa) * swirlR + this._perpB.z * Math.sin(sa) * swirlR
      );
      mote.sprite.position.copy(this._pos);
      const fade = Math.sin(t * Math.PI);
      const sc = (0.13 + fade * 0.16) * (0.8 + charge * 0.6);
      mote.sprite.scale.setScalar(sc);
      mote.mat.opacity = fade * beamPower * (phase === 'gather' ? 0.7 : 0.95);
    }

    // ── 誕生瞬間：爆閃（不用衝擊環） ────────────────────────────────
    if (phase === 'birth') {
      const k = Math.min(1, this.flashK);
      this.flash.visible = k < 1;
      this.flash.position.set(cx, clusterY, cz);
      this.flash.scale.setScalar(1.0 + k * 11.0);
      this.flashMat.opacity = Math.pow(1 - k, 2.2);
    } else {
      this.flash.visible = false;
    }

    // ── 點光源：照亮周圍地面、黏液與零件 ─────────────────────────────
    const lightOn = power > 0.01 || flash > 0.01;
    this.light.visible = lightOn;
    if (lightOn) {
      this.light.position.set(cx, clusterY + 0.1, cz);
      const flicker = 0.85 + Math.sin(time * 17.0) * 0.15;
      this.light.intensity =
        phase === 'gather'
          ? power * 3.5 * (0.4 + p * 0.6)
          : phase === 'channel'
            ? (7 + charge * 22) * flicker
            : flash * 85;
    }
  }
}
