import * as THREE from '../vendor/three.module.js';
import { makeRandom, range } from './random.js';

/**
 * 天氣系統：控制天空、霧、光照、曝光、陽光光束、灰塵、貼地霧氣、
 * 背景風暴（雷電頻率）、地面濕度／日照光池，以及雨滴與風沙粒子。
 *
 * 每種天氣只是一組「目標參數」；切換時用指數平滑在約 1–2 秒內過渡，
 * 不會瞬間跳電。所有粒子都用 ShaderMaterial 在 GPU 上計算位置，
 * 不需要每幀在 CPU 更新上千個頂點。
 */

export const WEATHER_ORDER = ['clear', 'overcast', 'rain', 'storm', 'fog', 'sand'];

const rawColor = (r, g, b) => new THREE.Color(r, g, b);

const PRESET_DEFS = {
  clear: {
    label: '晴朗',
    skyHorizon: [0.96, 0.82, 0.64],
    skyZenith: [0.17, 0.36, 0.68],
    cloudCover: 0,
    sunVis: 1,
    fogColor: 0xd9c8ad,
    fogRaw: [0.851, 0.784, 0.678],
    fogDensity: 0.0046,
    exposure: 1.06,
    keyColor: 0xffc486,
    keyIntensity: 5.35,
    hemiSky: 0x9fc7f2,
    hemiGround: 0x6d4c33,
    hemiIntensity: 0.74,
    rimColor: 0x69b3ff,
    rimIntensity: 2.0,
    fillColor: 0x8fb4dc,
    fillIntensity: 0.2,
    shaftScale: 1,
    dustScale: 1,
    dustColor: 0xffe6b2,
    dustSize: 0.19,
    dustDrift: 1,
    dustRise: 0,
    hazeScale: 1,
    hazeColor: 0xffd7b0,
    stormActivity: 1,
    stormFlash: 1,
    rain: 0,
    rainWind: 0.5,
    rainSpeed: 22,
    rainColor: 0xff9a3c,
    amber: 0,
    sand: 0,
    sandWind: 1,
    sandSpeed: 18,
    wet: 0,
    sunPools: 1,
    groundTint: [1, 1, 1],
    tintColor: 0x000000,
    tintOpacity: 0,
  },
  overcast: {
    label: '陰天',
    skyHorizon: [0.56, 0.59, 0.62],
    skyZenith: [0.17, 0.2, 0.25],
    cloudCover: 0.86,
    sunVis: 0.18,
    fogColor: 0x9aa3ab,
    fogRaw: [0.6, 0.64, 0.67],
    fogDensity: 0.0078,
    exposure: 0.97,
    keyColor: 0xc9d2dc,
    keyIntensity: 1.75,
    hemiSky: 0xaebccb,
    hemiGround: 0x59524b,
    hemiIntensity: 0.95,
    rimColor: 0x7d98b8,
    rimIntensity: 1.15,
    fillColor: 0x9fb0c4,
    fillIntensity: 0.34,
    shaftScale: 0.06,
    dustScale: 0.55,
    dustColor: 0xdfe4e8,
    dustSize: 0.17,
    dustDrift: 1.2,
    dustRise: 0,
    hazeScale: 1.35,
    hazeColor: 0xbfc6cc,
    stormActivity: 0.45,
    stormFlash: 0.9,
    rain: 0,
    rainWind: 0.8,
    rainSpeed: 22,
    rainColor: 0xff9a3c,
    amber: 0,
    sand: 0,
    sandWind: 1,
    sandSpeed: 18,
    wet: 0.18,
    sunPools: 0.12,
    groundTint: [0.85, 0.87, 0.9],
    tintColor: 0x6c7c8c,
    tintOpacity: 0.1,
  },
  rain: {
    label: '螢光橘雨',
    skyHorizon: [0.42, 0.3, 0.18],
    skyZenith: [0.09, 0.08, 0.09],
    cloudCover: 1,
    sunVis: 0.06,
    fogColor: 0x776252,
    fogRaw: [0.467, 0.384, 0.322],
    fogDensity: 0.0115,
    exposure: 0.88,
    keyColor: 0xe0b184,
    keyIntensity: 1.55,
    hemiSky: 0xd0b294,
    hemiGround: 0x4a3830,
    hemiIntensity: 0.95,
    rimColor: 0xd08a5a,
    rimIntensity: 1.0,
    fillColor: 0xc79b78,
    fillIntensity: 0.4,
    shaftScale: 0,
    dustScale: 0.3,
    dustColor: 0xffc98a,
    dustSize: 0.17,
    dustDrift: 1.4,
    dustRise: -0.5,
    hazeScale: 1.65,
    hazeColor: 0xd0a273,
    stormActivity: 1.2,
    stormFlash: 1.05,
    rain: 0.85,
    rainWind: 1.4,
    rainSpeed: 25,
    rainColor: 0xff9438,
    amber: 1,
    sand: 0,
    sandWind: 1,
    sandSpeed: 18,
    wet: 1,
    sunPools: 0.05,
    groundTint: [0.84, 0.78, 0.72],
    tintColor: 0x5d3517,
    tintOpacity: 0.07,
  },
  storm: {
    label: '雷暴橘雨',
    skyHorizon: [0.2, 0.14, 0.09],
    skyZenith: [0.035, 0.03, 0.028],
    cloudCover: 1,
    sunVis: 0,
    fogColor: 0x4a3e34,
    fogRaw: [0.29, 0.243, 0.204],
    fogDensity: 0.014,
    exposure: 0.8,
    keyColor: 0xc49a70,
    keyIntensity: 0.85,
    hemiSky: 0xa88f78,
    hemiGround: 0x2f2824,
    hemiIntensity: 0.8,
    rimColor: 0xc07f50,
    rimIntensity: 0.9,
    fillColor: 0xa98e78,
    fillIntensity: 0.42,
    shaftScale: 0,
    dustScale: 0.14,
    dustColor: 0xc79d70,
    dustSize: 0.15,
    dustDrift: 1.6,
    dustRise: -0.8,
    hazeScale: 1.8,
    hazeColor: 0xa67c55,
    stormActivity: 5.5,
    stormFlash: 1.5,
    rain: 1,
    rainWind: 3.2,
    rainSpeed: 28,
    rainColor: 0xffa84a,
    amber: 1,
    sand: 0,
    sandWind: 1,
    sandSpeed: 18,
    wet: 1,
    sunPools: 0,
    groundTint: [0.74, 0.68, 0.64],
    tintColor: 0x2a1a12,
    tintOpacity: 0.11,
  },
  fog: {
    label: '濃霧',
    skyHorizon: [0.7, 0.7, 0.66],
    skyZenith: [0.42, 0.47, 0.5],
    cloudCover: 0.55,
    sunVis: 0.22,
    fogColor: 0xc4c0b4,
    fogRaw: [0.77, 0.75, 0.7],
    fogDensity: 0.022,
    exposure: 0.92,
    keyColor: 0xf1d2a6,
    keyIntensity: 2.0,
    hemiSky: 0xcfd5d8,
    hemiGround: 0x6b6254,
    hemiIntensity: 1.08,
    rimColor: 0x9db4c8,
    rimIntensity: 1.1,
    fillColor: 0xaebdca,
    fillIntensity: 0.42,
    shaftScale: 1.25,
    dustScale: 1.45,
    dustColor: 0xffe8c2,
    dustSize: 0.22,
    dustDrift: 0.7,
    dustRise: 0.2,
    hazeScale: 2.5,
    hazeColor: 0xe0d7c4,
    stormActivity: 0.2,
    stormFlash: 0.85,
    rain: 0,
    rainWind: 0.6,
    rainSpeed: 22,
    rainColor: 0xff9a3c,
    amber: 0.12,
    sand: 0,
    sandWind: 1,
    sandSpeed: 18,
    wet: 0.12,
    sunPools: 0.22,
    groundTint: [0.9, 0.9, 0.87],
    tintColor: 0xd8d4c7,
    tintOpacity: 0.12,
  },
  sand: {
    label: '沙塵暴',
    skyHorizon: [0.62, 0.44, 0.25],
    skyZenith: [0.28, 0.2, 0.12],
    cloudCover: 0.82,
    sunVis: 0.14,
    fogColor: 0xb48a55,
    fogRaw: [0.706, 0.541, 0.333],
    fogDensity: 0.024,
    exposure: 0.88,
    keyColor: 0xf0b56a,
    keyIntensity: 1.9,
    hemiSky: 0xd9b27a,
    hemiGround: 0x6d4a26,
    hemiIntensity: 0.95,
    rimColor: 0xc79a66,
    rimIntensity: 1.0,
    fillColor: 0xc9a273,
    fillIntensity: 0.4,
    shaftScale: 0.22,
    dustScale: 2.3,
    dustColor: 0xffcf8a,
    dustSize: 0.3,
    dustDrift: 6.5,
    dustRise: 0.6,
    hazeScale: 2.7,
    hazeColor: 0xd6a467,
    stormActivity: 0.4,
    stormFlash: 0.9,
    rain: 0,
    rainWind: 1,
    rainSpeed: 22,
    rainColor: 0xff9a3c,
    amber: 0,
    sand: 1,
    sandWind: 1,
    sandSpeed: 19,
    wet: 0,
    sunPools: 0.08,
    groundTint: [0.94, 0.82, 0.66],
    tintColor: 0xb07a3c,
    tintOpacity: 0.2,
  },
};

export const WEATHER_PRESETS = PRESET_DEFS;

const COLOR_KEYS = [
  'skyHorizon',
  'skyZenith',
  'fogRaw',
  'groundTint',
];
const HEX_AS_COLOR_KEYS = [
  'fogColor',
  'keyColor',
  'hemiSky',
  'hemiGround',
  'rimColor',
  'fillColor',
  'dustColor',
  'hazeColor',
  'rainColor',
  'tintColor',
];
const ARRAY_KEYS = ['skyHorizon', 'skyZenith', 'fogRaw', 'groundTint'];

function buildState(def) {
  const s = {};
  for (const [key, value] of Object.entries(def)) {
    if (key === 'label') continue;
    if (ARRAY_KEYS.includes(key)) {
      s[key] = rawColor(value[0], value[1], value[2]);
    } else if (HEX_AS_COLOR_KEYS.includes(key)) {
      s[key] = new THREE.Color(value);
    } else {
      s[key] = value;
    }
  }
  return s;
}

function cloneState(src) {
  const dst = {};
  for (const [key, value] of Object.entries(src)) {
    dst[key] = value && value.isColor ? value.clone() : value;
  }
  return dst;
}

function copyState(dst, src) {
  for (const key of Object.keys(src)) {
    const v = src[key];
    if (v && v.isColor) dst[key].copy(v);
    else dst[key] = v;
  }
}

function lerpState(cur, target, k) {
  for (const key of Object.keys(target)) {
    const t = target[key];
    const c = cur[key];
    if (t && t.isColor) c.lerp(t, k);
    else cur[key] = c + (t - c) * k;
  }
}

/** 雨滴：用 LineSegments + 頂點著色器，在固定體積內循環落下 */
function createRainLayer(scene) {
  const rand = makeRandom(55123);
  const count = 1100;
  const positions = new Float32Array(count * 2 * 3);
  const offsets = new Float32Array(count * 2);
  const seeds = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = range(rand, -40, 40);
    const y = range(rand, 0, 26);
    const z = range(rand, -46, 14);
    const seed = rand();
    for (let k = 0; k < 2; k++) {
      const i3 = (i * 2 + k) * 3;
      positions[i3] = x;
      positions[i3 + 1] = y;
      positions[i3 + 2] = z;
      offsets[i * 2 + k] = k;
      seeds[i * 2 + k] = seed;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 1));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

  const uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uWind: { value: 1 },
    uSpeed: { value: 22 },
    uHeight: { value: 26 },
    uSpan: { value: 80 },
    uColor: { value: new THREE.Color(0xff9a3c) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aOffset;
      attribute float aSeed;
      uniform float uTime;
      uniform float uWind;
      uniform float uSpeed;
      uniform float uHeight;
      uniform float uSpan;
      varying float vAlpha;
      void main() {
        vec3 p = position;
        float speed = uSpeed * (0.74 + aSeed * 0.52);
        float len = 0.85 + aSeed * 1.25;
        float y = len + mod(p.y - uTime * speed, uHeight - len);
        float x = mod(p.x + uTime * uWind * (0.75 + aSeed * 0.5) + uSpan * 0.5, uSpan) - uSpan * 0.5;
        float z = p.z;
        p.y = y - aOffset * len;
        p.x = x + aOffset * (uWind / max(speed, 1.0)) * len;
        p.z = z;
        vAlpha = (0.5 + 0.5 * aSeed) * smoothstep(0.0, 1.2, y) * smoothstep(uHeight, uHeight - 4.0, y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * vAlpha);
      }
    `,
  });

  const mesh = new THREE.LineSegments(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 6;
  scene.add(mesh);
  return { mesh, uniforms };
}

/** 沙塵暴的水平風沙：用 LineSegments + 頂點著色器畫快速橫向掃過的沙線 */
function createSandLayer(scene) {
  const rand = makeRandom(77411);
  const count = 520;
  const positions = new Float32Array(count * 2 * 3);
  const offsets = new Float32Array(count * 2);
  const seeds = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = range(rand, -40, 40);
    const y = range(rand, 0, 12);
    const z = range(rand, -44, 12);
    const seed = rand();
    for (let k = 0; k < 2; k++) {
      const i3 = (i * 2 + k) * 3;
      positions[i3] = x;
      positions[i3 + 1] = y;
      positions[i3 + 2] = z;
      offsets[i * 2 + k] = k;
      seeds[i * 2 + k] = seed;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 1));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

  const uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uSpeed: { value: 18 },
    uWind: { value: 1 },
    uSpan: { value: 80 },
    uHeight: { value: 12 },
    uLength: { value: 3.2 },
    uColor: { value: new THREE.Color(0xd9ae74) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    vertexShader: /* glsl */ `
      attribute float aOffset;
      attribute float aSeed;
      uniform float uTime;
      uniform float uSpeed;
      uniform float uWind;
      uniform float uSpan;
      uniform float uHeight;
      uniform float uLength;
      varying float vAlpha;
      void main() {
        vec3 p = position;
        float speed = uSpeed * (0.7 + aSeed * 0.75);
        float dir = uWind >= 0.0 ? 1.0 : -1.0;
        float x = mod(p.x + uTime * speed * dir + uSpan * 0.5, uSpan) - uSpan * 0.5;
        float baseY = 0.25 + mod(p.y, uHeight);
        float len = uLength * (0.65 + aSeed * 0.85);
        float wobble = sin(uTime * 1.6 + aSeed * 25.0 + position.x * 0.18) * 0.35;
        p.x = x + aOffset * len * dir;
        p.y = baseY + wobble;
        p.z = position.z;
        vAlpha = (0.55 + 0.45 * aSeed) * smoothstep(0.0, 1.5, baseY) * smoothstep(uHeight, uHeight - 3.0, baseY);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * vAlpha);
      }
    `,
  });

  const mesh = new THREE.LineSegments(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 6;
  scene.add(mesh);
  return { mesh, uniforms };
}

export class WeatherSystem {
  /**
   * @param {object} env 由 main.js 傳入的場景元件
   */
  constructor(env) {
    this.env = env;
    this.weatherName = 'clear';
    this.target = buildState(PRESET_DEFS.clear);
    this.state = cloneState(this.target);
    this._tintDirtyKey = '';

    this.rainLayer = createRainLayer(env.scene);
    this.sandLayer = createSandLayer(env.scene);

    this.onChange = null;
    this._apply(0);
  }

  setWeather(name, { instant = false } = {}) {
    const def = PRESET_DEFS[name];
    if (!def) return null;
    this.weatherName = name;
    this.target = buildState(def);
    if (instant) {
      copyState(this.state, this.target);
      this._apply(this.env.time ?? 0);
    }
    this.onChange?.(name, def.label);
    return def;
  }

  update(dt, time) {
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 1.7);
    lerpState(this.state, this.target, k);
    this._apply(time);
  }

  _apply(time) {
    const s = this.state;
    const {
      scene,
      sky,
      ground,
      shafts,
      dust,
      haze,
      storm,
      fog,
      renderer,
      hemi,
      keyLight,
      rimLight,
      coolFill,
      tintEl,
    } = this.env;

    // 天空與霧
    if (sky) {
      sky.uniforms.uHorizon.value.copy(s.skyHorizon);
      sky.uniforms.uZenith.value.copy(s.skyZenith);
      sky.uniforms.uCloudCover.value = s.cloudCover;
      sky.uniforms.uSunVis.value = s.sunVis;
      const flash = storm ? storm.flashLevel ?? 0 : 0;
      sky.uniforms.uFlash.value = flash * 0.78 * s.stormFlash;
    }
    if (fog) {
      fog.color.copy(s.fogColor);
      fog.density = s.fogDensity;
    }
    if (ground) {
      ground.uniforms.uFogColor.value.copy(s.fogRaw);
      ground.uniforms.uWet.value = s.wet;
      ground.uniforms.uAmber.value = s.amber;
      ground.uniforms.uSunPools.value = s.sunPools;
      ground.uniforms.uTint.value.copy(s.groundTint);
    }
    if (renderer) renderer.toneMappingExposure = s.exposure;

    // 燈光
    if (hemi) {
      hemi.color.copy(s.hemiSky);
      hemi.groundColor.copy(s.hemiGround);
      hemi.intensity = s.hemiIntensity;
    }
    if (keyLight) {
      keyLight.color.copy(s.keyColor);
      keyLight.intensity = s.keyIntensity;
    }
    if (rimLight) {
      rimLight.color.copy(s.rimColor);
      rimLight.intensity = s.rimIntensity;
    }
    if (coolFill) {
      coolFill.color.copy(s.fillColor);
      coolFill.intensity = s.fillIntensity;
    }

    // 光束、灰塵、貼地霧
    if (shafts) {
      shafts.opacityScale = s.shaftScale;
      shafts.sunVis = s.sunVis;
      shafts.group.visible = s.shaftScale > 0.01 || s.sunVis > 0.02;
    }
    if (dust) {
      dust.driftMul = s.dustDrift;
      dust.driftY = s.dustRise;
      dust.points.visible = s.dustScale > 0.01;
      dust.points.material.opacity = 0.86 * s.dustScale;
      dust.points.material.size = s.dustSize;
      dust.points.material.color.copy(s.dustColor);
    }
    if (haze) {
      haze.opacityScale = s.hazeScale;
      haze.tint.copy(s.hazeColor);
    }

    // 背景風暴與閃電
    if (storm) {
      storm.activity = s.stormActivity;
      storm.flashScale = s.stormFlash;
      storm.flashLight.intensity = storm.flashLight.intensity; // 由 storm.update 重新計算
    }

    // 雨與風沙粒子
    if (this.rainLayer) {
      const u = this.rainLayer.uniforms;
      u.uTime.value = time;
      u.uOpacity.value = s.rain * 0.92;
      u.uWind.value = s.rainWind;
      u.uSpeed.value = s.rainSpeed;
      u.uColor.value.copy(s.rainColor);
      this.rainLayer.mesh.visible = s.rain > 0.01;
    }
    if (this.sandLayer) {
      const u = this.sandLayer.uniforms;
      u.uTime.value = time;
      u.uOpacity.value = s.sand * 0.55;
      u.uWind.value = s.sandWind;
      u.uSpeed.value = s.sandSpeed;
      this.sandLayer.mesh.visible = s.sand > 0.01;
    }

    // 全畫面天氣色調疊層
    if (tintEl) {
      const c = s.tintColor;
      const r = Math.round(c.r * 255);
      const g = Math.round(c.g * 255);
      const b = Math.round(c.b * 255);
      const op = s.tintOpacity.toFixed(3);
      const key = `${r},${g},${b},${op}`;
      if (key !== this._tintDirtyKey) {
        this._tintDirtyKey = key;
        tintEl.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
        tintEl.style.opacity = op;
      }
    }
  }
}

/** 綁定右上角天氣控制面板 */
export function bindWeatherPanel(weather, root = document.getElementById('weather-panel')) {
  if (!root) return;
  const buttons = Array.from(root.querySelectorAll('[data-weather]'));
  const currentLabel = root.querySelector('#weather-current');
  const toggle = root.querySelector('#weather-toggle');

  const sync = (name, label) => {
    for (const btn of buttons) {
      const active = btn.dataset.weather === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (currentLabel) currentLabel.textContent = label;
  };

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const name = btn.dataset.weather;
      const def = weather.setWeather(name);
      if (def) sync(name, def.label);
      btn.blur();
    });
  }

  if (toggle) {
    const chevron = toggle.querySelector('.wp-chevron');
    toggle.addEventListener('click', () => {
      const collapsed = root.classList.toggle('collapsed');
      toggle.setAttribute('aria-expanded', String(!collapsed));
      if (chevron) chevron.textContent = collapsed ? '+' : '−';
      else toggle.textContent = collapsed ? '+' : '−';
    });
  }

  const initial = weather.weatherName;
  sync(initial, PRESET_DEFS[initial]?.label ?? '晴朗');
}
