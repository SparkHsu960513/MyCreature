/**
 * 以 Web Audio API 即時合成整隻生物的聲音，不載入外部音檔。
 *
 * 聲音分成三層（生物本身沒有常駐底噪）：
 *   1. 生物本體：膠質步伐、體內齒輪、電流細響、冬眠心跳。
 *   2. 行為音效：捕獵、誘捕、冬眠、解體重組、分裂。
 *   3. 空間感：程式生成的 convolution reverb（ impulse response 由程式算出來），
 *      讓聲音聽起來像在空曠的廢墟草原上，而不是貼在耳邊的合成器。
 * 加上一層天氣環境音（僅在按下「聲音：開」之後才有聲音）：
 *   雨聲（螢光橘雨較厚、帶黏稠感）、風沙低鳴（沙塵暴與強風）、
 *   以及每次背景落雷時延遲抵達的雷聲（距離越遠越小、越沉）。
 *
 * 若之後要換成錄音素材，只要保留對外方法（move / hunt / hibernate / attract /
 * pulse / disassemble / split / update / toggle），把內部換成 BufferSource 播放即可。
 */

export class CreatureSound {
  constructor() {
    this.context = null;
    this.enabled = false;

    // 音訊節點
    this.bus = null;
    this.master = null;
    this.compressor = null;
    this.shaper = null;
    this.reverbSend = null;
    this.reverbReturn = null;
    this.convolver = null;

    // 重複使用的緩衝
    this.noiseBuffer = null;

    // 計時器
    this.walkTimer = 0;
    this.heartTimer = 0;

    // 狀態
    this.dormant = false;
    this.attracting = false;

    // 天氣環境音（連續層）：由 main.js 每幀傳入 weather.state
    this.ambience = null;
    this.weatherTarget = { rain: 0, wind: 0, sand: 0, amber: 0 };
    this._curRain = 0;
    this._curWind = 0;
    this._curSand = 0;
    this._curAmber = 0;
    this._ambTimer = 0;
    this._weatherNoise = null;
  }

  async toggle() {
    if (!this.context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return false;
      this.context = new AudioContext();
      this._buildGraph();
    }

    if (this.enabled) {
      this.enabled = false;
      const now = this.context.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0, now, 0.14);
      this.dormant = false;
      this.attracting = false;
      return false;
    }

    await this.context.resume();
    this.enabled = true;
    const now = this.context.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(0.85, now, 0.2);
    return true;
  }

  // ── 音訊鏈 ──────────────────────────────────────────────────────────
  _buildGraph() {
    const ctx = this.context;

    this.bus = ctx.createGain();
    this.bus.gain.value = 1;

    this.master = ctx.createGain();
    this.master.gain.value = 0;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -20;
    this.compressor.knee.value = 18;
    this.compressor.ratio.value = 3.2;
    this.compressor.attack.value = 0.012;
    this.compressor.release.value = 0.26;

    // 很淡的軟飽和：讓低頻與金屬泛音多一點厚度，但不要聽見破音。
    this.shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2048);
    const drive = 1.35;
    const norm = Math.tanh(drive);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * drive) / norm;
    }
    this.shaper.curve = curve;
    this.shaper.oversample = '2x';

    this.bus.connect(this.master);
    this.master.connect(this.compressor);
    this.compressor.connect(this.shaper);
    this.shaper.connect(ctx.destination);

    // 程式生成的殘響：空曠、偏暗、尾音長，負責「空靈」與「遺跡」的空間感。
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this._makeImpulse(3.4, 2.4);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.9;
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.42;
    this.reverbSend.connect(this.convolver);
    this.convolver.connect(this.reverbReturn);
    this.reverbReturn.connect(this.master);

    this.noiseBuffer = this._makeNoise(2.0);
    this._buildAmbience();
  }

  /**
   * 天氣環境音節點圖：全部是循環播放的濾波噪音，由 update() 依天氣參數
   * 平滑調整各層音量；沒有聲音檔。
   */
  _buildAmbience() {
    const ctx = this.context;
    this._weatherNoise = this._makeNoise(4.0);

    const ambience = ctx.createGain();
    ambience.gain.value = 1;
    ambience.connect(this.bus);
    // 一點點空間感，讓環境音像在戶外而不是貼耳
    if (this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = 0.12;
      ambience.connect(send);
      send.connect(this.reverbSend);
    }
    this.ambience = ambience;

    const makeNoiseLoop = (rate = 1) => {
      const src = ctx.createBufferSource();
      src.buffer = this._weatherNoise;
      src.loop = true;
      src.playbackRate.value = rate;
      src.start();
      return src;
    };
    const makeLfo = (freq, depth, param) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      osc.connect(g);
      g.connect(param);
      osc.start();
      return { osc, g };
    };

    // ── 雨聲：高頻雨絲 + 中低頻雨幕 + 黏稠橘雨的低頻「啪嗒」層 ──
    const rainSrc = makeNoiseLoop(1.0);
    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.value = 900;
    rainHp.Q.value = 0.5;
    const rainBp = ctx.createBiquadFilter();
    rainBp.type = 'bandpass';
    rainBp.frequency.value = 3400;
    rainBp.Q.value = 0.55;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(rainHp);
    rainHp.connect(rainBp);
    rainBp.connect(this.rainGain);
    this.rainGain.connect(ambience);
    this._rainLfo = makeLfo(0.19, 0, this.rainGain.gain);

    const rainBodySrc = makeNoiseLoop(0.8);
    const rainBodyLp = ctx.createBiquadFilter();
    rainBodyLp.type = 'lowpass';
    rainBodyLp.frequency.value = 420;
    rainBodyLp.Q.value = 0.7;
    this.rainBodyGain = ctx.createGain();
    this.rainBodyGain.gain.value = 0;
    rainBodySrc.connect(rainBodyLp);
    rainBodyLp.connect(this.rainBodyGain);
    this.rainBodyGain.connect(ambience);
    this._rainBodyLfo = makeLfo(0.31, 0, this.rainBodyGain.gain);

    // 螢光橘雨的黏稠感：較低的帶通噪音，緩慢起伏
    const amberSrc = makeNoiseLoop(0.65);
    const amberBp = ctx.createBiquadFilter();
    amberBp.type = 'bandpass';
    amberBp.frequency.value = 260;
    amberBp.Q.value = 1.6;
    this.amberGain = ctx.createGain();
    this.amberGain.gain.value = 0;
    amberSrc.connect(amberBp);
    amberBp.connect(this.amberGain);
    this.amberGain.connect(ambience);
    this._amberLfo = makeLfo(0.13, 0, this.amberGain.gain);

    // ── 風聲：帶通噪音緩慢擺盪，像陣風在廢墟之間穿過 ──
    const windSrc = makeNoiseLoop(0.9);
    const windBp = ctx.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.frequency.value = 380;
    windBp.Q.value = 1.1;
    const windLp = ctx.createBiquadFilter();
    windLp.type = 'lowpass';
    windLp.frequency.value = 1200;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(windBp);
    windBp.connect(windLp);
    windLp.connect(this.windGain);
    this.windGain.connect(ambience);
    this._windLfo = makeLfo(0.11, 0, this.windGain.gain);
    makeLfo(0.09, 150, windBp.frequency);

    // ── 沙塵暴：高頻沙粒掃過 + 低頻風壓 ──
    const sandSrc = makeNoiseLoop(1.25);
    const sandBp = ctx.createBiquadFilter();
    sandBp.type = 'bandpass';
    sandBp.frequency.value = 2400;
    sandBp.Q.value = 0.75;
    this.sandGain = ctx.createGain();
    this.sandGain.gain.value = 0;
    sandSrc.connect(sandBp);
    sandBp.connect(this.sandGain);
    this.sandGain.connect(ambience);
    this._sandLfo = makeLfo(0.27, 0, this.sandGain.gain);
    makeLfo(0.21, 750, sandBp.frequency);

    const sandLowSrc = makeNoiseLoop(0.55);
    const sandLowLp = ctx.createBiquadFilter();
    sandLowLp.type = 'lowpass';
    sandLowLp.frequency.value = 170;
    sandLowLp.Q.value = 0.9;
    this.sandLowGain = ctx.createGain();
    this.sandLowGain.gain.value = 0;
    sandLowSrc.connect(sandLowLp);
    sandLowLp.connect(this.sandLowGain);
    this.sandLowGain.connect(ambience);
    this._sandLowLfo = makeLfo(0.07, 0, this.sandLowGain.gain);
  }

  /** 由 main.js 每幀傳入 weather.state，記下目標強度。 */
  setWeather(state) {
    if (!state) return;
    const rain = Math.max(0, Math.min(1, state.rain ?? 0));
    const sand = Math.max(0, Math.min(1, state.sand ?? 0));
    const rainWind = Math.max(0, Math.min(1.2, (state.rainWind ?? 0) * 0.28));
    // 雨大時風也跟著強一些，沙塵暴獨立一個大風層
    this.weatherTarget.rain = rain;
    this.weatherTarget.wind = Math.min(1, sand * 1.0 + rain * rainWind);
    this.weatherTarget.sand = sand;
    this.weatherTarget.amber = Math.max(0, Math.min(1, state.amber ?? 0));
  }

  /** 平順更新天氣環境音；每 0.12 秒才寫一次 AudioParam。 */
  _updateAmbience(dt) {
    if (!this.ambience) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 1.6);
    const t = this.weatherTarget;
    this._curRain += (t.rain - this._curRain) * k;
    this._curWind += (t.wind - this._curWind) * k;
    this._curSand += (t.sand - this._curSand) * k;
    this._curAmber += (t.amber - this._curAmber) * k;

    this._ambTimer -= dt;
    if (this._ambTimer > 0) return;
    this._ambTimer = 0.12;

    const ctx = this.context;
    const now = ctx.currentTime;
    const tc = 0.3;
    const setGain = (node, value) => {
      node.gain.cancelScheduledValues(now);
      node.gain.setTargetAtTime(value, now, tc);
    };

    const rainBase = this._curRain * 0.06;
    const rainBodyBase = this._curRain * 0.036;
    const amberBase = this._curRain * this._curAmber * 0.028;
    const windBase = this._curWind * 0.07;
    const sandBase = this._curSand * 0.045;
    const sandLowBase = this._curSand * 0.075;

    setGain(this.rainGain, rainBase);
    setGain(this.rainBodyGain, rainBodyBase);
    setGain(this.amberGain, amberBase);
    setGain(this.windGain, windBase);
    setGain(this.sandGain, sandBase);
    setGain(this.sandLowGain, sandLowBase);

    // 陣風與雨勢的起伏幅度跟著各層音量縮放，沒雨時不會自己響
    setGain(this._rainLfo.g, rainBase * 0.22);
    setGain(this._rainBodyLfo.g, rainBodyBase * 0.3);
    setGain(this._amberLfo.g, amberBase * 0.45);
    setGain(this._windLfo.g, windBase * 0.38);
    setGain(this._sandLfo.g, sandBase * 0.4);
    setGain(this._sandLowLfo.g, sandLowBase * 0.42);
  }

  /**
   * 雷聲：先一聲高頻裂響，接著低頻大鼓般的轟鳴，尾巴再滾兩三波低鳴。
   * 呼叫端傳入 distance（公尺）與 intensity（天氣強度倍率），距離越遠越沉、越小且越晚到。
   */
  thunder({ distance = 30, pan = 0, intensity = 1 } = {}) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const dist = Math.max(0, distance);
    const arrive = Math.min(0.85, dist / 343);
    const atten = 1 / (1 + dist / 42);
    const bright = Math.max(0.15, 1 - dist / 90);
    const vol = Math.max(0.08, intensity * (0.45 + atten * 0.8));
    const start = ctx.currentTime + arrive;

    // 裂響（近雷才有明顯的「喀嚓」）
    this._noiseVoice({
      duration: 0.28 + Math.random() * 0.16,
      volume: 0.15 * vol * bright,
      delay: arrive,
      attack: 0.004,
      filterType: 'bandpass',
      frequency: 1500 + Math.random() * 700,
      endFrequency: 360,
      q: 0.7,
      wet: 0.38,
      pan,
    });
    const snaps = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < snaps; i++) {
      this._noiseVoice({
        duration: 0.012 + Math.random() * 0.03,
        volume: (0.025 + Math.random() * 0.035) * vol * bright,
        delay: arrive + Math.random() * 0.55,
        attack: 0.002,
        filterType: 'highpass',
        frequency: 1700 + Math.random() * 2600,
        q: 0.7,
        wet: 0.4,
        pan: pan + (Math.random() - 0.5) * 0.5,
      });
    }

    // 主轟鳴：低頻噪音從厚變悶
    this._noiseVoice({
      duration: 0.9 + Math.random() * 0.35,
      volume: 0.3 * vol,
      delay: arrive + 0.02,
      attack: 0.025,
      filterType: 'lowpass',
      frequency: 520,
      endFrequency: 140,
      q: 0.6,
      wet: 0.45,
      pan: pan * 0.7,
    });
    this._tone({
      frequency: 78 + Math.random() * 22,
      endFrequency: 30,
      duration: 1.7 + Math.random() * 0.5,
      volume: 0.17 * vol,
      type: 'triangle',
      filter: 130,
      delay: arrive + 0.02,
      attack: 0.02,
      wet: 0.28,
      pan: pan * 0.5,
    });
    this._tone({
      frequency: 48 + Math.random() * 10,
      endFrequency: 24,
      duration: 2.4 + Math.random() * 0.6,
      volume: 0.12 * vol,
      type: 'sine',
      filter: 90,
      delay: arrive + 0.06,
      attack: 0.08,
      wet: 0.25,
    });

    // 滾動的尾巴：兩三波低鳴，時間錯開
    const rolls = 2 + (Math.random() < 0.5 ? 1 : 0);
    for (let i = 0; i < rolls; i++) {
      this._noiseVoice({
        duration: 2.0 + Math.random() * 1.6,
        volume: (0.16 - i * 0.035) * vol,
        delay: arrive + 0.1 + i * (0.42 + Math.random() * 0.35),
        attack: 0.22,
        filterType: 'lowpass',
        frequency: 150 - i * 15,
        endFrequency: 55,
        q: 0.85,
        wet: 0.62,
        pan: pan * 0.6 + (Math.random() - 0.5) * 0.3,
      });
    }
    void start;
    this.lastThunder = { arrive, vol, pan, distance: dist };
  }

  /** 生成殘響用的 impulse response：左右各自獨立的噪音，隨時間變暗、變小。 */
  _makeImpulse(seconds, decay) {
    const ctx = this.context;
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const buffer = ctx.createBuffer(2, length, rate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const fade = Math.min(1, i / (rate * 0.012));
        const noise = Math.random() * 2 - 1;
        // 越到尾巴越低頻，避免殘響聽起來像一片白噪音。
        const k = 0.08 + 0.32 * (1 - t);
        lp += (noise - lp) * k;
        data[i] = lp * Math.pow(1 - t, decay) * fade;
      }
      // 幾個早期反射，讓空間有一點「牆」的存在感。
      const taps = [0.017, 0.031, 0.047, 0.069, 0.094];
      for (let k = 0; k < taps.length; k++) {
        const idx = Math.floor(taps[k] * rate);
        if (idx < length) {
          data[idx] += (Math.random() * 2 - 1) * 0.35 * (1 - k / taps.length);
        }
      }
    }
    return buffer;
  }

  /** 2 秒的循環噪音，所有需要噪音的層都共用這塊緩衝。 */
  _makeNoise(seconds) {
    const ctx = this.context;
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const buffer = ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    const edge = rate * 0.01;
    for (let i = 0; i < length; i++) {
      const fade = Math.min(1, i / edge, (length - 1 - i) / edge);
      data[i] = (Math.random() * 2 - 1) * Math.max(0, fade);
    }
    return buffer;
  }

  /**
   * 把一個聲音接到總線（乾）與殘響送（濕）。
   * wet = 0 代表完全乾；1 代表大量殘響。
   */
  _out(node, { wet = 0.2, pan = 0 } = {}) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;

    let tail = node;
    if (pan && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      tail.connect(panner);
      tail = panner;
    }

    tail.connect(this.bus);

    if (wet > 0 && this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = Math.min(1, wet);
      tail.connect(send);
      send.connect(this.reverbSend);
    }
  }

  // ── 基本音色 ────────────────────────────────────────────────────────
  /** 單一振盪器：可設定的濾波器、包絡、滑音、顫音與立體定位。 */
  _tone({
    frequency = 180,
    endFrequency = frequency,
    duration = 0.5,
    volume = 0.04,
    type = 'sine',
    delay = 0,
    attack = 0.02,
    filter = 1100,
    filterType = 'lowpass',
    filterEnd = null,
    q = 0.8,
    wet = 0.2,
    pan = 0,
    detune = 0,
    vibratoRate = 0,
    vibratoDepth = 0,
  }) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);

    const osc = ctx.createOscillator();
    osc.type = type;
    const f0 = Math.max(20, frequency);
    const f1 = Math.max(20, endFrequency);
    osc.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, start + duration);
    if (detune) osc.detune.value = detune;

    if (vibratoRate > 0) {
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = vibratoRate;
      lfoGain.gain.value = vibratoDepth;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(start);
      lfo.stop(start + duration + 0.08);
    }

    const filterNode = ctx.createBiquadFilter();
    filterNode.type = filterType;
    filterNode.frequency.setValueAtTime(Math.max(20, filter), start);
    if (filterEnd) {
      filterNode.frequency.exponentialRampToValueAtTime(Math.max(20, filterEnd), start + duration);
    }
    filterNode.Q.value = q;

    const gain = ctx.createGain();
    const a = Math.min(attack, duration * 0.5);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + a);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(filterNode);
    filterNode.connect(gain);
    this._out(gain, { wet, pan });

    osc.start(start);
    osc.stop(start + duration + 0.08);
  }

  /** 濾波噪音：摩擦、風、吸氣、落地等「沒有音高」的層。 */
  _noiseVoice({
    duration = 0.2,
    volume = 0.012,
    delay = 0,
    attack = 0.01,
    filterType = 'lowpass',
    frequency = 1000,
    endFrequency = null,
    q = 0.8,
    wet = 0.15,
    pan = 0,
    rate = 1,
  }) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.playbackRate.value = rate;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(20, frequency), start);
    if (endFrequency) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration);
    }
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + Math.min(attack, duration * 0.5));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    source.connect(filter);
    filter.connect(gain);
    this._out(gain, { wet, pan });

    source.start(start);
    source.stop(start + duration + 0.05);
  }

  /** 金屬聲：非整數倍泛音 + 高頻瞬態，用來做齒輪、棘輪、零件碰撞。 */
  _metal({
    base = 900,
    duration = 0.2,
    volume = 0.02,
    delay = 0,
    wet = 0.2,
    pan = 0,
    partials = [1, 2.41, 4.13, 6.77],
  }) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = Math.min(ctx.sampleRate * 0.45, Math.max(180, base * 1.7));
    band.Q.value = 1.1;
    gain.connect(band);
    this._out(band, { wet, pan });

    const maxFreq = ctx.sampleRate * 0.45;
    for (const ratio of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = Math.min(maxFreq, base * ratio * (1 + (Math.random() - 0.5) * 0.02));
      const g = ctx.createGain();
      g.gain.value = 0.55 / partials.length;
      osc.connect(g);
      g.connect(gain);
      osc.start(start);
      osc.stop(start + duration + 0.05);
    }

    // 碰撞的「喀」一聲。
    this._noiseVoice({
      duration: 0.03,
      volume: volume * 0.5,
      delay,
      filterType: 'highpass',
      frequency: 2500,
      wet: wet * 0.5,
      pan,
    });
  }

  /**
   * 水晶 / 冰晶音色：一顆高頻「叮」加上幾顆不規則泛音，
   * 像冰晶凝結或碎裂時的玻璃質聲響。全部即時合成，無外部音檔。
   */
  _crystal({
    base = 1800,
    duration = 0.5,
    volume = 0.014,
    delay = 0,
    wet = 0.5,
    pan = 0,
  } = {}) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);
    const maxFreq = ctx.sampleRate * 0.45;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    // 切掉太低的頻率，只留冰晶般的清亮泛音
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = Math.min(5000, Math.max(320, base * 0.55));
    highpass.Q.value = 0.7;
    gain.connect(highpass);
    this._out(highpass, { wet, pan });

    // 非整數倍泛音（像玻璃／鐘的振動模態），高頻泛音衰減更快
    const partials = [
      [1.0, 0.62],
      [2.05, 0.26],
      [2.76, 0.24],
      [4.07, 0.14],
      [5.4, 0.10],
      [7.06, 0.06],
    ];
    for (const [ratio, level] of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = Math.min(
        maxFreq,
        base * ratio * (1 + (Math.random() - 0.5) * 0.012)
      );
      const g = ctx.createGain();
      g.gain.value = level / partials.length * 2.2;
      osc.connect(g);
      g.connect(gain);
      osc.start(start);
      osc.stop(start + duration + 0.05);
    }

    // 凝結瞬間的細微「嚓」一聲
    this._noiseVoice({
      duration: 0.022,
      volume: volume * 0.5,
      delay,
      attack: 0.002,
      filterType: 'highpass',
      frequency: Math.min(9000, base * 3.2),
      q: 0.7,
      wet: wet * 0.6,
      pan,
    });
  }

  /** 一連串不規則的金屬棘輪，像齒輪咬合或伺服馬達在轉。 */
  _ratchet({
    count = 6,
    interval = 0.05,
    base = 1400,
    volume = 0.01,
    delay = 0,
    wet = 0.15,
    pan = 0,
    spread = 0.4,
  }) {
    for (let i = 0; i < count; i++) {
      this._metal({
        base: base * (0.85 + Math.random() * 0.35),
        duration: 0.04 + Math.random() * 0.06,
        volume: volume * (0.6 + Math.random() * 0.6),
        delay: delay + i * interval * (0.7 + Math.random() * 0.6),
        wet,
        pan: pan + (Math.random() - 0.5) * spread,
      });
    }
  }

  /** 高壓電弧：高頻噪音碎點 + 下滑的尖銳音，尾端補一顆低頻。 */
  _zap({ duration = 0.3, volume = 0.05, delay = 0, wet = 0.2, pan = 0 }) {
    this._tone({
      frequency: 2400,
      endFrequency: 180,
      duration: duration * 1.1,
      volume: volume * 0.5,
      type: 'sawtooth',
      filter: 3200,
      filterEnd: 600,
      attack: 0.004,
      delay,
      wet,
      pan,
    });
    this._tone({
      frequency: 120,
      endFrequency: 45,
      duration: 0.35,
      volume: volume * 0.9,
      type: 'triangle',
      filter: 220,
      delay,
      wet: wet * 0.5,
      pan,
    });

    const sparks = 7 + Math.floor(Math.random() * 5);
    for (let i = 0; i < sparks; i++) {
      this._noiseVoice({
        duration: 0.015 + Math.random() * 0.05,
        volume: volume * (0.25 + Math.random() * 0.5),
        delay: delay + Math.random() * duration,
        filterType: 'highpass',
        frequency: 1800 + Math.random() * 4000,
        wet: wet * 0.4,
        pan: pan + (Math.random() - 0.5) * 0.5,
      });
    }
  }

  /** 很短的電流細響，藏在步伐與待機裡。 */
  _electricTick(volume = 0.008, pan = 0) {
    this._noiseVoice({
      duration: 0.03,
      volume,
      filterType: 'highpass',
      frequency: 2800,
      wet: 0.1,
      pan,
    });
    this._tone({
      frequency: 2600 + Math.random() * 1800,
      endFrequency: 1400,
      duration: 0.04,
      volume: volume * 0.6,
      type: 'sine',
      wet: 0.1,
      pan,
    });
  }

  /**
   * 生物的叫聲：用鋸齒波 + 共振峰濾波器（formant）做出「喉嚨」，
   * 再加一點破音、顫音與氣音。這是整體「詭譎、侏儸紀」感的主要來源。
   */
  _formant({
    f0 = 300,
    f0Mid = null,
    f0End = 260,
    duration = 1.1,
    volume = 0.04,
    delay = 0,
    formants = [[720, 1.0], [1250, 0.65], [2650, 0.35]],
    vibratoRate = 5.6,
    vibratoDepth = 16,
    breath = 0.25,
    wet = 0.55,
    pan = 0,
    type = 'sawtooth',
    attack = 0.06,
  }) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(volume, start + Math.min(attack, duration * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    this._out(env, { wet, pan });

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(30, f0), start);
    const mid = f0Mid ?? Math.max(f0, f0End) * 1.25;
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, mid), start + duration * 0.35);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, f0End), start + duration);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = vibratoRate;
    lfoGain.gain.value = vibratoDepth;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    lfo.start(start);
    lfo.stop(start + duration + 0.1);

    // 一點點破音，讓它像生物而不是乾淨的合成器。
    const shaper = ctx.createWaveShaper();
    const n = 512;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2.4) / Math.tanh(2.4);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    osc.connect(shaper);

    for (const [freq, amp] of formants) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = Math.min(ctx.sampleRate * 0.45, freq);
      bp.Q.value = 7 + Math.random() * 2;
      const g = ctx.createGain();
      g.gain.value = amp;
      shaper.connect(bp);
      bp.connect(g);
      g.connect(env);
    }

    if (breath > 0) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = formants[1] ? formants[1][0] : 1200;
      bp.Q.value = 2.2;
      const g = ctx.createGain();
      g.gain.value = breath;
      src.connect(bp);
      bp.connect(g);
      g.connect(env);
      src.start(start);
      src.stop(start + duration + 0.05);
    }

    osc.start(start);
    osc.stop(start + duration + 0.06);
  }

  /**
   * 空靈和聲：多個微微走音的正弦／三角波，慢起慢收，
   * 加上高八度的 shimmer。用於誘捕、吸收與環境共鳴。
   */
  _choir({
    notes = [220, 277.18, 330],
    duration = 2.2,
    volume = 0.025,
    delay = 0,
    wet = 0.65,
    pan = 0,
    attack = 0.35,
  }) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(volume, start + attack);
    env.gain.setValueAtTime(volume, start + duration * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    this._out(env, { wet, pan });

    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 1900;
    low.Q.value = 0.5;
    low.connect(env);

    for (const note of notes) {
      for (const detune of [-7, 6]) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = note;
        osc.detune.value = detune;

        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.value = 0.15 + Math.random() * 0.2;
        lfoGain.gain.value = 1.5 + Math.random() * 1.5;
        lfo.connect(lfoGain);
        lfoGain.connect(osc.detune);
        lfo.start(start);
        lfo.stop(start + duration + 0.1);

        const g = ctx.createGain();
        g.gain.value = 0.16;
        osc.connect(g);
        g.connect(low);
        osc.start(start);
        osc.stop(start + duration + 0.1);
      }
    }

    // 高頻 shimmer：讓和聲有「空氣」而不是一整塊糊掉的和弦。
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i % notes.length] * 4 * (1 + Math.random() * 0.003);
      const g = ctx.createGain();
      g.gain.value = 0.03;
      osc.connect(g);
      g.connect(env);
      osc.start(start + Math.random() * 0.3);
      osc.stop(start + duration);
    }
  }

  _heartbeat() {
    const pan = (Math.random() - 0.5) * 0.2;
    this._tone({
      frequency: 62,
      endFrequency: 44,
      duration: 0.24,
      volume: 0.05,
      type: 'sine',
      filter: 180,
      wet: 0.1,
      pan,
    });
    this._tone({
      frequency: 58,
      endFrequency: 40,
      duration: 0.2,
      volume: 0.035,
      type: 'sine',
      delay: 0.18,
      filter: 160,
      wet: 0.1,
      pan,
    });
    this._metal({ base: 780, duration: 0.08, volume: 0.006, delay: 0.05, wet: 0.1, pan });
  }

  // ── 每幀更新 ────────────────────────────────────────────────────────
  update(dt) {
    if (!this.enabled) return;
    this._updateAmbience(dt);

    // 冬眠時的心跳：慢、低、帶一點金屬瓣膜聲；
    // 每次心跳之間再補一顆很高、很輕的冰晶凝結聲，讓冬眠維持「結冰」的聽覺。
    if (this.dormant) {
      this.heartTimer -= dt;
      if (this.heartTimer <= 0) {
        this.heartTimer = 2.4 + Math.random() * 0.6;
        this._heartbeat();
        this._crystal({
          base: 2200 + Math.random() * 2400,
          duration: 0.28 + Math.random() * 0.42,
          volume: 0.003 + Math.random() * 0.0028,
          delay: 0.25 + Math.random() * 0.6,
          wet: 0.68,
          pan: (Math.random() - 0.5) * 1.2,
        });
        if (Math.random() < 0.45) {
          this._noiseVoice({
            duration: 0.16,
            volume: 0.0045,
            attack: 0.01,
            filterType: 'highpass',
            frequency: 4200,
            q: 0.8,
            delay: 0.35 + Math.random() * 0.5,
            wet: 0.5,
            pan: (Math.random() - 0.5) * 0.9,
          });
        }
      }
    }
  }

  // ── 生物動作 ────────────────────────────────────────────────────────
  move(dt, speed) {
    if (!this.enabled || speed < 0.25) return;
    this.walkTimer -= dt;
    if (this.walkTimer > 0) return;
    this.walkTimer = 0.46 + Math.random() * 0.16;

    const pan = (Math.random() - 0.5) * 0.35;

    // 膠質落步：厚低音 + 濕黏噪音。
    this._tone({
      frequency: 78,
      endFrequency: 54,
      duration: 0.28,
      volume: 0.07,
      type: 'triangle',
      filter: 240,
      wet: 0.12,
      pan,
    });
    this._tone({
      frequency: 112,
      endFrequency: 82,
      duration: 0.23,
      volume: 0.034,
      type: 'sine',
      delay: 0.015,
      filter: 330,
      wet: 0.14,
      pan,
    });
    this._noiseVoice({
      duration: 0.16,
      volume: 0.011,
      attack: 0.005,
      filterType: 'bandpass',
      frequency: 700,
      endFrequency: 300,
      q: 2.2,
      wet: 0.12,
      pan,
    });

    // 體內的齒輪與電流細節，只留一點點在尾端。
    this._metal({
      base: 1400 + Math.random() * 600,
      duration: 0.09,
      volume: 0.005 + Math.random() * 0.003,
      delay: 0.045,
      wet: 0.12,
      pan: pan * 0.6,
    });
    if (Math.random() < 0.45) {
      this._electricTick(0.004, pan * 0.8);
    }
  }

  /** 捕獵狀態機的聲音：每個 phase 一組有前後層次的音效。 */
  hunt(phase) {
    if (!this.enabled) return;

    if (phase === 'attract') {
      // 空靈誘引：慢起的和聲 + 上升泛音 + 反向吸氣噪音。
      this._choir({
        notes: [220, 277.18, 329.63, 440],
        duration: 2.6,
        volume: 0.024,
        wet: 0.7,
        attack: 0.5,
      });
      this._tone({
        frequency: 240,
        endFrequency: 392,
        duration: 1.7,
        volume: 0.04,
        type: 'sine',
        filter: 1500,
        wet: 0.6,
      });
      this._tone({
        frequency: 360,
        endFrequency: 587,
        duration: 1.9,
        volume: 0.022,
        type: 'sine',
        delay: 0.15,
        filter: 2000,
        wet: 0.65,
      });
      this._noiseVoice({
        duration: 1.9,
        volume: 0.008,
        attack: 1.2,
        filterType: 'bandpass',
        frequency: 800,
        endFrequency: 2400,
        q: 2.6,
        wet: 0.8,
      });
      this._metal({ base: 1600, duration: 0.3, volume: 0.006, delay: 0.8, wet: 0.6, pan: 0.2 });
    } else if (phase === 'drag') {
      // 牽引：低沉張力 + 齒輪摩擦 + 金屬棘輪。
      this._tone({
        frequency: 112,
        endFrequency: 62,
        duration: 1.5,
        volume: 0.075,
        type: 'triangle',
        filter: 340,
        wet: 0.2,
      });
      this._tone({
        frequency: 168,
        endFrequency: 104,
        duration: 1.3,
        volume: 0.038,
        type: 'sine',
        delay: 0.05,
        filter: 520,
        wet: 0.25,
      });
      this._noiseVoice({
        duration: 1.3,
        volume: 0.012,
        attack: 0.15,
        filterType: 'bandpass',
        frequency: 900,
        endFrequency: 380,
        q: 1.4,
        wet: 0.3,
      });
      this._ratchet({
        count: 10,
        interval: 0.11,
        base: 1100,
        volume: 0.008,
        delay: 0.1,
        wet: 0.3,
        pan: -0.15,
        spread: 0.5,
      });
      this._tone({
        frequency: 700,
        endFrequency: 420,
        duration: 1.0,
        volume: 0.008,
        type: 'sawtooth',
        filter: 1400,
        wet: 0.3,
        pan: 0.2,
      });
    } else if (phase === 'compress') {
      // 壓縮：低頻收緊 + 伺服馬達升頻 + 加速的棘輪。
      this._tone({
        frequency: 92,
        endFrequency: 44,
        duration: 0.7,
        volume: 0.1,
        type: 'triangle',
        filter: 260,
        wet: 0.15,
      });
      this._tone({
        frequency: 220,
        endFrequency: 880,
        duration: 0.55,
        volume: 0.028,
        type: 'sawtooth',
        filter: 1800,
        wet: 0.3,
        pan: 0.1,
      });
      this._ratchet({
        count: 8,
        interval: 0.055,
        base: 1600,
        volume: 0.012,
        wet: 0.25,
        spread: 0.4,
      });
      this._noiseVoice({
        duration: 0.55,
        volume: 0.016,
        attack: 0.2,
        filterType: 'bandpass',
        frequency: 500,
        endFrequency: 1200,
        q: 2.0,
        wet: 0.25,
      });
    } else if (phase === 'shock') {
      // 電擊命中：電弧 + 低頻爆擊 + 金屬炸裂 + 被電到的尖叫。
      this._zap({ duration: 0.34, volume: 0.075, wet: 0.3 });
      this._tone({
        frequency: 130,
        endFrequency: 38,
        duration: 0.7,
        volume: 0.12,
        type: 'triangle',
        filter: 220,
        wet: 0.2,
      });
      this._metal({ base: 220, duration: 0.7, volume: 0.03, wet: 0.35, pan: -0.2 });
      this._metal({ base: 1500, duration: 0.3, volume: 0.016, delay: 0.02, wet: 0.4, pan: 0.25 });
      this._formant({
        f0: 300,
        f0Mid: 980,
        f0End: 240,
        duration: 0.75,
        volume: 0.045,
        formants: [[850, 1], [1500, 0.7], [2900, 0.45]],
        vibratoRate: 9,
        vibratoDepth: 30,
        breath: 0.3,
        wet: 0.5,
        pan: 0.2,
        attack: 0.03,
      });
    } else if (phase === 'absorb') {
      // 吸食：向上收束的低頻 + 把空氣吸進去的噪音 + 空靈和聲。
      this._tone({
        frequency: 180,
        endFrequency: 300,
        duration: 0.85,
        volume: 0.05,
        type: 'triangle',
        filter: 500,
        wet: 0.25,
      });
      this._noiseVoice({
        duration: 0.9,
        volume: 0.02,
        attack: 0.1,
        filterType: 'lowpass',
        frequency: 1400,
        endFrequency: 200,
        q: 1.2,
        wet: 0.25,
      });
      this._choir({
        notes: [146.83, 220, 293.66],
        duration: 1.2,
        volume: 0.012,
        wet: 0.7,
        attack: 0.1,
      });
      this._metal({ base: 900, duration: 0.2, volume: 0.006, delay: 0.2, wet: 0.3 });
    } else if (phase === 'recover') {
      // 回神：下降的柔音與慢慢散去的氣音。
      this._tone({
        frequency: 330,
        endFrequency: 262,
        duration: 1.1,
        volume: 0.018,
        type: 'sine',
        filter: 1200,
        wet: 0.6,
      });
      this._noiseVoice({
        duration: 1.0,
        volume: 0.006,
        attack: 0.2,
        filterType: 'bandpass',
        frequency: 1200,
        endFrequency: 600,
        q: 1.5,
        wet: 0.6,
      });
    }
  }

  /** 冬眠：enter 是收緊下沉，exit 是撐開甦醒。 */
  hibernate(mode) {
    if (!this.enabled) return;

    if (mode === 'enter') {
      this.dormant = true;
      this.heartTimer = 1.6;

      // 身體沉入地底：只剩一層很輕的低頻下沉，不再壓過結冰聲。
      this._tone({
        frequency: 118,
        endFrequency: 42,
        duration: 1.7,
        volume: 0.05,
        type: 'triangle',
        filter: 220,
        wet: 0.22,
      });
      this._tone({
        frequency: 210,
        endFrequency: 70,
        duration: 1.4,
        volume: 0.018,
        type: 'sine',
        delay: 0.08,
        filter: 360,
        wet: 0.35,
      });

      // 結冰主音：一顆顆往上爬升的水晶鐘音（C6→E6→G6→C7→E7），
      // 像水分子一層一層凍成晶格，越往後越亮、越細。
      const crystalNotes = [1046.5, 1318.51, 1567.98, 2093.0, 2637.02];
      for (let i = 0; i < crystalNotes.length; i++) {
        const f = crystalNotes[i];
        this._crystal({
          base: f,
          duration: 1.25 + i * 0.14,
          volume: 0.017 * (1 - i * 0.1),
          delay: 0.06 + i * 0.11,
          wet: 0.58,
          pan: i % 2 === 0 ? -0.28 : 0.28,
        });
        this._crystal({
          base: f * 1.5,
          duration: 0.9 + i * 0.1,
          volume: 0.008 * (1 - i * 0.1),
          delay: 0.12 + i * 0.11,
          wet: 0.65,
          pan: i % 2 === 0 ? 0.3 : -0.3,
        });
      }

      // 冰霜沿著表面蔓延：高頻噪音由中往高掃，像結霜的細沙聲。
      this._noiseVoice({
        duration: 1.8,
        volume: 0.019,
        attack: 0.55,
        filterType: 'bandpass',
        frequency: 2200,
        endFrequency: 6800,
        q: 1.4,
        wet: 0.5,
      });
      this._noiseVoice({
        duration: 0.65,
        volume: 0.011,
        attack: 0.02,
        filterType: 'highpass',
        frequency: 5200,
        q: 0.8,
        wet: 0.4,
        pan: 0.1,
      });

      // 一連串細小的冰晶凝結「叮、叮」聲，節奏不規則才像自然結冰。
      for (let i = 0; i < 13; i++) {
        const base = 2400 + Math.random() * 3400;
        this._crystal({
          base,
          duration: 0.16 + Math.random() * 0.32,
          volume: 0.0042 + Math.random() * 0.0042,
          delay: 0.16 + i * 0.115 + Math.random() * 0.07,
          wet: 0.55,
          pan: (Math.random() - 0.5) * 1.2,
        });
      }

      // 完全凍結時，一顆較厚的冰層共鳴，當作收尾。
      this._crystal({
        base: 523.25,
        duration: 2.0,
        volume: 0.014,
        delay: 1.05,
        wet: 0.72,
        pan: 0,
      });
      this._tone({
        frequency: 60,
        endFrequency: 48,
        duration: 1.9,
        volume: 0.035,
        type: 'sine',
        filter: 200,
        delay: 0.4,
        wet: 0.3,
      });
    } else if (mode === 'exit') {
      this.dormant = false;

      // 甦醒：冰殼先出現裂紋，再嘩地碎開，最後吐出一口氣。
      this._noiseVoice({
        duration: 0.28,
        volume: 0.022,
        attack: 0.004,
        filterType: 'highpass',
        frequency: 3200,
        q: 0.9,
        wet: 0.4,
      });
      const shards = [2637.02, 2093.0, 1760.0, 1318.51, 987.77, 783.99];
      for (let i = 0; i < shards.length; i++) {
        this._crystal({
          base: shards[i],
          duration: 0.55 + i * 0.08,
          volume: 0.013 * (1 - i * 0.08),
          delay: 0.02 + i * 0.055,
          wet: 0.55,
          pan: i % 2 === 0 ? 0.3 : -0.3,
        });
      }
      for (let i = 0; i < 8; i++) {
        this._crystal({
          base: 1800 + Math.random() * 3200,
          duration: 0.1 + Math.random() * 0.22,
          volume: 0.0045 + Math.random() * 0.004,
          delay: 0.05 + i * 0.045 + Math.random() * 0.03,
          wet: 0.45,
          pan: (Math.random() - 0.5) * 1.4,
        });
      }
      this._tone({
        frequency: 46,
        endFrequency: 108,
        duration: 1.3,
        volume: 0.055,
        type: 'triangle',
        filter: 300,
        wet: 0.2,
      });
      this._tone({
        frequency: 88,
        endFrequency: 196,
        duration: 1.1,
        volume: 0.022,
        type: 'sine',
        delay: 0.1,
        filter: 500,
        wet: 0.3,
      });
      this._noiseVoice({
        duration: 1.0,
        volume: 0.014,
        attack: 0.12,
        filterType: 'bandpass',
        frequency: 900,
        endFrequency: 500,
        q: 1.0,
        wet: 0.45,
      });
      this._formant({
        f0: 180,
        f0Mid: 250,
        f0End: 140,
        duration: 0.75,
        volume: 0.016,
        formants: [[500, 1], [900, 0.6], [1800, 0.3]],
        vibratoRate: 4,
        vibratoDepth: 8,
        breath: 0.5,
        wet: 0.7,
        attack: 0.08,
      });
    }
  }

  /** 發波誘捕：enter 是綻放，exit 是收束。 */
  attract(mode) {
    if (!this.enabled) return;

    if (mode === 'enter') {
      this.attracting = true;
      this.dormant = false;
      this._choir({
        notes: [261.63, 329.63, 392, 523.25],
        duration: 2.0,
        volume: 0.02,
        wet: 0.75,
        attack: 0.25,
      });
      this._tone({
        frequency: 520,
        endFrequency: 780,
        duration: 1.0,
        volume: 0.02,
        type: 'sine',
        filter: 2200,
        wet: 0.7,
      });
      this._metal({ base: 1800, duration: 0.25, volume: 0.006, delay: 0.3, wet: 0.6, pan: 0.25 });
    } else if (mode === 'exit') {
      this.attracting = false;
      this._tone({
        frequency: 392,
        endFrequency: 196,
        duration: 1.0,
        volume: 0.018,
        type: 'sine',
        filter: 1400,
        wet: 0.7,
      });
      this._noiseVoice({
        duration: 0.8,
        volume: 0.006,
        attack: 0.1,
        filterType: 'bandpass',
        frequency: 1800,
        endFrequency: 700,
        q: 2,
        wet: 0.7,
      });
    }
  }

  /** 每組共振波甩出去時的空靈泛音。 */
  pulse() {
    if (!this.enabled) return;
    this._choir({
      notes: [220, 277.18, 330],
      duration: 1.2,
      volume: 0.014,
      wet: 0.7,
      attack: 0.08,
    });
    this._tone({
      frequency: 330,
      endFrequency: 455,
      duration: 0.9,
      volume: 0.03,
      type: 'sine',
      filter: 1450,
      wet: 0.55,
    });
    this._tone({
      frequency: 165,
      endFrequency: 220,
      duration: 0.5,
      volume: 0.02,
      type: 'triangle',
      filter: 400,
      wet: 0.25,
    });
    this._metal({ base: 1200, duration: 0.18, volume: 0.005, delay: 0.05, wet: 0.4, pan: -0.2 });
  }

  /** 解體重組：windup 蓄壓、burst 炸開、gather 吸回、reform 落地成形。 */
  disassemble(mode) {
    if (!this.enabled) return;

    if (mode === 'windup') {
      this._tone({
        frequency: 140,
        endFrequency: 900,
        duration: 0.5,
        volume: 0.03,
        type: 'sawtooth',
        filter: 1800,
        wet: 0.2,
      });
      this._ratchet({ count: 5, interval: 0.08, base: 1800, volume: 0.008, wet: 0.15 });
    } else if (mode === 'burst') {
      this._tone({
        frequency: 160,
        endFrequency: 42,
        duration: 0.5,
        volume: 0.11,
        type: 'triangle',
        filter: 260,
        wet: 0.2,
      });
      this._noiseVoice({
        duration: 0.5,
        volume: 0.03,
        filterType: 'lowpass',
        frequency: 2200,
        endFrequency: 300,
        wet: 0.2,
      });
      for (let i = 0; i < 7; i++) {
        this._metal({
          base: 500 + Math.random() * 1800,
          duration: 0.25 + Math.random() * 0.4,
          volume: 0.008 + Math.random() * 0.008,
          delay: Math.random() * 0.35,
          wet: 0.4,
          pan: (Math.random() - 0.5) * 1.4,
        });
      }
      this._zap({ duration: 0.15, volume: 0.03, wet: 0.2 });
    } else if (mode === 'gather') {
      // 磁流體吸聚：反向掃頻噪音 + 一路往上收的音高。
      this._noiseVoice({
        duration: 1.0,
        volume: 0.02,
        attack: 0.6,
        filterType: 'bandpass',
        frequency: 500,
        endFrequency: 2600,
        q: 2.4,
        wet: 0.3,
      });
      this._tone({
        frequency: 90,
        endFrequency: 300,
        duration: 1.0,
        volume: 0.03,
        type: 'sine',
        filter: 600,
        wet: 0.3,
      });
      this._ratchet({
        count: 8,
        interval: 0.07,
        base: 1500,
        volume: 0.006,
        delay: 0.15,
        wet: 0.3,
        spread: 0.9,
      });
      this._metal({ base: 220, duration: 0.6, volume: 0.014, delay: 0.9, wet: 0.4 });
    } else if (mode === 'reform') {
      this._tone({
        frequency: 90,
        endFrequency: 58,
        duration: 0.45,
        volume: 0.05,
        type: 'sine',
        filter: 220,
        wet: 0.2,
      });
      this._noiseVoice({
        duration: 0.4,
        volume: 0.012,
        filterType: 'bandpass',
        frequency: 700,
        endFrequency: 350,
        q: 2,
        wet: 0.2,
      });
    }
  }

  /**
   * 繁殖儀式音效（三階段，於 creature.js 切換階段時呼叫）。
   *   start   —— 零件被磁力吸過來：上升吸氣、金屬鏗鏘、神秘和聲
   *   channel —— 注入能量：能量嗡鳴持續攀升、電流、水晶升階琶音
   *   birth   —— 新個體誕生：閃光爆音、明亮和弦、水晶鐘音、膠質「啵」
   */
  reproduce(phase) {
    if (!this.enabled) return;

    if (phase === 'start') {
      // 低頻往上收：像打開一個吸力場
      this._tone({
        frequency: 52,
        endFrequency: 118,
        duration: 1.15,
        volume: 0.05,
        type: 'sine',
        filter: 240,
        wet: 0.28,
      });
      this._tone({
        frequency: 104,
        endFrequency: 233,
        duration: 1.15,
        volume: 0.022,
        type: 'triangle',
        filter: 520,
        wet: 0.4,
      });
      // 反向吸氣：帶通噪音由低往高掃
      this._noiseVoice({
        duration: 1.15,
        volume: 0.022,
        attack: 0.85,
        filterType: 'bandpass',
        frequency: 300,
        endFrequency: 2600,
        q: 1.8,
        wet: 0.42,
      });
      // 法師儀式感的神祕和聲（D 小調開放音）
      this._choir({
        notes: [196.0, 293.66, 392.0],
        duration: 2.9,
        volume: 0.017,
        wet: 0.82,
        attack: 0.7,
      });
      // 零件被吸動的金屬聲：由低到高、左右分散
      this._ratchet({
        count: 9,
        interval: 0.085,
        base: 1250,
        volume: 0.0065,
        delay: 0.06,
        wet: 0.45,
        spread: 1.2,
      });
      for (let i = 0; i < 7; i++) {
        this._metal({
          base: 620 + i * 150 + Math.random() * 220,
          duration: 0.22 + Math.random() * 0.26,
          volume: 0.006 + Math.random() * 0.005,
          delay: 0.08 + i * 0.13 + Math.random() * 0.05,
          wet: 0.5,
          pan: (Math.random() - 0.5) * 1.5,
        });
      }
      // 幾顆細小的魔力結晶亮點
      const sparkles = [659.25, 783.99, 987.77, 1174.66];
      for (let i = 0; i < sparkles.length; i++) {
        this._crystal({
          base: sparkles[i],
          duration: 0.45 + i * 0.08,
          volume: 0.0045,
          delay: 0.22 + i * 0.21,
          wet: 0.7,
          pan: i % 2 ? 0.4 : -0.4,
        });
      }
    } else if (phase === 'channel') {
      // 能量嗡鳴持續往上爬：兩個微微走音、帶顫音的低音層
      this._tone({
        frequency: 98,
        endFrequency: 196,
        duration: 1.5,
        volume: 0.042,
        type: 'sawtooth',
        filter: 360,
        filterEnd: 1900,
        q: 2.2,
        attack: 0.2,
        vibratoRate: 6.2,
        vibratoDepth: 5.5,
        wet: 0.4,
      });
      this._tone({
        frequency: 147,
        endFrequency: 294,
        duration: 1.48,
        volume: 0.026,
        type: 'triangle',
        filter: 520,
        filterEnd: 2400,
        q: 1.6,
        attack: 0.26,
        vibratoRate: 7.4,
        vibratoDepth: 8,
        wet: 0.5,
        pan: 0.15,
      });
      // 高頻共振：能量越充滿越亮
      this._tone({
        frequency: 392,
        endFrequency: 784,
        duration: 1.45,
        volume: 0.016,
        type: 'sine',
        filter: 1600,
        filterEnd: 4200,
        attack: 0.32,
        vibratoRate: 11,
        vibratoDepth: 9,
        wet: 0.55,
        pan: -0.18,
      });
      // 光束氣流噪音往上掃
      this._noiseVoice({
        duration: 1.45,
        volume: 0.021,
        attack: 0.3,
        filterType: 'bandpass',
        frequency: 700,
        endFrequency: 4600,
        q: 2.2,
        wet: 0.42,
      });
      // 施法者式大和弦（C 大三和弦開放）
      this._choir({
        notes: [261.63, 392.0, 523.25, 659.25],
        duration: 2.4,
        volume: 0.023,
        wet: 0.86,
        attack: 0.42,
      });
      // 充能電流：越磨越亮
      const zapDelays = [0.18, 0.62, 1.02];
      for (let i = 0; i < zapDelays.length; i++) {
        this._zap({
          duration: 0.2 + i * 0.04,
          volume: 0.022 + i * 0.006,
          delay: zapDelays[i],
          wet: 0.32,
          pan: i % 2 === 0 ? -0.35 : 0.35,
        });
      }
      this._ratchet({
        count: 12,
        interval: 0.055,
        base: 1800,
        volume: 0.0055,
        delay: 0.08,
        wet: 0.45,
        spread: 0.9,
      });
      // 水晶升階琶音：呼應冬眠的冰晶音色，能量一階一階注滿
      const crystals = [1046.5, 1318.51, 1567.98, 2093.0, 2637.02, 3135.96];
      for (let i = 0; i < crystals.length; i++) {
        this._crystal({
          base: crystals[i],
          duration: 0.55 + i * 0.08,
          volume: 0.0065 + i * 0.0008,
          delay: 0.08 + i * 0.135,
          wet: 0.62,
          pan: i % 2 === 0 ? 0.32 : -0.32,
        });
      }
      // 兩下低沉的心跳式推力
      this._tone({
        frequency: 72,
        endFrequency: 52,
        duration: 0.32,
        volume: 0.04,
        type: 'sine',
        filter: 200,
        wet: 0.2,
      });
      this._tone({
        frequency: 76,
        endFrequency: 54,
        duration: 0.32,
        volume: 0.036,
        type: 'sine',
        filter: 200,
        delay: 0.72,
        wet: 0.2,
      });
    } else if (phase === 'birth') {
      // 誕生閃光：高頻爆音 + 低頻落地
      this._noiseVoice({
        duration: 0.55,
        volume: 0.03,
        attack: 0.004,
        filterType: 'bandpass',
        frequency: 3600,
        endFrequency: 600,
        q: 0.9,
        wet: 0.5,
      });
      this._tone({
        frequency: 164,
        endFrequency: 42,
        duration: 0.95,
        volume: 0.085,
        type: 'triangle',
        filter: 260,
        wet: 0.3,
      });
      this._zap({ duration: 0.22, volume: 0.032, wet: 0.35 });
      // 明亮的大調和聲（G 大調感）
      this._choir({
        notes: [392.0, 523.25, 659.25, 783.99],
        duration: 2.5,
        volume: 0.025,
        wet: 0.88,
        attack: 0.05,
      });
      // 水晶鐘音和弦：新生命誕生的光澤
      const chime = [1046.5, 1318.51, 1567.98, 2093.0];
      for (let i = 0; i < chime.length; i++) {
        this._crystal({
          base: chime[i],
          duration: 1.35 + i * 0.16,
          volume: 0.016 - i * 0.0015,
          delay: i * 0.055,
          wet: 0.68,
          pan: i % 2 === 0 ? -0.25 : 0.25,
        });
      }
      for (let i = 0; i < 9; i++) {
        this._crystal({
          base: 1800 + Math.random() * 2600,
          duration: 0.25 + Math.random() * 0.45,
          volume: 0.004 + Math.random() * 0.004,
          delay: 0.08 + Math.random() * 0.7,
          wet: 0.6,
          pan: (Math.random() - 0.5) * 1.3,
        });
      }
      // 新個體膠質「啵」一聲
      this._tone({
        frequency: 220,
        endFrequency: 430,
        duration: 0.24,
        volume: 0.032,
        type: 'sine',
        filter: 700,
        attack: 0.015,
        wet: 0.3,
      });
      this._tone({
        frequency: 420,
        endFrequency: 290,
        duration: 0.28,
        volume: 0.02,
        type: 'sine',
        delay: 0.1,
        filter: 800,
        wet: 0.32,
        pan: 0.1,
      });
      this._noiseVoice({
        duration: 1.0,
        volume: 0.011,
        attack: 0.06,
        filterType: 'highpass',
        frequency: 4800,
        wet: 0.45,
      });
    }
  }

  /**
   * 第四面牆互動（撲鏡頭）音效：
   *   notice  —— 急速爬近的金屬腳步 + 上升低吼
   *   leap    —— 撲躍破風 + 高頻尖嘯
   *   slam    —— 整隻撞上鏡頭：低頻撞擊 + 黏液啪嘰 + 金屬鏗
   *   chomp   —— 咬一口：濕黏嚼碎 + 牙關金屬碰撞（index 0..3 音高略不同）
   *   retreat —— 往後彈開的破風
   *   land    —— 落地的濕悶撞擊
   */
  ambush(phase, index = 0) {
    if (!this.enabled) return;

    if (phase === 'notice') {
      this._ratchet({
        count: 12,
        interval: 0.032,
        base: 2200,
        volume: 0.011,
        wet: 0.18,
        spread: 0.9,
      });
      this._tone({
        frequency: 48,
        endFrequency: 150,
        duration: 0.48,
        volume: 0.06,
        type: 'sawtooth',
        filter: 260,
        filterEnd: 700,
        attack: 0.12,
        wet: 0.22,
        vibratoRate: 17,
        vibratoDepth: 8,
      });
      this._noiseVoice({
        duration: 0.48,
        volume: 0.03,
        attack: 0.25,
        filterType: 'bandpass',
        frequency: 420,
        endFrequency: 1900,
        q: 1.8,
        wet: 0.28,
      });
    } else if (phase === 'leap') {
      this._noiseVoice({
        duration: 0.48,
        volume: 0.11,
        attack: 0.1,
        filterType: 'bandpass',
        frequency: 340,
        endFrequency: 3000,
        q: 1.4,
        wet: 0.3,
      });
      this._formant({
        f0: 320,
        f0Mid: 980,
        f0End: 520,
        duration: 0.42,
        volume: 0.034,
        formants: [[900, 1], [1700, 0.7], [3100, 0.4]],
        vibratoRate: 13,
        vibratoDepth: 30,
        breath: 0.35,
        wet: 0.46,
        attack: 0.02,
      });
    } else if (phase === 'slam') {
      this._tone({
        frequency: 130,
        endFrequency: 36,
        duration: 0.7,
        volume: 0.2,
        type: 'triangle',
        filter: 220,
        wet: 0.25,
      });
      this._noiseVoice({
        duration: 0.55,
        volume: 0.19,
        attack: 0.004,
        filterType: 'lowpass',
        frequency: 1700,
        endFrequency: 150,
        q: 0.9,
        wet: 0.36,
      });
      this._noiseVoice({
        duration: 0.36,
        volume: 0.11,
        attack: 0.008,
        filterType: 'bandpass',
        frequency: 720,
        endFrequency: 240,
        q: 1.5,
        wet: 0.32,
      });
      this._metal({ base: 230, duration: 0.55, volume: 0.05, wet: 0.36, pan: -0.15 });
      this._metal({ base: 1500, duration: 0.3, volume: 0.022, delay: 0.015, wet: 0.4, pan: 0.2 });
      this._zap({ duration: 0.18, volume: 0.035, wet: 0.32 });
      // 貼到臉上時先拉一聲尖銳的崇拜／挑釁尖叫（上衝、破音、顫抖）
      this._formant({
        f0: 600,
        f0Mid: 1520,
        f0End: 780,
        duration: 0.52,
        volume: 0.05,
        delay: 0.02,
        formants: [[1080, 1], [2250, 0.75], [3600, 0.45]],
        vibratoRate: 14,
        vibratoDepth: 90,
        breath: 0.5,
        wet: 0.42,
        attack: 0.015,
      });
      this._noiseVoice({
        duration: 0.42,
        volume: 0.028,
        attack: 0.05,
        filterType: 'bandpass',
        frequency: 1800,
        endFrequency: 4200,
        q: 2.6,
        wet: 0.42,
      });
    } else if (phase === 'chomp') {
      const n = Math.max(0, index | 0);
      const pitch = 1 + n * 0.055;
      this._tone({
        frequency: 104 * pitch,
        endFrequency: 38,
        duration: 0.32,
        volume: 0.14,
        type: 'triangle',
        filter: 200,
        wet: 0.2,
        pan: (n % 2 === 0 ? -1 : 1) * 0.14,
      });
      this._noiseVoice({
        duration: 0.26,
        volume: 0.12,
        attack: 0.005,
        filterType: 'bandpass',
        frequency: 460 * pitch,
        endFrequency: 130,
        q: 1.4,
        wet: 0.28,
        pan: (n % 2 === 0 ? -1 : 1) * 0.12,
      });
      this._noiseVoice({
        duration: 0.1,
        volume: 0.045,
        attack: 0.003,
        filterType: 'highpass',
        frequency: 1600,
        q: 0.9,
        wet: 0.3,
      });
      this._metal({ base: 300 * pitch, duration: 0.26, volume: 0.055, wet: 0.34, pan: 0.12 });
      this._metal({ base: 1150 * pitch, duration: 0.16, volume: 0.024, delay: 0.012, wet: 0.35, pan: -0.18 });
      this._ratchet({
        count: 4,
        interval: 0.02,
        base: 1700 * pitch,
        volume: 0.007,
        wet: 0.28,
        spread: 0.7,
      });
      // 每咬一口都帶一聲奸笑「嘻／嘿嘿」的短促高音，越咬越高越得意
      const laughPitch = 1.0 + n * 0.07;
      this._formant({
        f0: 560 * laughPitch,
        f0Mid: 940 * laughPitch,
        f0End: 620 * laughPitch,
        duration: 0.17,
        volume: 0.034,
        delay: 0.015,
        formants: [[1120, 1], [2150, 0.72], [3350, 0.42]],
        vibratoRate: 16,
        vibratoDepth: 65,
        breath: 0.42,
        wet: 0.38,
        attack: 0.012,
        pan: (n % 2 === 0 ? 0.16 : -0.16),
      });
    } else if (phase === 'retreat') {
      this._noiseVoice({
        duration: 0.54,
        volume: 0.08,
        attack: 0.06,
        filterType: 'bandpass',
        frequency: 2300,
        endFrequency: 300,
        q: 1.3,
        wet: 0.3,
      });
      this._tone({
        frequency: 520,
        endFrequency: 180,
        duration: 0.45,
        volume: 0.03,
        type: 'sine',
        filter: 1200,
        wet: 0.4,
        vibratoRate: 11,
        vibratoDepth: 16,
      });
      // 跳回原位前回頭嘲笑：一連串上揚又忽高忽低的奸笑，結尾再拉長挑釁尖叫
      const cackle = [1.34, 1.2, 1.31, 1.14, 1.27, 1.09, 1.24];
      for (let i = 0; i < cackle.length; i++) {
        const p = cackle[i];
        this._formant({
          f0: 540 * p,
          f0Mid: 960 * p,
          f0End: 620 * p,
          duration: 0.14,
          volume: 0.036 * (1 - i * 0.045),
          delay: 0.06 + i * 0.09,
          formants: [[1100, 1], [2200, 0.75], [3400, 0.45]],
          vibratoRate: 19,
          vibratoDepth: 60,
          breath: 0.45,
          wet: 0.42,
          attack: 0.01,
          pan: i % 2 === 0 ? -0.26 : 0.26,
        });
      }
      this._formant({
        f0: 700,
        f0Mid: 1650,
        f0End: 1040,
        duration: 0.62,
        volume: 0.032,
        delay: 0.74,
        formants: [[1180, 1], [2350, 0.78], [3700, 0.42]],
        vibratoRate: 12,
        vibratoDepth: 95,
        breath: 0.5,
        wet: 0.45,
        attack: 0.02,
        pan: 0.1,
      });
    } else if (phase === 'land') {
      this._tone({
        frequency: 112,
        endFrequency: 40,
        duration: 0.42,
        volume: 0.13,
        type: 'triangle',
        filter: 210,
        wet: 0.22,
      });
      this._noiseVoice({
        duration: 0.36,
        volume: 0.1,
        attack: 0.006,
        filterType: 'bandpass',
        frequency: 540,
        endFrequency: 160,
        q: 1.3,
        wet: 0.28,
      });
      this._ratchet({
        count: 4,
        interval: 0.035,
        base: 1300,
        volume: 0.008,
        delay: 0.04,
        wet: 0.3,
        spread: 0.8,
      });
    }
  }

  /** 舊名稱保留：等於繁殖儀式的誕生音效。 */
  split() {
    this.reproduce('birth');
  }
}
