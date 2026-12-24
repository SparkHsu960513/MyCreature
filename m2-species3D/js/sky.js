import * as THREE from '../vendor/three.module.js';

/**
 * 廢土天空。
 *
 * 用一顆很大的球（從內側看）當作天空，著色器裡做三件事：
 *   1. 由地平線的暖灰塵色往上漸變到頭頂的冷暗藍綠。
 *   2. 在低空加一層被風吹動的厚灰塵帶。
 *   3. 左後上方放一顆被塵埃糊開的太陽，讓整個左上是暖的。
 *
 * 天空球半徑很大而且不寫入深度，所以它永遠在最遠處，不會擋住任何東西。
 */
export class Sky {
  constructor({ sunDirection = new THREE.Vector3(-0.62, 0.16, -0.77) } = {}) {
    this.uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: sunDirection.clone().normalize() },
      // 暖色地平線 → 較深的晴空藍（拉開天空和地面廢墟的明暗層次）
      uHorizon: { value: new THREE.Color(0.96, 0.82, 0.64) },
      uZenith: { value: new THREE.Color(0.17, 0.36, 0.68) },
      // 天氣控制：厚雲覆蓋、太陽可見度、閃電照亮天空的程度
      uCloudCover: { value: 0 },
      uSunVis: { value: 1 },
      uFlash: { value: 0 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uHorizon;
        uniform vec3 uZenith;
        uniform float uCloudCover;
        uniform float uSunVis;
        uniform float uFlash;
        varying vec3 vDir;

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
          vec3 d = normalize(vDir);
          float h = d.y;

          // 地平線暖白 → 晴空藍（過渡提早一點，讓鏡頭上方就看得到藍天）
          vec3 col = mix(uHorizon, uZenith, smoothstep(-0.02, 0.42, h));

          // 低空一點點柔和的光暈帶，不是末世沙塵
          float ang = atan(d.z, d.x);
          float band = noise(vec2(ang * 2.0 + uTime * 0.004, h * 8.0 - uTime * 0.002));
          float bandMask = smoothstep(-0.04, 0.03, h) * (1.0 - smoothstep(0.03, 0.22, h));
          col += vec3(0.98, 0.95, 0.86) * band * bandMask * 0.22;

          // 薄雲＋細長卷雲：高空被風拉長的絲狀雲，讓天空不只是一片漸層
          float cloud = smoothstep(0.52, 0.86, noise(vec2(ang * 3.6 + uTime * 0.003, h * 6.5 - uTime * 0.002)));
          cloud *= smoothstep(0.04, 0.14, h) * (1.0 - smoothstep(0.14, 0.38, h));
          col += vec3(1.0, 0.94, 0.84) * cloud * 0.30;

          vec2 cirrusUV = vec2(ang * 1.9 + uTime * 0.0015, h * 22.0 - uTime * 0.001);
          float cirrus = smoothstep(0.48, 0.86, noise(cirrusUV) * 0.62 + noise(cirrusUV * vec2(2.3, 1.7) + 9.0) * 0.38);
          cirrus *= smoothstep(0.14, 0.30, h) * (1.0 - smoothstep(0.38, 0.74, h));
          col += vec3(1.0, 0.86, 0.68) * cirrus * 0.24;

          // 天氣厚雲層：uCloudCover 越大，天頂到低空被大片雲層壓暗、蓋住
          float cA = noise(vec2(ang * 2.4 + uTime * 0.006, h * 4.2 - uTime * 0.003));
          float cB = noise(vec2(ang * 5.1 - uTime * 0.011, h * 8.6 + 4.0));
          float cover = smoothstep(0.62 - uCloudCover * 0.42, 0.94 - uCloudCover * 0.34, cA * 0.66 + cB * 0.34);
          cover *= smoothstep(-0.04, 0.08, h);
          vec3 cloudCol = mix(uHorizon, uZenith, 0.42) * 0.72 + vec3(0.045, 0.055, 0.07);
          col = mix(col, cloudCol, cover * uCloudCover * 0.88);

          // 太陽：明亮、溫暖，低角度讓光暈往左側天空散開
          float sun = max(dot(d, normalize(uSunDir)), 0.0);
          float sunDisc = uSunVis;
          float sunHalo = 0.2 + 0.8 * uSunVis;
          col += vec3(1.0, 0.94, 0.80) * pow(sun, 520.0) * 7.5 * sunDisc;
          col += vec3(1.0, 0.86, 0.62) * pow(sun, 18.0) * 1.35 * sunHalo;
          col += vec3(0.98, 0.80, 0.52) * pow(sun, 3.2) * 0.46 * sunHalo;

          // 頭頂保持清澈（陰雨天時會被厚雲壓過去，不需另外處理）
          col += vec3(0.015, 0.03, 0.06) * smoothstep(0.35, 0.95, h);

          // 閃電瞬間照亮整片天空
          col += vec3(0.72, 0.84, 1.0) * uFlash * (0.5 + 0.5 * smoothstep(-0.1, 0.5, h));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(320, 32, 24), material);
    this.mesh.renderOrder = -10;
  }

  update(time) {
    this.uniforms.uTime.value = time;
  }
}
