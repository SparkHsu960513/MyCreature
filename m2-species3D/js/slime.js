import * as THREE from '../vendor/three.module.js';

/** 產生一張「中心亮、邊緣透明」的圓形貼圖，用來做光暈 / 柔和陰影 */
export function makeRadialTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const NOISE_GLSL = /* glsl */ `
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0, 0, 0)), hash(i + vec3(1, 0, 0)), f.x),
          mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
          mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
`;

/**
 * 半透明水母膠質軀體（Jellyfish Bell Slime）。
 *
 * 重新塑形為「圓潤彈性傘帽 + 波浪外張裙緣」，去除原本高頻碎塊噪波：
 *   - 頂點著色器用輕量流體波形 + 單層平滑 3D Noise，兼具 60fps 效能與果凍彈性
 *   - 依 uPulse（-1 舒張蓄力 ～ +1 收縮噴射）與 uDrag 產生水母傘帽收放與拖尾
 *   - 片段著色器提高中心透光度，讓體內齒輪與螢光腺體清晰沉浸在半透明黑曜果凍裡
 */
export function createSlimeBody({ radius = 1.18 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uWalk: { value: 0 },
    uPulse: { value: 0 },
    uDrag: { value: 0 },
    uDormant: { value: 0 },
    uBall: { value: 0 },
    uScatter: { value: 0 },
    uBeacon: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWalk;
      uniform float uPulse;
      uniform float uDrag;
      uniform float uDormant;
      uniform float uBall;
      uniform float uScatter;
      uniform float uBeacon;

      varying vec3 vNormalW;
      varying vec3 vPosW;
      varying vec3 vLocal;
      varying float vDisp;
      varying float vRim;

      ${NOISE_GLSL}

      // 輕量連續波浪位移：冬眠硬化(uDormant)或縮球(uBall)時波浪收斂變平
      float waveDisp(vec3 p) {
        float t = uTime;
        float ang = atan(p.z, p.x);
        float rim = smoothstep(0.32, -0.78, p.y);
        float alive = (1.0 - uDormant * 0.92) * (1.0 - uBall * 0.85);

        float scallop = (sin(ang * 7.0 + t * 1.65) * 0.042
                      + sin(ang * 4.0 - t * 1.15) * 0.032) * alive;

        float ringWave = sin(p.y * 5.2 - t * (2.6 + uWalk * 3.4) - uPulse * 1.4)
                       * (0.022 + uWalk * 0.028) * alive;

        // 發波吸引重組型態(uBeacon)：像共振花冠一樣沿著高度打出強烈的聲波波紋
        float beaconWave = sin(p.y * 9.0 - t * 7.5) * 0.055 * uBeacon
                         + sin(ang * 6.0) * 0.05 * uBeacon * (1.0 - rim);

        // 冬眠硬化時的結晶稜線
        float facet = sin(ang * 6.0 + p.y * 2.5) * 0.045 * uDormant;

        return scallop * rim + ringWave + beaconWave + facet;
      }

      vec3 shapePos(vec3 p, float d) {
        float h = p.y;
        float rim = smoothstep(0.35, -0.75, h);

        // 傘帽收放；冬眠時收窄、裙緣收攏成堅硬晶柱；發波型態時上半張開成共鳴杯狀
        float bellNarrow = 1.0 - uPulse * 0.14 * (0.35 + 0.65 * (1.0 - rim)) - uDormant * 0.30;
        float flare = 1.0 + rim * (0.44 - uPulse * 0.18 + uWalk * 0.06) * (1.0 - uDormant * 0.88);
        float beaconFlare = 1.0 + smoothstep(-0.2, 0.85, h) * 0.42 * uBeacon - rim * 0.25 * uBeacon;

        vec3 np = p * (1.0 + d);
        np.x *= bellNarrow * flare * beaconFlare;
        np.z *= bellNarrow * flare * beaconFlare;

        // 高度塑形：冬眠時身體保持緊實（高度靠根腳撐高）；發波型態時中間略凹、邊緣揚起成共振喇叭口
        float heightScale = 1.0 + uDormant * 0.22 + uBeacon * 0.35;
        float topDome = h > 0.0 ? h * (0.78 + uPulse * 0.14) * heightScale : h * (0.48 + uDormant * 0.35);
        np.y = max(topDome, -0.45 - uDormant * 0.25);
        np.y += smoothstep(-0.3, 0.9, h) * uPulse * 0.10 * (1.0 - uDormant);
        // 共振喇叭口：頂端中央微凹、外緣抬升
        float radial = length(p.xz);
        np.y += (radial * 0.35 - 0.18 * (1.0 - radial)) * uBeacon;

        // 移動拖尾
        np.z -= rim * uDrag * 0.38 * (1.0 - uDormant) * (1.0 - uBeacon);
        np.z += (1.0 - rim) * uPulse * 0.08 * uDrag * (1.0 - uDormant) * (1.0 - uBeacon);

        // 聚合成高密度小球（uBall -> 1）
        vec3 ballPos = normalize(p + vec3(0.0001)) * (0.58 + 0.03 * sin(uTime * 16.0 + p.y * 8.0));
        np = mix(np, ballPos, uBall);

        // 解體散開時主體向內縮塌淡出
        np *= 1.0 - uScatter * 0.72;

        return np;
      }

      void main() {
        vec3 p = position;
        float alive = (1.0 - uDormant * 0.88) * (1.0 - uBall * 0.75);
        float organic = (noise(p * 1.55 + vec3(0.0, uTime * 0.25, uTime * 0.16)) - 0.5) * 0.14 * alive;
        float w = waveDisp(p);
        float d = organic + w;

        vec3 np = shapePos(p, d);

        vec3 tangent = cross(normal, vec3(0.0, 1.0, 0.0));
        if (length(tangent) < 0.001) tangent = vec3(1.0, 0.0, 0.0);
        tangent = normalize(tangent);
        vec3 bitan = normalize(cross(normal, tangent));

        float e = 0.07;
        float dt = waveDisp(p + tangent * e) - waveDisp(p - tangent * e);
        float db = waveDisp(p + bitan * e) - waveDisp(p - bitan * e);
        vec3 nDisp = normalize(mix(normal - (tangent * dt + bitan * db) * 1.65, normal, uBall));

        vec4 wp = modelMatrix * vec4(np, 1.0);
        vPosW = wp.xyz;
        vLocal = np;
        vNormalW = normalize(mat3(modelMatrix) * nDisp);
        vDisp = d;
        vRim = smoothstep(0.35, -0.75, p.y);

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWalk;
      uniform float uPulse;
      uniform float uDormant;
      uniform float uBall;
      uniform float uScatter;
      uniform float uBeacon;

      varying vec3 vNormalW;
      varying vec3 vPosW;
      varying vec3 vLocal;
      varying float vDisp;
      varying float vRim;

      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vPosW);

        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = pow(1.0 - ndv, 2.05);

        vec3 sunDir = normalize(vec3(-0.50, 0.62, -0.42));
        vec3 rimDir = normalize(vec3(0.62, 0.28, 0.74));
        float sun = clamp(dot(N, sunDir), 0.0, 1.0);
        float rim = clamp(dot(N, rimDir), 0.0, 1.0);

        vec3 amber = vec3(1.0, 0.52, 0.16);
        vec3 cyan = vec3(0.14, 0.98, 0.86);

        float tint = 0.5 + 0.5 * sin(uTime * 0.65 + vLocal.x * 1.4 + vLocal.z * 1.1);
        vec3 edgeCol = mix(cyan, amber, tint * 0.55);

        vec3 deepJelly = vec3(0.016, 0.042, 0.048);
        vec3 outerJelly = vec3(0.038, 0.110, 0.105);
        vec3 col = mix(deepJelly, outerJelly, smoothstep(-0.12, 0.18, vDisp) * 0.6 + vRim * 0.35);

        float ang = atan(vLocal.z, vLocal.x);
        float radialRib = pow(0.5 + 0.5 * sin(ang * 8.0 + sin(vLocal.y * 2.0 + uTime * 0.5) * 0.7), 3.0);
        float pulseBand = smoothstep(0.45, 0.98, sin(vLocal.y * 5.8 + uTime * 3.4 - uPulse * 1.8) * 0.5 + 0.5);

        float glowKeep = 1.0 - uDormant * 0.94;
        col += cyan * radialRib * (0.10 + vRim * 0.18 + max(uPulse, 0.0) * 0.12) * glowKeep;
        col += edgeCol * pulseBand * (0.08 + uWalk * 0.14 + max(uPulse, 0.0) * 0.10) * glowKeep;

        col += edgeCol * fres * (0.72 + max(uPulse, 0.0) * 0.22) * glowKeep;
        col += amber * sun * 0.14 * (1.0 - uDormant * 0.65);
        col += cyan * rim * 0.16 * glowKeep;

        // 濕潤高光（冬眠硬化時轉為暗沉啞光）
        vec3 H = normalize(sunDir + V);
        float gloss = pow(max(dot(N, H), 0.0), 16.0);
        float spec = pow(max(dot(N, H), 0.0), 110.0);
        float spec2 = pow(max(dot(N, normalize(rimDir + V)), 0.0), 64.0);
        float wet = 1.0 - uDormant * 0.85;
        col += vec3(1.0, 0.97, 0.88) * gloss * 0.20 * wet;
        col += vec3(1.0, 0.99, 0.94) * spec * 0.92 * wet;
        col += vec3(0.55, 0.96, 1.0) * spec2 * 0.30 * glowKeep;

        // 冬眠硬化色：深沉暗黑甲殼
        vec3 dormantShell = vec3(0.015, 0.017, 0.020) + vec3(0.04, 0.042, 0.045) * sun;
        col = mix(col, dormantShell, uDormant * 0.86);

        // 聚合成高能量小球時：中心亮出聚合能量縫隙
        col += mix(cyan, vec3(0.95, 1.0, 1.0), fres) * uBall * (0.45 + fres * 0.8);

        // 發波吸引重組型態時：體表沿高度發出明亮共鳴波環
        float waveRing = smoothstep(0.55, 0.99, sin(vLocal.y * 10.0 - uTime * 8.5) * 0.5 + 0.5);
        col += mix(cyan, amber, 0.35 + 0.35 * sin(uTime * 3.0)) * waveRing * uBeacon * 0.75;

        float alpha = mix(0.36, 0.88, fres) + vRim * 0.08 + pulseBand * 0.05;
        alpha = mix(alpha, 0.95, uDormant);
        alpha = mix(alpha, 0.92, uBall);
        alpha *= 1.0 - uScatter * 0.94;
        alpha = clamp(alpha, 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 26), material);
  mesh.scale.setScalar(radius);
  mesh.renderOrder = 5;

  return { mesh, uniforms };
}

/**
 * 軀體底下的黏液灘。
 *
 * 貼地的半透明濃稠膠盤；當水母往上脈衝彈起時，面積與透明度會柔和收斂。
 */
export function createSlimePool({ radius = 3.2 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uLift: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uLift;
      varying vec2 vUv;

      ${NOISE_GLSL}

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float ang = atan(p.y, p.x);

        float wob = sin(ang * 5.0 + uTime * 1.2) * 0.06
                  + sin(ang * 9.0 - uTime * 0.9) * 0.035
                  + (noise(vec3(p * 2.8, uTime * 0.24)) - 0.5) * 0.11;

        float rr = r + wob;
        float body = 1.0 - smoothstep(0.24, 1.0, rr);
        float rim = smoothstep(0.74, 0.90, rr) * (1.0 - smoothstep(0.90, 1.03, rr));

        float swirl = 0.5 + 0.5 * sin(ang * 6.0 - r * 8.0 + uTime * 0.75);
        float bubble = smoothstep(0.78, 0.94, noise(vec3(p * 4.8, uTime * 0.10))) * body;

        vec3 base = vec3(0.025, 0.038, 0.042);
        vec3 col = mix(base, vec3(0.05, 0.085, 0.085), swirl * 0.5);
        col += vec3(0.08, 0.34, 0.30) * rim * 0.55;
        col += vec3(0.06, 0.28, 0.25) * swirl * 0.45 * body;
        col += vec3(0.14, 0.62, 0.54) * bubble * 0.32;

        float liftFade = 1.0 - clamp(uLift, 0.0, 1.0) * 0.38;
        float alpha = (body * (0.58 + bubble * 0.16) + rim * 0.20) * liftFade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 56), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.012;
  mesh.renderOrder = 2;
  return { mesh, uniforms };
}

/**
 * 水母內傘曳尾薄紗（Oral Veil / Jelly Skirt）。
 *
 * 接在傘帽內緣下方、無硬邊接縫的柔韌薄膜：
 *   - 隨 uPulse 同步收束與張開
 *   - 移動時下緣往後方(-z)拖曳搖擺，做出水母游動時邊緣絲帶的流暢殘影感
 */
export function createSlimeSkirt({ topRadius = 0.82, bottomRadius = 1.52, height = 0.74 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uWalk: { value: 0 },
    uPulse: { value: 0 },
    uDrag: { value: 0 },
    uDormant: { value: 0 },
    uHide: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWalk;
      uniform float uPulse;
      uniform float uDrag;
      uniform float uDormant;

      varying float vT;
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vLocal;

      void main() {
        vec3 p = position;
        float t = p.y / ${height.toFixed(2)} + 0.5;   // 0 = 下緣、1 = 頂端（嵌進傘帽）
        float lower = 1.0 - t;
        float ang = atan(p.z, p.x);

        float alive = 1.0 - uDormant * 0.9;
        float bellScale = (1.0 - uPulse * 0.18 * (0.4 + 0.6 * t) + lower * 0.12 * max(-uPulse, 0.0))
                        * (1.0 - uDormant * 0.42);

        float lobe = (sin(ang * 7.0 + uTime * 1.65) * 0.075
                   + sin(ang * 11.0 - uTime * 2.1 + t * 2.4) * 0.04) * alive;
        float sway = sin(uTime * 3.0 - lower * 3.6 + ang * 2.0) * (0.03 + uWalk * 0.07) * alive;

        p.xz *= bellScale * (1.0 + lobe * lower + sway * lower);
        p.y += sin(ang * 7.0 + uTime * 1.8) * 0.055 * lower * alive;

        p.z -= pow(lower, 1.35) * uDrag * 0.65 * alive;
        p.x += sin(uTime * 4.2 - lower * 3.0) * uDrag * 0.08 * lower * alive;

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vW = wp.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        vT = t;
        vLocal = p;

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uPulse;
      uniform float uDormant;
      uniform float uHide;
      varying float vT;
      varying vec3 vN;
      varying vec3 vW;
      varying vec3 vLocal;

      void main() {
        vec3 N = normalize(vN);
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1.0 - abs(dot(N, V)), 1.85);

        float ang = atan(vLocal.z, vLocal.x);
        float ribbon = 0.52 + 0.48 * sin(ang * 14.0 + sin(vLocal.y * 3.2 - uTime * 1.2) * 1.4);

        vec3 cyan = vec3(0.14, 0.95, 0.84);
        vec3 amber = vec3(0.98, 0.50, 0.16);
        float tint = 0.4 + 0.35 * sin(uTime * 0.65 + ang * 2.0);
        vec3 glowCol = mix(cyan, amber, tint);

        vec3 base = mix(vec3(0.018, 0.065, 0.065), vec3(0.045, 0.145, 0.130), vT);
        vec3 col = base + glowCol * fres * 0.48 + glowCol * (0.20 + max(uPulse, 0.0) * 0.18) * (1.0 - vT);
        col = mix(col, vec3(0.018, 0.020, 0.022), uDormant * 0.9);

        // 上下端都柔和羽化淡出，徹底消除接縫感；解體或縮球時隱藏
        float edgeFade = smoothstep(0.0, 0.24, vT) * smoothstep(1.0, 0.72, vT);
        float alpha = (0.18 + fres * 0.28 + ribbon * 0.12) * edgeFade * (1.0 - uDormant * 0.75) * (1.0 - uHide);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(topRadius, bottomRadius, height, 48, 10, true),
    material
  );
  mesh.renderOrder = 3;
  return { mesh, uniforms };
}
