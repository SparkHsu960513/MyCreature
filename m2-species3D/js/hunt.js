import * as THREE from '../vendor/three.module.js';

const BOLT_SEGMENTS = 16;

/**
 * 捕獵時的三個視覺元件：
 *
 *   1. 光罩（dome）：包住獵物的半透明力場球，邊緣亮、中間透，
 *      球面有一圈一圈往上掃描的條紋。
 *   2. 牽引光束（beam）：從主生物體內的核心連到獵物的青色光柱，
 *      外層粗而柔、內層細而亮。
 *   3. 電擊（bolt）：命中瞬間的鋸齒狀閃電，只亮 0.2 秒。
 *
 * 這個類別只負責「畫」跟「淡出」，什麼時候出現、力量多強，
 * 由 creature.js 的狩獵狀態機決定。
 */
export class HuntRig {
  constructor(scene, glowTexture) {
    this.scene = scene;

    // ── 1. 光罩 ───────────────────────────────────────────────────────
    this.domeUniforms = {
      uTime: { value: 0 },
      uPower: { value: 0 },
      uColor: { value: new THREE.Color(0x9df6ff) },
    };

    const domeMaterial = new THREE.ShaderMaterial({
      uniforms: this.domeUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec3 vN;
        varying vec3 vV;
        varying vec3 vLocal;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vLocal = position;
          vN = normalize(mat3(modelMatrix) * normal);
          vV = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uPower;
        uniform vec3 uColor;
        varying vec3 vN;
        varying vec3 vV;
        varying vec3 vLocal;

        void main() {
          float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);

          // 往上掃的細條紋，像力場一層一層被推上去
          float scan = 0.5 + 0.5 * sin(vLocal.y * 30.0 - uTime * 8.0);
          float bands = smoothstep(0.65, 1.0, scan);

          // 球面緯線：讓光罩有一點機械感，不是單純的玻璃球
          float lat = smoothstep(0.90, 1.0, abs(sin(vLocal.y * 26.0)));

          float alpha = (fres * 0.85 + bands * 0.10 + lat * 0.08 + 0.035) * uPower;
          vec3 col = uColor * (0.75 + fres * 1.6 + bands * 0.25);

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), domeMaterial);
    this.dome.visible = false;
    this.dome.renderOrder = 5;
    scene.add(this.dome);

    // 光罩底部貼地的光圈
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.84, 1.0, 56),
      new THREE.MeshBasicMaterial({
        color: 0xaaf8ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.visible = false;
    this.ring.renderOrder = 4;
    scene.add(this.ring);

    // ── 2. 牽引光束（內層細亮 + 外層柔） ─────────────────────────────
    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);

    this.beamCore = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({
        color: 0xd8ffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.beamCore.visible = false;
    this.beamCore.renderOrder = 6;
    scene.add(this.beamCore);

    this.beamSoft = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({
        color: 0x5fe4ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.beamSoft.visible = false;
    this.beamSoft.renderOrder = 5;
    scene.add(this.beamSoft);

    // 光束打在獵物身上的光暈
    this.beamGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture ?? null,
        color: 0x9df6ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.beamGlow.scale.setScalar(2.6);
    this.beamGlow.visible = false;
    this.beamGlow.renderOrder = 6;
    scene.add(this.beamGlow);

    // ── 2.5 吸力錐與螺旋氣流 ───────────────────────────────────────
    // 錐口朝向獵物、尖端接在嘴巴，像真空吸塵器的吸嘴；
    // 表面有往內捲的條紋，配合螺旋粒子讓「吸」變得看得見。
    this.vortexUniforms = {
      uTime: { value: 0 },
      uPower: { value: 0 },
      uColor: { value: new THREE.Color(0x8ff7ff) },
    };
    this.vortex = new THREE.Mesh(
      new THREE.ConeGeometry(1, 1, 18, 1, true),
      new THREE.ShaderMaterial({
        uniforms: this.vortexUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vN;
          varying vec3 vV;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vN = normalize(mat3(modelMatrix) * normal);
            vV = normalize(cameraPosition - wp.xyz);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uPower;
          uniform vec3 uColor;
          varying vec2 vUv;
          varying vec3 vN;
          varying vec3 vV;
          void main() {
            // 沿錐面往嘴巴捲的斜向條紋
            float spiral = sin((vUv.x * 22.0) + vUv.y * 9.0 + uTime * 5.5);
            float streaks = smoothstep(0.55, 1.0, spiral * 0.5 + 0.5);
            // 錐口最亮、貼近嘴巴時收斂
            float mouthFade = smoothstep(0.0, 0.35, vUv.y);
            float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
            float alpha = (streaks * 0.22 + rim * 0.35 + 0.05) * uPower * mouthFade;
            vec3 col = uColor * (0.7 + streaks * 1.2 + rim * 1.4);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      })
    );
    this.vortex.visible = false;
    this.vortex.renderOrder = 5;
    scene.add(this.vortex);

    // 螺旋粒子：從獵物沿著錐面繞進嘴巴
    this.spiralStream = [];
    for (let i = 0; i < 18; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture ?? null,
        color: i % 4 === 0 ? 0xffd08a : 0xa9fbff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 7;
      scene.add(sprite);
      this.spiralStream.push(sprite);
    }

    // 吸收階段的能量顆粒沿光束逆向流回核心，避免只靠身體放大暗示吞食。
    this.absorbStream = [];
    for (let i = 0; i < 14; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture ?? null,
        color: i % 3 === 0 ? 0xffa64c : 0x8affee,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }));
      sprite.visible = false;
      sprite.renderOrder = 8;
      scene.add(sprite);
      this.absorbStream.push(sprite);
    }

    // ── 3. 電擊折線 ───────────────────────────────────────────────────
    const positions = new Float32Array(BOLT_SEGMENTS * 3);
    const boltGeometry = new THREE.BufferGeometry();
    boltGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.boltMaterial = new THREE.LineBasicMaterial({
      color: 0xeaffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.bolt = new THREE.Line(boltGeometry, this.boltMaterial);
    this.bolt.frustumCulled = false;
    this.bolt.visible = false;
    this.bolt.renderOrder = 8;
    scene.add(this.bolt);

    this.boltLife = 1;
    this.boltFrom = new THREE.Vector3();
    this.boltTo = new THREE.Vector3();

    // 命中時的點光源：讓周圍的黏液與地面真的被照亮
    this.light = new THREE.PointLight(0xbdf4ff, 0, 16, 2);
    this.light.visible = false;
    scene.add(this.light);
    this.lightPower = 0;

    // 重複使用的暫存向量，避免每幀 new
    this._up = new THREE.Vector3(0, 1, 0);
    this._dir = new THREE.Vector3();
    this._mid = new THREE.Vector3();
  }

  /** 把光罩放在某個世界座標（通常是被抓住的獵物身上） */
  placeDome(position, radius, power) {
    const visible = power > 0.01;
    this.dome.visible = visible;
    this.ring.visible = visible;
    if (!visible) return;

    this.dome.position.set(position.x, position.y + radius * 0.6, position.z);
    this.dome.scale.setScalar(radius);
    this.domeUniforms.uPower.value = power;

    const pulse = 1 + Math.sin(performance.now() * 0.007) * 0.04;
    this.ring.position.set(position.x, 0.035, position.z);
    this.ring.scale.setScalar(radius * 0.92 * pulse);
    this.ring.material.opacity = 0.5 * power;
  }

  /** 從 from 連一條光柱到 to（通常 from = 生物核心、to = 獵物） */
  aimBeam(from, to, power) {
    const visible = power > 0.01;
    this.beamCore.visible = visible;
    this.beamSoft.visible = visible;
    this.beamGlow.visible = visible;
    if (!visible) return;

    this._dir.subVectors(to, from);
    const len = this._dir.length();
    if (len < 0.001) return;
    this._dir.multiplyScalar(1 / len);

    this._mid.addVectors(from, to).multiplyScalar(0.5);

    const orient = (mesh) => {
      mesh.position.copy(this._mid);
      mesh.quaternion.setFromUnitVectors(this._up, this._dir);
      mesh.scale.set(0.085, len, 0.085);
    };
    orient(this.beamCore);
    orient(this.beamSoft);
    this.beamSoft.scale.set(0.34, len, 0.34);

    this.beamCore.material.opacity = 0.62 * power;
    this.beamSoft.material.opacity = 0.2 * power;

    this.beamGlow.position.copy(to);
    this.beamGlow.scale.setScalar(2.2 + power * 2.0);
    this.beamGlow.material.opacity = 0.5 * power;
  }

  /** 打一道閃電，並點亮周圍 */
  strike(from, to) {
    this.boltFrom.copy(from);
    this.boltTo.copy(to);
    this._jagged();
    this.bolt.visible = true;
    this.boltLife = 0;
    this.boltMaterial.opacity = 1;

    this.light.position.copy(to);
    this.light.visible = true;
    this.lightPower = 1;
    this.light.intensity = 60;
  }

  _jagged() {
    const attr = this.bolt.geometry.attributes.position;
    const d = this._dir.subVectors(this.boltTo, this.boltFrom);
    const len = d.length() || 1;
    d.multiplyScalar(1 / len);

    let ref = new THREE.Vector3(0, 1, 0);
    if (Math.abs(d.y) > 0.9) ref.set(1, 0, 0);
    const sideA = new THREE.Vector3().crossVectors(d, ref).normalize();
    const sideB = new THREE.Vector3().crossVectors(d, sideA).normalize();

    for (let i = 0; i < BOLT_SEGMENTS; i++) {
      const t = i / (BOLT_SEGMENTS - 1);
      const spread = Math.sin(t * Math.PI) * 0.55 + 0.03;
      const a = (Math.random() - 0.5) * spread;
      const b = (Math.random() - 0.5) * spread;
      attr.setXYZ(
        i,
        this.boltFrom.x + (this.boltTo.x - this.boltFrom.x) * t + sideA.x * a + sideB.x * b,
        this.boltFrom.y + (this.boltTo.y - this.boltFrom.y) * t + sideA.y * a + sideB.y * b,
        this.boltFrom.z + (this.boltTo.z - this.boltFrom.z) * t + sideA.z * a + sideB.z * b
      );
    }
    attr.needsUpdate = true;
  }

  hideAll() {
    this.dome.visible = false;
    this.ring.visible = false;
    this.beamCore.visible = false;
    this.beamSoft.visible = false;
    this.beamGlow.visible = false;
    this.domeUniforms.uPower.value = 0;
    this.vortex.visible = false;
    this.vortexUniforms.uPower.value = 0;
    for (const sprite of this.absorbStream) sprite.visible = false;
    for (const sprite of this.spiralStream) sprite.visible = false;
  }

  /** 吸力錐：從嘴巴（from）張開到獵物（to），power 0~1。 */
  aimVortex(from, to, power, time) {
    const visible = power > 0.02;
    this.vortex.visible = visible;
    if (!visible) {
      this.vortexUniforms.uPower.value = 0;
      return;
    }
    this._dir.subVectors(to, from);
    const len = this._dir.length();
    if (len < 0.05) return;
    this._dir.multiplyScalar(1 / len);
    this._mid.addVectors(from, to).multiplyScalar(0.5);
    this.vortex.position.copy(this._mid);
    // 錐尖對準嘴巴：+Y（錐尖）要指向 from 的方向
    this.vortex.quaternion.setFromUnitVectors(this._up, this._dir.clone().negate());
    const width = 0.45 + power * 1.05;
    this.vortex.scale.set(width, len, width);
    this.vortexUniforms.uPower.value = power;
    this.vortexUniforms.uTime.value = time;
  }

  /** 螺旋吸力粒子：沿錐面從獵物捲回嘴巴。 */
  suction(from, to, power, time) {
    const visible = power > 0.02;
    const n = this.spiralStream.length;
    for (let i = 0; i < n; i++) {
      const sprite = this.spiralStream[i];
      sprite.visible = visible;
      if (!visible) continue;
      const phase = (time * 1.05 + i / n) % 1;
      const eased = phase * phase;
      const t = 1 - eased;
      const ang = (i / n) * Math.PI * 2 + time * 4.5;
      const radius = (0.25 + (1 - t) * 1.15) * power;
      sprite.position.set(
        THREE.MathUtils.lerp(from.x, to.x, t) + Math.cos(ang) * radius,
        THREE.MathUtils.lerp(from.y, to.y, t) + Math.sin(ang) * radius * 0.7,
        THREE.MathUtils.lerp(from.z, to.z, t) + Math.sin(ang) * radius
      );
      const pulse = 0.6 + 0.4 * Math.sin(phase * Math.PI);
      sprite.scale.setScalar((0.16 + pulse * 0.15) * power);
      sprite.material.opacity = (0.2 + pulse * 0.55) * power;
    }
  }

  absorb(from, to, power, time) {
    for (let i = 0; i < this.absorbStream.length; i++) {
      const sprite = this.absorbStream[i];
      sprite.visible = power > 0.015;
      if (!sprite.visible) continue;
      const phase = (time * 0.78 + i / this.absorbStream.length) % 1;
      const eased = phase * phase * (3 - 2 * phase);
      const pulse = 0.75 + 0.25 * Math.sin(phase * Math.PI);
      sprite.position.set(
        THREE.MathUtils.lerp(from.x, to.x, eased),
        THREE.MathUtils.lerp(from.y, to.y, eased) + Math.sin(phase * Math.PI * 2 + i) * 0.10,
        THREE.MathUtils.lerp(from.z, to.z, eased)
      );
      sprite.scale.setScalar((0.28 + 0.18 * pulse) * power);
      sprite.material.opacity = (0.42 + pulse * 0.42) * power;
    }
  }

  update(dt, time) {
    this.domeUniforms.uTime.value = time;

    if (this.bolt.visible) {
      this.boltLife += dt / 0.24;
      if (this.boltLife >= 1) {
        this.bolt.visible = false;
        this.boltMaterial.opacity = 0;
      } else {
        // 每 0.04 秒重新折一次，電弧才會「跳」
        if (Math.random() < 0.5) this._jagged();
        const blink = 0.5 + 0.5 * Math.sin(this.boltLife * 60);
        this.boltMaterial.opacity = (1 - this.boltLife) * (0.45 + blink * 0.55);
      }
    }

    if (this.lightPower > 0) {
      this.lightPower = Math.max(0, this.lightPower - dt * 4.5);
      this.light.intensity = this.lightPower * 70;
      if (this.lightPower <= 0) {
        this.light.visible = false;
        this.light.intensity = 0;
      }
    }
  }
}
