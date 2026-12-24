import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';

/**
 * 風格化實例化草叢（研究後重寫版）。
 *
 * 參考的公開做法：
 *   - boona13/threejs-grass-water-shaders（MIT）：cp.instanced grass，風場用
 *     「格點雜訊 + 陣風八度」驅動，草葉依高度彎曲，並提供角色推草場
 *     （push field）讓草被走過的角色壓開。
 *   - Steve245270533/three-stylized（MIT）：一叢草 = 多片草葉共用一次
 *     InstancedMesh 繪製，底面暗、草尖亮的雙色，並加上背光（backlight）。
 *
 * 這裡沒有直接搬用他們的程式（其中一份用 WebGPU/TSL、另一份是大型
 * facade），而是把三個觀念用 r169 原生 WebGL 重寫：
 *   1. 每一叢草 = 3 片交叉草葉，一個 instance 一次畫完。
 *   2. 頂點著色器以格點雜訊做陣風，草根固定、草尖彎曲。
 *   3. 主生物走過時，把範圍內的草往旁邊壓開（uPushPos / uPushRadius）。
 *
 * 草的顏色刻意偏乾燥（暗橄欖綠 → 乾草黃），維持「廢墟裡長出來的草」，
 * 不是高爾夫球場的鮮綠草地。
 */

const BLADES_PER_TUFT = 3;
const SEGMENTS = 4;

/** 一叢草：3 片交叉、帶弧度、往尖端收窄的草葉。 */
function makeTuftGeometry() {
  // 直接建立非索引三角形：每一片草葉各自展開，尖端自然收成一點。
  const geoPositions = [];
  const geoUVs = [];
  const geoBlade = [];

  const totalBlades = BLADES_PER_TUFT;
  for (let b = 0; b < totalBlades; b++) {
    const angle = (b / totalBlades) * Math.PI + b * 0.21;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const baseWidth = 0.085 + b * 0.016;
    const lean = (b - 1) * 0.16;

    const vert = (s, side) => {
      const t = s / SEGMENTS;
      const width = baseWidth * Math.pow(1 - t, 0.72);
      const lx = Math.pow(t, 2.1) * lean + side * width;
      return [lx * ca, t, -lx * sa];
    };

    for (let s = 0; s < SEGMENTS; s++) {
      const a0 = vert(s, -1);
      const a1 = vert(s, 1);
      const b0 = vert(s + 1, -1);
      const b1 = vert(s + 1, 1);
      const quad = [a0, a1, b0, a1, b1, b0];
      const quadUV = [
        [0, s / SEGMENTS], [1, s / SEGMENTS],
        [0, (s + 1) / SEGMENTS], [1, s / SEGMENTS],
        [1, (s + 1) / SEGMENTS], [0, (s + 1) / SEGMENTS],
      ];
      for (let i = 0; i < 6; i++) {
        geoPositions.push(quad[i][0], quad[i][1], quad[i][2]);
        geoUVs.push(quadUV[i][0], quadUV[i][1]);
        geoBlade.push(b / totalBlades);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(geoPositions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(geoUVs, 2));
  geo.setAttribute('aBlade', new THREE.Float32BufferAttribute(geoBlade, 1));
  geo.computeVertexNormals();
  return geo;
}

const NOISE_GLSL = /* glsl */ `
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // 值雜訊：格點雜訊 + 平滑內插，就是範例裡「風場格點」的簡化版
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
`;

/**
 * @param {object} opts
 * @param {Array<{x:number,z:number,rx:number,rz:number}>} opts.patches 草叢分布的地被斑塊
 * @param {Array<{x:number,z:number}>} [opts.weeds] 斑塊外零星的孤草
 * @param {number} [opts.seed]
 * @param {THREE.Vector3} [opts.sunDirection]
 */
export function createGrassField({
  patches = [],
  weeds = [],
  seed = 5150,
  sunDirection = new THREE.Vector3(-56, 19, 16).normalize(),
} = {}) {
  const rand = makeRandom(seed);
  const tufts = [];

  for (const patch of patches) {
    // 邊緣稀疏、中央較密：用 sqrt 分佈 + 半徑外的不均匀留白
    const count = 26 + Math.floor(rand() * 22);
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const radial = Math.sqrt(rand());
      // 越靠邊緣越容易缺株
      if (radial > 0.82 && rand() < 0.55) continue;
      tufts.push({
        x: patch.x + Math.cos(a) * patch.rx * radial,
        z: patch.z + Math.sin(a) * patch.rz * radial,
        h: range(rand, 0.24, 0.72) * (1 - radial * 0.24),
        w: range(rand, 0.75, 1.35),
        spin: rand() * Math.PI * 2,
        phase: rand() * Math.PI * 2,
        tint: rand(),
        hue: rand(),
      });
    }
  }

  for (const w of weeds) {
    tufts.push({
      x: w.x,
      z: w.z,
      h: range(rand, 0.3, 0.95),
      w: range(rand, 0.8, 1.3),
      spin: rand() * Math.PI * 2,
      phase: rand() * Math.PI * 2,
      tint: rand(),
      hue: rand(),
    });
  }

  const geometry = makeTuftGeometry();

  const uniforms = {
    uTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.94, 0.34) },
    uWindStrength: { value: 1.0 },
    uPushPos: { value: new THREE.Vector2(0, 0) },
    uPushRadius: { value: 3.4 },
    uPushStrength: { value: 0 },
    uSunDir: { value: sunDirection.clone() },
    uBaseColor: { value: new THREE.Color(0x46512a) },
    uTipColor: { value: new THREE.Color(0xc6c47a) },
    uDryColor: { value: new THREE.Color(0xd0b98a) },
    uFogColor: { value: new THREE.Color(0xd9c8ad) },
    uFogDensity: { value: 0.0046 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: false,
    side: THREE.DoubleSide,
    depthWrite: true,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec2 uWindDir;
      uniform float uWindStrength;
      uniform vec2 uPushPos;
      uniform float uPushRadius;
      uniform float uPushStrength;

      attribute float aBlade;

      varying float vT;
      varying vec2 vUv;
      varying float vTint;
      varying float vWind;
      varying vec3 vWorld;
      varying vec3 vNormalW;

      ${NOISE_GLSL}

      void main() {
        vec3 p = position;
        float t = p.y;                     // 0 = 草根、1 = 草尖

        vec4 world = instanceMatrix * vec4(p, 1.0);
        vec3 worldPos = (modelMatrix * world).xyz;

        // ── 陣風：低頻大範圍風 + 高頻細碎摩擦聲感 ───────────────────
        float phase = aBlade * 19.7;
        float gust = vnoise(worldPos.xz * 0.16 + uWindDir * uTime * 0.55);
        float rustle = vnoise(worldPos.xz * 0.75 - uWindDir * uTime * 0.22 + phase);
        float wind = (gust - 0.5) * 0.9 + (rustle - 0.5) * 0.35;

        // 只有上半段明顯彎曲，草根定在地上
        float bendMask = t * t;
        p.xz += uWindDir * wind * 0.28 * uWindStrength * bendMask;
        p.y -= abs(wind) * 0.05 * bendMask;

        // ── 角色推草場：主生物走過時把草往旁邊壓開 ─────────────────
        vec2 away = worldPos.xz - uPushPos;
        float dist = length(away);
        float push = smoothstep(uPushRadius, uPushRadius * 0.12, dist) * uPushStrength;
        vec2 pushDir = dist > 0.001 ? away / dist : vec2(0.0);
        p.xz += pushDir * push * 0.62 * bendMask;
        // 被壓住的草稍微變矮
        p.y *= 1.0 - push * 0.55 * bendMask;

        world = instanceMatrix * vec4(p, 1.0);
        worldPos = (modelMatrix * world).xyz;

        vT = t;
        vUv = uv;
        vTint = phase;
        vWind = wind;
        vWorld = worldPos;

        // 草葉沒有厚實法線，用面法線加上風向傾斜來做假光照
        vec3 n = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        n.xz += uWindDir * wind * 0.45 * bendMask;
        vNormalW = normalize(n);

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uBaseColor;
      uniform vec3 uTipColor;
      uniform vec3 uDryColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying float vT;
      varying vec2 vUv;
      varying float vTint;
      varying float vWind;
      varying vec3 vWorld;
      varying vec3 vNormalW;

      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorld);
        // 草是雙面的：背面翻法線，避免整叢變黑
        if (dot(N, V) < 0.0) N = -N;

        float ndl = max(dot(N, uSunDir), 0.0);
        float wrap = max(dot(N, uSunDir) * 0.5 + 0.5, 0.0); // 半蘭伯特，草會透光

        // 依每叢草給一點色偏：有的偏綠、有的偏乾草黃
        vec3 tinted = mix(uTipColor, uDryColor, smoothstep(0.55, 1.0, vTint * 0.55 + 0.35));
        vec3 col = mix(uBaseColor, tinted, pow(vT, 0.72));
        col *= 0.72 + wrap * 0.55;
        col += uTipColor * pow(vT, 2.2) * 0.16;

        // 逆光時草尖透出暖黃（backlight）
        float back = pow(max(dot(-V, uSunDir), 0.0), 2.0) * pow(vT, 1.6);
        col += vec3(0.85, 0.72, 0.36) * back * 0.35;

        // 風吹時的草尖微微亮，讓風「看得見」
        col += uTipColor * abs(vWind) * pow(vT, 2.0) * 0.20;

        // 空氣霧
        float dist = length(cameraPosition - vWorld);
        float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, tufts.length));
  const dummy = new THREE.Object3D();
  for (let i = 0; i < tufts.length; i++) {
    const t = tufts[i];
    dummy.position.set(t.x, 0, t.z);
    dummy.rotation.set(0, t.spin, 0);
    dummy.scale.set(t.w, t.h, t.w);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.count = tufts.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  // main.js 會依 bounding box 自動決定投影；草叢不需要投影，先標記跳過
  mesh.userData.keepShadow = true;

  return {
    mesh,
    uniforms,
    tuftCount: tufts.length,
    /** @param {number} time @param {{x:number,z:number}} pushPos @param {number} pushStrength */
    update(time, pushPos, pushStrength = 0, radius = 3.4) {
      uniforms.uTime.value = time;
      if (pushPos) uniforms.uPushPos.value.set(pushPos.x, pushPos.z);
      uniforms.uPushRadius.value = radius;
      uniforms.uPushStrength.value = pushStrength;
    },
  };
}
