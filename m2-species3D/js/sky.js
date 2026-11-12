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
      // 晴朗、有一點復古感的白天：地平線帶暖霧，天頂是乾淨的藍
      uHorizon: { value: new THREE.Color(0.84, 0.82, 0.72) },
      uZenith: { value: new THREE.Color(0.34, 0.62, 0.92) },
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

          // 地平線暖白 → 天頂晴藍（有點「原子之心」那種明亮但不刺眼的日光）
          vec3 col = mix(uHorizon, uZenith, smoothstep(-0.04, 0.60, h));

          // 低空一點點柔和的光暈帶，不是末世沙塵
          float ang = atan(d.z, d.x);
          float band = noise(vec2(ang * 2.0 + uTime * 0.004, h * 8.0 - uTime * 0.002));
          float bandMask = smoothstep(-0.04, 0.03, h) * (1.0 - smoothstep(0.03, 0.22, h));
          col += vec3(0.98, 0.95, 0.86) * band * bandMask * 0.22;

          // 薄雲
          float cloud = smoothstep(0.52, 0.86, noise(vec2(ang * 3.6 + uTime * 0.003, h * 6.5 - uTime * 0.002)));
          cloud *= smoothstep(0.04, 0.14, h) * (1.0 - smoothstep(0.14, 0.38, h));
          col += vec3(1.0, 0.99, 0.96) * cloud * 0.35;

          // 太陽：明亮、溫暖
          float sun = max(dot(d, normalize(uSunDir)), 0.0);
          col += vec3(1.0, 0.96, 0.86) * pow(sun, 520.0) * 6.0;
          col += vec3(1.0, 0.90, 0.70) * pow(sun, 18.0) * 0.95;
          col += vec3(0.96, 0.84, 0.56) * pow(sun, 3.2) * 0.28;

          // 頭頂保持明亮，不再壓黑
          col += vec3(0.03, 0.05, 0.08) * smoothstep(0.35, 0.95, h);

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
