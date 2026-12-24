import * as THREE from '../vendor/three.module.js';

/**
 * 廢土觀測場地平面。
 *
 * 這是整個 3D 空間感的地基。著色器裡疊了這些東西：
 *   1. 被曬乾的淺灰水泥地 + 砂土色斑
 *   2. 細碎砂礫與龜裂的縫
 *   3. 慢速飄過的大片雲影：地上一塊亮、一塊冷，把陽光變成會呼吸的光影
 *   4. 太陽光從雲隙漏下來的幾個暖光斑，沿著光的方向拉成長條
 *   5. 極淡的舊網格（透視收斂的依據）
 *   6. 遠處一層暖色沙塵，讓地平線和天空接得起來
 *
 * 網格只有若隱若現，因為這裡是被棄置的觀測場，不是乾淨的實驗室。
 */
export function createGround({ size = 200 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uFogColor: { value: new THREE.Color(0.851, 0.784, 0.678) },
    uWet: { value: 0 },
    uAmber: { value: 0 },
    uSunPools: { value: 1 },
    uTint: { value: new THREE.Color(1, 1, 1) },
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
      uniform float uWet;
      uniform float uAmber;
      uniform float uSunPools;
      uniform vec3 uTint;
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

      // 沿著陽光方向拉長的橢圓光斑（xz 平面）
      float sunPatch(vec2 p, vec2 center, float halfLen, float halfWid) {
        vec2 q = p - center;
        // 太陽在左前方 (-x, +z)，光往右後方 (+x, -z) 走；
        // 所以落地光斑的長軸也沿這條對角線。
        vec2 along = normalize(vec2(0.96, -0.27));
        vec2 across = vec2(-along.y, along.x);
        float a = dot(q, along) / halfLen;
        float b = dot(q, across) / halfWid;
        return exp(-(a * a + b * b));
      }

      void main() {
        vec2 p = vPosW.xz;
        float dist = length(p);

        // 精簡雜訊層數以降低全螢幕像素著色成本，同時保留水泥、砂土與裂縫層次
        float nLow = noise(p * 0.24);
        float nMid = noise(p * 1.15);
        float nHigh = noise(p * 4.8);
        float nFine = noise(p * 13.5);

        float n = nLow * 0.52 + nMid * 0.30 + nHigh * 0.13 + nFine * 0.05;
        vec3 col = vec3(0.548, 0.498, 0.408) + n * 0.07;

        // ── 很淡的微起伏：只讓地面有沙土顆粒感，不再出現大塊暈斑 ──────
        float epsN = 0.42;
        float hX = noise((p + vec2(epsN, 0.0)) * 1.15);
        float hZ = noise((p + vec2(0.0, epsN)) * 1.15);
        vec3 nrm = normalize(vec3((nMid - hX) * 0.95, 1.0, (nMid - hZ) * 0.95));
        float diffuse = clamp(dot(nrm, normalize(vec3(-0.914, 0.310, 0.261))), 0.0, 1.0);
        col *= mix(0.93, 1.07, smoothstep(0.28, 0.82, diffuse));
        col *= mix(vec3(0.96, 0.98, 1.0), vec3(1.02, 1.0, 0.96), smoothstep(0.34, 0.80, diffuse));

        // ── 曬乾的土色斑 ─────────────────────────────────────────────
        float sand = smoothstep(0.42, 0.84, nLow);
        col = mix(col, vec3(0.63, 0.55, 0.40), sand * 0.38);

        // 裂縫間長出來的薄薄苔綠：陽光感很重要的來源，但壓低亮度避免螢光
        float moss = smoothstep(0.58, 0.90, noise(p * 0.55 + 4.0)) * smoothstep(0.42, 0.76, nMid);
        col = mix(col, vec3(0.33, 0.43, 0.23), moss * 0.32);

        // 細碎砂礫
        float grit = smoothstep(0.70, 0.92, nFine);
        col *= 1.0 - grit * 0.16;
        col += vec3(0.12, 0.105, 0.075) * smoothstep(0.86, 0.98, nFine) * 0.26;

        // 龜裂的縫（加深陰影，讓裂紋真的像凹槽）
        float crackLine = smoothstep(0.032, 0.0, abs(nMid - 0.5));
        col *= 1.0 - crackLine * smoothstep(0.46, 0.78, nLow) * 0.34;

        // ── 舊地磚的接縫：只在近中景若隱若現 ───────────────────────
        vec2 gridUV = abs(fract(p * 0.25) - 0.5);
        float line = min(gridUV.x, gridUV.y);
        float grid = smoothstep(0.013, 0.0, line);
        float gridFade = smoothstep(42.0, 7.0, dist) * smoothstep(4.0, 16.0, dist);
        float gridBreak = smoothstep(0.28, 0.62, nMid);
        col += vec3(0.16, 0.15, 0.13) * grid * gridFade * gridBreak * 0.30;

        // ── 慢速飄過的雲影：大尺度亮暗＋冷暖──────────────────────────
        // 兩層不同速度的低頻雜訊相加，像大片雲被風推著走。
        // 陰影區偏冷藍（0.86,0.93,1.05）、受光區偏暖，方向感才出來。
        float cloudA = noise(p * 0.030 + vec2(uTime * 17.0, -uTime * 6.0) * 0.001);
        float cloudB = noise(p * 0.070 - vec2(uTime * 10.0, uTime * 4.0) * 0.001 + 17.0);
        float cloud = smoothstep(0.34, 0.62, cloudA * 0.62 + cloudB * 0.38);
        float cloudShade = mix(0.86, 1.06, cloud);
        cloudShade = mix(1.0, cloudShade, 0.35 + 0.65 * uSunPools);
        col *= cloudShade;
        col *= mix(vec3(0.915, 0.96, 1.03), vec3(1.04, 1.0, 0.93), mix(0.5, cloud, uSunPools));

        // ── 太陽從雲隙漏下來的暖光斑 ─────────────────────────────────
        // 位置對齊左前方的太陽，沿著光走的方向拉成長條；
        // 柔和呼吸，並稍微受雲影影響，看起來像真的被雲篩過的光。
        // 落點和 main.js 的 SunShafts 對齊：光束從左上斜射下來，地上就亮那一塊
        float pools = 0.0;
        pools += sunPatch(p, vec2(-6.0, -2.0), 7.5, 2.6);
        pools += sunPatch(p, vec2(4.0, -8.0), 8.0, 2.4);
        pools += sunPatch(p, vec2(12.0, -14.0), 8.0, 2.5);
        pools += sunPatch(p, vec2(-12.0, -14.0), 7.5, 2.4);
        pools += sunPatch(p, vec2(1.0, -21.0), 9.0, 3.0);
        pools *= 0.82 + 0.18 * sin(uTime * 0.23 + p.x * 0.04);
        pools *= uSunPools;
        col += vec3(0.16, 0.10, 0.04) * pools;
        col *= 1.0 + pools * 0.10;

        // ── 左前方朝太陽那側的地面偏暖、微微提亮 ───────────────────
        vec2 sunFlat = normalize(vec2(-0.97, 0.24));
        float facingSun = max(dot(normalize(p + vec2(0.001)), sunFlat), 0.0);
        float sunPool = smoothstep(0.05, 0.95, facingSun) * smoothstep(6.0, 34.0, dist);
        col += vec3(0.14, 0.088, 0.036) * sunPool * 0.85;

        // ── 螢光橘雨濕地面：壓暗、微暖，低窪處積水映出淡橘色螢光 ─────────
        col *= mix(1.0, 0.64, uWet);
        col = mix(col, col * vec3(0.92, 0.96, 1.04), uWet * 0.5);
        float puddleField = noise(p * 0.16 + 7.0) * 0.62 + noise(p * 0.55 + 2.0) * 0.38;
        float puddle = smoothstep(0.50, 0.64, puddleField) * uWet;
        vec3 puddleCol = mix(uFogColor * 0.58 + vec3(0.03, 0.05, 0.07), vec3(0.6, 0.25, 0.07), uAmber);
        col = mix(col, puddleCol, puddle * 0.62);
        vec3 rim = mix(vec3(0.07, 0.09, 0.11), vec3(0.44, 0.2, 0.055), uAmber);
        col += rim * smoothstep(0.47, 0.53, puddleField) * (1.0 - smoothstep(0.53, 0.62, puddleField)) * uWet;
        // 黏稠橘雨沉積的微光：整片濕地泛一層淡橘螢光
        col += vec3(0.045, 0.016, 0.004) * uWet * uAmber * (0.45 + puddle * 1.5);

        col *= uTint;

        // ── 遠處薄霧：融入地平線 ─────────────────────────────────────
        float dustWave = 0.5 + 0.5 * sin(p.x * 0.09 + uTime * 0.04 + nLow * 3.0);
        float haze = smoothstep(20.0, 82.0, dist);
        col = mix(col, uFogColor * (0.92 + dustWave * 0.15), haze * 0.86);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0;
  return { mesh, uniforms };
}
