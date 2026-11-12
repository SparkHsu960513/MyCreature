import * as THREE from '../vendor/three.module.js';

/**
 * 廢土觀測場地平面。
 *
 * 這是整個 3D 空間感的地基。著色器裡疊了這些東西：
 *   1. 被曬乾的淺灰水泥地 + 砂土色斑
 *   2. 細碎砂礫與龜裂的縫
 *   3. 一塊塊滲進地面的濕亮油漬
 *   4. 極淡的舊網格（透視收斂的依據）
 *   5. 遠處一層暖色沙塵，讓地平線和天空接得起來
 *   6. 左後方被太陽照亮的大片暖光與拉長的亮帶
 *
 * 網格只有若隱若現，因為這裡是被棄置的觀測場，不是乾淨的實驗室。
 */
export function createGround({ size = 200 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uFogColor: { value: new THREE.Color(0.76, 0.74, 0.66) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    depthWrite: true,
    vertexShader: /* glsl */ `
      varying vec3 vPosW;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vPosW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uFogColor;
      varying vec3 vPosW;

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
        vec2 p = vPosW.xz;
        float dist = length(p);

        // ── 被陽光曬暖的水泥地 + 泥土 ───────────────────────────────
        float n = noise(p * 0.28) * 0.55
                + noise(p * 1.15) * 0.28
                + noise(p * 4.2) * 0.12
                + noise(p * 11.0) * 0.05;
        vec3 col = vec3(0.60, 0.58, 0.52) + n * 0.06;

        // 曬乾的土色斑
        float sand = smoothstep(0.40, 0.84, noise(p * 0.22 + 9.0));
        col = mix(col, vec3(0.72, 0.66, 0.54), sand * 0.45);

        // 裂縫間長出來的薄薄苔綠：陽光感很重要的來源
        float moss = smoothstep(0.62, 0.92, noise(p * 0.55 + 4.0)) * smoothstep(0.45, 0.75, noise(p * 1.8 - 2.0));
        col = mix(col, vec3(0.46, 0.58, 0.34), moss * 0.32);

        // 細碎砂礫
        float grit = smoothstep(0.72, 0.94, noise(p * 9.0 + 13.0));
        col *= 1.0 - grit * 0.10;
        col += vec3(0.10, 0.10, 0.08) * smoothstep(0.9, 0.99, noise(p * 26.0)) * 0.35;

        // 龜裂的縫
        float crackField = noise(p * 0.14 + 7.0);
        float crackLine = smoothstep(0.030, 0.0, abs(noise(p * 0.62 + 3.0) - 0.5));
        col *= 1.0 - crackLine * smoothstep(0.5, 0.8, crackField) * 0.22;

        // ── 舊地磚的接縫：只在近中景若隱若現 ───────────────────────
        vec2 gridUV = abs(fract(p * 0.25) - 0.5);
        float line = min(gridUV.x, gridUV.y);
        float grid = smoothstep(0.013, 0.0, line);
        float gridFade = smoothstep(42.0, 7.0, dist) * smoothstep(4.0, 16.0, dist);
        float gridBreak = smoothstep(0.25, 0.62, noise(p * 0.9 + 5.0));
        col += vec3(0.16, 0.15, 0.13) * grid * gridFade * gridBreak * 0.35;

        // ── 陽光照下來的暖色 ───────────────────────────────────────
        vec2 sunFlat = normalize(vec2(-0.68, -0.74));
        float facingSun = max(dot(normalize(p + vec2(0.001)), sunFlat), 0.0);
        float sunPool = pow(facingSun, 3.5) * smoothstep(6.0, 52.0, dist);
        col += vec3(0.38, 0.30, 0.16) * sunPool * 0.85;

        // 中央一點柔光，讓主角站的地方更亮
        col += vec3(0.12, 0.11, 0.08) * smoothstep(18.0, 3.0, dist);

        // ── 遠處薄霧：融入晴空 ─────────────────────────────────────
        float dustNoise = noise(p * 0.075 + vec2(uTime * 0.003, 0.0));
        float haze = smoothstep(18.0, 78.0, dist);
        col = mix(col, uFogColor * (0.95 + dustNoise * 0.18), haze * 0.78);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0;
  return { mesh, uniforms };
}
