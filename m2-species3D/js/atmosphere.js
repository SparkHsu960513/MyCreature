import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';

/**
 * 從左上方斜射進來的晨光光束（天使光）。
 *
 * 做法：把幾個「上窄下寬」的圓錐沿著光的方向擺好，材質是加色的半透明著色器。
 * 所有光束都從畫面左上角那顆太陽出發，往場景裡不同的方向射，
 * 所以會自然形成一個放射狀的光扇；著色器讓光束中段比邊緣亮、頭尾淡出，
 * 再加一點緩慢飄動的雜訊，看起來就像光穿過厚厚灰塵時被散射開來。
 *
 * 這些光束只是視覺效果，不參與照明；真正的陽光在 main.js 的 keyLight。
 */
export class SunShafts {
  constructor({ count = 9, color = 0xffe0b0, sunPosition, targets = null } = {}) {
    this.group = new THREE.Group();
    this.sunPosition = (sunPosition ?? new THREE.Vector3(-48, 42, -52)).clone();

    const rand = makeRandom(76231);
    const up = new THREE.Vector3(0, 1, 0);

    this.beams = [];
    const beamCount = targets ? targets.length : count;
    for (let i = 0; i < beamCount; i++) {
      const uniforms = {
        uTime: { value: 0 },
        uSeed: { value: rand() * 20 },
        uOpacity: { value: targets ? (targets[i].opacity ?? 0.24) : range(rand, 0.10, 0.21) },
        uColor: { value: new THREE.Color(color) },
      };

      const material = new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        fog: false,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vN;
          varying vec3 vW;
          void main() {
            vUv = uv;
            vN = normalize(mat3(modelMatrix) * normal);
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vW = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uSeed;
          uniform float uOpacity;
          uniform vec3 uColor;

          varying vec2 vUv;
          varying vec3 vN;
          varying vec3 vW;

          float hash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }

          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
              mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }

          void main() {
            vec3 N = normalize(vN);
            vec3 V = normalize(cameraPosition - vW);

            // 面向鏡頭的部分最亮，邊緣柔和地消失
            float facing = pow(abs(dot(N, V)), 1.15);

            // 頭尾淡出（vUv.y：0 = 光束底端、1 = 頂端）
            float ends = smoothstep(0.0, 0.16, vUv.y) * smoothstep(1.0, 0.55, vUv.y);

            // 順著光束方向的絲狀雜訊，慢慢飄
            float streak = noise(vec2(vUv.x * 7.0 + uSeed * 13.0, vUv.y * 2.6 - uTime * 0.045));
            streak = 0.42 + streak * 0.85;

            // 用輕量三角波補細微光絲感，省去第二層 2D noise
            float grit = 0.5 + 0.5 * sin(vUv.x * 42.0 - uTime * 0.08 + vUv.y * 12.0 + uSeed);

            float alpha = uOpacity * facing * ends * streak * (0.72 + grit * 0.45);
            // 光束中心再補一條比較亮的核心，讓光有「穿透」的感覺
            alpha += uOpacity * pow(facing, 5.0) * ends * 0.42;
            gl_FragColor = vec4(uColor, alpha);
          }
        `,
      });

      // 以太陽為起點，射向場景裡某個目標點：自然形成扇形。
      // 有給 targets 時用指定的落點（確保光束落在鏡頭看得到的場地），否則隨機。
      const t = targets?.[i];
      const target = t
        ? new THREE.Vector3(t.x ?? t[0], t.y ?? t[1], t.z ?? t[2])
        : new THREE.Vector3(range(rand, -26, 28), range(rand, -1, 3), range(rand, -44, 6));
      const dir = target.sub(this.sunPosition).normalize();

      const length = range(rand, 88, 134);
      const radius = t?.radius ?? range(rand, 2.2, 5.2);
      const mesh = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 12, 1, true), material);
      mesh.scale.set(radius, length, radius);
      mesh.position.y = -length / 2;
      mesh.renderOrder = 1;

      const holder = new THREE.Group();
      holder.position.copy(this.sunPosition).addScaledVector(dir, range(rand, 4, 10));
      holder.quaternion.setFromUnitVectors(up, dir.clone().negate());
      holder.add(mesh);
      this.group.add(holder);

      this.beams.push({
        mesh,
        uniforms,
        baseOpacity: uniforms.uOpacity.value,
        phase: rand() * 8,
      });
    }

    // 太陽本體：一顆很小但很亮的核心
    this.sunCore = new THREE.Sprite(
      new THREE.SpriteMaterial({
        color: 0xfff8e6,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        fog: false,
      })
    );
    this.sunCore.position.copy(this.sunPosition);
    this.sunCore.scale.setScalar(13);
    this.sunCore.renderOrder = 1;
    this.group.add(this.sunCore);

    // 外圈：把太陽糊開一大片暖霧
    this.sunGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        color: 0xffe2a6,
        transparent: true,
        opacity: 0.56,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        fog: false,
      })
    );
    this.sunGlow.position.copy(this.sunPosition);
    this.sunGlow.scale.setScalar(82);
    this.sunGlow.renderOrder = 1;
    this.group.add(this.sunGlow);

    this._sunGlowBase = 0.56;
    this.opacityScale = 1;
    this.sunVis = 1;
  }

  setTexture(texture) {
    this.sunCore.material.map = texture;
    this.sunCore.material.needsUpdate = true;
    this.sunGlow.material.map = texture;
    this.sunGlow.material.needsUpdate = true;
  }

  update(time) {
    for (const beam of this.beams) {
      beam.uniforms.uTime.value = time;
      // 非常緩慢的明暗呼吸，像灰塵濃度在變
      const breathe = 0.86 + 0.14 * Math.sin(time * 0.23 + beam.phase);
      beam.uniforms.uOpacity.value = beam.baseOpacity * breathe * this.opacityScale;
    }
    const sunPulse = 0.92 + 0.08 * Math.sin(time * 0.31);
    this.sunCore.material.opacity = this.sunVis;
    this.sunGlow.material.opacity = this._sunGlowBase * this.sunVis * sunPulse;
  }
}

/**
 * 空氣中的灰塵。
 *
 * 用 Points 畫幾百顆發亮的小點，讓它們極慢地往右上方飄、飄出範圍就繞回來。
 * 有這些點，光束和閃電才不會像貼在背景上的貼紙，而是「有空氣」。
 */
export class Dust {
  constructor({ count = 900, texture } = {}) {
    const rand = makeRandom(51423);
    const positions = new Float32Array(count * 3);
    this.speeds = new Float32Array(count);
    this.phases = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // 三分之一集中在左上方的光束裡，讓光「照出」空氣中的塵埃
      if (rand() < 0.34) {
        positions[i * 3 + 0] = range(rand, -28, -1);
        positions[i * 3 + 1] = range(rand, 2.0, 14);
        positions[i * 3 + 2] = range(rand, -36, -11);
      } else {
        positions[i * 3 + 0] = range(rand, -42, 38);
        positions[i * 3 + 1] = range(rand, 0.2, 15);
        positions[i * 3 + 2] = range(rand, -52, 7);
      }
      this.speeds[i] = range(rand, 0.05, 0.30);
      this.phases[i] = rand() * Math.PI * 2;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.PointsMaterial({
      map: texture ?? null,
      color: 0xffe6b2,
      size: 0.19,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.count = count;
    this.positions = positions;
    this.driftMul = 1;
    this.driftY = 0;
  }

  update(dt, time) {
    const p = this.positions;
    const posAttr = this.points.geometry.attributes.position;
    const mul = this.driftMul;
    const rise = this.driftY;

    for (let i = 0; i < this.count; i++) {
      const i3 = i * 3;
      p[i3 + 0] += this.speeds[i] * dt * mul;
      p[i3 + 1] += (Math.sin(time * 0.5 + this.phases[i]) * 0.03 + this.speeds[i] * rise) * dt;
      p[i3 + 2] += this.speeds[i] * 0.25 * dt * mul;

      if (p[i3 + 0] > 38) p[i3 + 0] = -42;
      if (p[i3 + 2] > 7) p[i3 + 2] = -52;
      if (p[i3 + 1] < 0.2) p[i3 + 1] = 15;
    }

    posAttr.needsUpdate = true;
  }
}

/**
 * 貼近地面的霧帶。
 *
 * 在幾個不同的深度放幾片很寬、很扁的柔光貼圖，顏色偏暖，
 * 用加色混合疊在廢墟前面。它的作用不是「霧」，而是把畫面切成
 * 前景 / 中景 / 遠景三層，讓陽光在穿過不同深度時有被空氣稀釋的感覺。
 */
export class Haze {
  constructor({ texture, count = 5 } = {}) {
    this.group = new THREE.Group();
    const rand = makeRandom(91823);
    this.items = [];

    for (let i = 0; i < count; i++) {
      const material = new THREE.SpriteMaterial({
        map: texture ?? null,
        color: 0xffd7b0,
        transparent: true,
        opacity: range(rand, 0.026, 0.050),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        fog: false,
      });

      const sprite = new THREE.Sprite(material);
      const z = -8 - i * 6.5 + range(rand, -2, 2);
      sprite.position.set(range(rand, -20, 16), range(rand, 0.9, 3.4), z);
      const s = range(rand, 20, 42);
      sprite.scale.set(s * 1.9, s * 0.55, 1);
      sprite.renderOrder = 2;
      this.group.add(sprite);

      this.items.push({
        sprite,
        base: material.opacity,
        phase: rand() * Math.PI * 2,
        speed: range(rand, 0.05, 0.14),
      });
    }
    this.opacityScale = 1;
    this.tint = new THREE.Color(0xffd7b0);
  }

  update(time) {
    for (const item of this.items) {
      const breathe = 0.78 + 0.22 * Math.sin(time * item.speed + item.phase);
      item.sprite.material.opacity = item.base * breathe * this.opacityScale;
      item.sprite.material.color.copy(this.tint);
    }
  }
}
