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
    this.weatherTarget = { rain: 0, wind: 0, sand: 0, amber: 0, storm: 0 };
    this._curRain = 0;
    this._curWind = 0;
    this._curSand = 0;
    this._curAmber = 0;
    this._ambTimer = 0;
    this._weatherNoise = null;

    // 常駐環境層：遺跡低鳴、火焰燃燒、電弧放電。音量倍率可由 main.js 動態調整
    this.envTarget = { rumble: 1, fire: 1, arc: 1 };
    this._envCrackleTimer = 0.35;
    this._envArcTimer = 2.4;
  }

  async toggle() {
    if (!this.context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return false;
      try {
        this.context = new AudioContext();
        this._buildGraph();
      } catch (err) {
        console.warn('音訊初始化失敗，聲音維持關閉', err);
        this.context = null;
        this.enabled = false;
        return false;
      }
    }

    // 先同步翻轉狀態，再排音量與 resume；快速連點也不會因非同步競態而卡在錯誤狀態
    this.enabled = !this.enabled;
    const now = this.context.currentTime;
    this.master.gain.cancelScheduledValues(now);
    if (this.enabled) {
      this.master.gain.setTargetAtTime(0.85, now, 0.2);
      const resumed = this.context.resume?.();
      if (resumed?.catch) resumed.catch(() => {});
    } else {
      this.master.gain.setTargetAtTime(0, now, 0.14);
      this.dormant = false;
      this.attracting = false;
    }
    return this.enabled;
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

    // ── 常駐環境 1：遺跡低鳴（遙遠地層與巨型結構的低頻嗡鳴） ──────────
    const rumbleSrc = makeNoiseLoop(0.32);
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 74;
    rumbleLp.Q.value = 1.15;
    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;
    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(this.rumbleGain);
    this.rumbleGain.connect(ambience);
    this._rumbleLfo = makeLfo(0.06, 0, this.rumbleGain.gain);

    // 低頻次聲：三顆微微失諧的正弦波，讓低鳴有「地面在呼吸」的厚度
    this.rumbleOscGain = ctx.createGain();
    this.rumbleOscGain.gain.value = 0;
    this.rumbleOscGain.connect(ambience);
    for (const [freq, level, rate] of [[41.2, 0.5, 0.13], [54.7, 0.34, 0.09], [67.3, 0.16, 0.17]]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = level;
      osc.connect(g);
      g.connect(this.rumbleOscGain);
      osc.start();
      makeLfo(rate, 0.16 * level, g.gain);
    }
    this._rumbleOscLfo = makeLfo(0.045, 0, this.rumbleOscGain.gain);

    // ── 常駐環境 2：火焰燃燒（遠處火堆的悶燒、嘶嘶聲與隨機爆裂） ──────
    const fireSrc = makeNoiseLoop(1.25);
    const fireBp = ctx.createBiquadFilter();
    fireBp.type = 'bandpass';
    fireBp.frequency.value = 470;
    fireBp.Q.value = 0.55;
    const fireLp = ctx.createBiquadFilter();
    fireLp.type = 'lowpass';
    fireLp.frequency.value = 2100;
    this.fireGain = ctx.createGain();
    this.fireGain.gain.value = 0;
    fireSrc.connect(fireBp);
    fireBp.connect(fireLp);
    fireLp.connect(this.fireGain);
    this.fireGain.connect(ambience);
    this._fireLfo = makeLfo(7.3, 0, this.fireGain.gain);

    const emberSrc = makeNoiseLoop(0.8);
    const emberLp = ctx.createBiquadFilter();
    emberLp.type = 'lowpass';
    emberLp.frequency.value = 190;
    emberLp.Q.value = 0.8;
    this.emberGain = ctx.createGain();
    this.emberGain.gain.value = 0;
    emberSrc.connect(emberLp);
    emberLp.connect(this.emberGain);
    this.emberGain.connect(ambience);
    this._emberLfo = makeLfo(1.1, 0, this.emberGain.gain);

    const sizzleSrc = makeNoiseLoop(2.15);
    const sizzleHp = ctx.createBiquadFilter();
    sizzleHp.type = 'highpass';
    sizzleHp.frequency.value = 3200;
    sizzleHp.Q.value = 0.5;
    this.fireSizzleGain = ctx.createGain();
    this.fireSizzleGain.gain.value = 0;
    sizzleSrc.connect(sizzleHp);
    sizzleHp.connect(this.fireSizzleGain);
    this.fireSizzleGain.connect(ambience);
    this._fireSizzleLfo = makeLfo(11.2, 0, this.fireSizzleGain.gain);

    // ── 常駐環境 3：電弧／漏電（低頻電流嗡鳴，定時再爆出高壓電弧） ──────
    this.arcHumGain = ctx.createGain();
    this.arcHumGain.gain.value = 0;
    this.arcHumGain.connect(ambience);
    for (const [freq, type, level] of [[50, 'sawtooth', 0.55], [100, 'triangle', 0.28], [150, 'sine', 0.1]]) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1150 + freq * 6;
      bp.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.value = level;
      osc.connect(bp);
      bp.connect(g);
      g.connect(this.arcHumGain);
      osc.start();
    }
    this._arcHumLfo = makeLfo(0.41, 0, this.arcHumGain.gain);
    this._arcHumFlicker = makeLfo(6.7, 0, this.arcHumGain.gain);
  }

  /** main.js 可依場景事件調整常駐環境層（例如落石火堆變多時 fire 提高）。 */
  setEnvironment({ rumble, fire, arc } = {}) {
    if (rumble !== undefined) this.envTarget.rumble = Math.max(0, Math.min(2.5, rumble));
    if (fire !== undefined) this.envTarget.fire = Math.max(0, Math.min(4, fire));
    if (arc !== undefined) this.envTarget.arc = Math.max(0, Math.min(2.5, arc));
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
    this.weatherTarget.storm = Math.max(0, Math.min(1.4, (state.stormActivity ?? 0) / 5.5));
  }

  /** 短促的環境火焰爆裂聲：細小「嗶啵」與偶爾較大的爆開。 */
  _envFireCrackle(power = 1) {
    if (!this.enabled || !this.context) return;
    const pan = (Math.random() - 0.5) * 1.7;
    const big = Math.random() < 0.16;
    this._noiseVoice({
      duration: big ? 0.06 + Math.random() * 0.08 : 0.012 + Math.random() * 0.032,
      volume: (big ? 0.022 + Math.random() * 0.014 : 0.006 + Math.random() * 0.01) * power,
      delay: Math.random() * 0.06,
      attack: 0.002,
      filterType: 'bandpass',
      frequency: 800 + Math.random() * 2300,
      q: big ? 1.4 : 2.4,
      wet: 0.18,
      pan,
    });
    if (big) {
      this._noiseVoice({
        duration: 0.05 + Math.random() * 0.05,
        volume: 0.016 * power,
        delay: 0.02 + Math.random() * 0.05,
        attack: 0.002,
        filterType: 'lowpass',
        frequency: 320,
        q: 0.8,
        wet: 0.12,
        pan: pan * 0.6,
      });
    }
  }

  /** 高壓電弧爆裂：數個極短的高頻「啪滋」+ 下滑鋸齒放電 + 低頻悶震。 */
  _envArcBurst(power = 1, baseDelay = 0) {
    if (!this.enabled || !this.context) return;
    const pan = (Math.random() - 0.5) * 1.4;
    const delay = baseDelay + Math.random() * 0.08;
    const snaps = 2 + Math.floor(Math.random() * 3);
    let cursor = delay;
    for (let i = 0; i < snaps; i++) {
      this._noiseVoice({
        duration: 0.014 + Math.random() * 0.05,
        volume: (0.007 + Math.random() * 0.013) * power,
        delay: cursor,
        attack: 0.002,
        filterType: i % 2 === 0 ? 'highpass' : 'bandpass',
        frequency: 2600 + Math.random() * 4300,
        q: 1.1,
        wet: 0.34,
        pan: Math.max(-1, Math.min(1, pan + (Math.random() - 0.5) * 0.5)),
      });
      cursor += 0.02 + Math.random() * 0.055;
    }
    this._tone({
      frequency: 220 + Math.random() * 540,
      endFrequency: 70 + Math.random() * 130,
      duration: 0.06 + Math.random() * 0.1,
      volume: 0.0065 * power,
      type: 'sawtooth',
      filter: 2600,
      filterEnd: 480,
      attack: 0.003,
      delay,
      wet: 0.3,
      pan,
    });
    this._tone({
      frequency: 58,
      endFrequency: 42,
      duration: 0.14 + Math.random() * 0.06,
      volume: 0.012 * power,
      type: 'sine',
      filter: 180,
      attack: 0.004,
      delay,
      wet: 0.12,
      pan: pan * 0.5,
    });
  }

  /** 主動觸發一次電弧聲（例如生物放電或雷擊鄰近時），回傳實際排程延遲。 */
  arc(power = 1, delay = 0) {
    if (!this.enabled) return;
    this._envArcBurst(Math.max(0.2, Math.min(2, power)), delay);
  }

  /** 平順更新天氣與常駐環境音；每 0.12 秒才寫一次 AudioParam。 */
  _updateAmbience(dt) {
    if (!this.ambience) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 1.6);
    const t = this.weatherTarget;
    this._curRain += (t.rain - this._curRain) * k;
    this._curWind += (t.wind - this._curWind) * k;
    this._curSand += (t.sand - this._curSand) * k;
    this._curAmber += (t.amber - this._curAmber) * k;

    // 常駐環境的隨機事件：火焰爆裂與電弧放電（與 0.12 秒的音量更新分開計時）
    this._envCrackleTimer -= dt * (0.55 + this.envTarget.fire * 0.75);
    if (this._envCrackleTimer <= 0) {
      this._envCrackleTimer = 0.16 + Math.random() * (this.envTarget.fire > 1.35 ? 0.42 : 0.95);
      this._envFireCrackle(Math.min(2.1, 0.75 + this.envTarget.fire * 0.55));
    }
    const storm = t.storm || 0;
    this._envArcTimer -= dt * (0.55 + this.envTarget.arc * 0.55 + storm * 0.85);
    if (this._envArcTimer <= 0) {
      this._envArcTimer = 2.6 + Math.random() * 5.8;
      const power = (0.6 + Math.random() * 0.6) * Math.min(1.5, this.envTarget.arc);
      this._envArcBurst(power);
      if (Math.random() < 0.25 + storm * 0.2) {
        this._envArcBurst(power * 0.7, 0.16 + Math.random() * 0.22);
      }
    }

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

    // 常駐環境層：低鳴、火焰、電流嗡鳴（跟著天氣稍微起伏）
    const env = this.envTarget;
    const rumbleBase = (0.052 + this._curSand * 0.03 + storm * 0.025) * env.rumble;
    const rumbleOscBase = (0.032 + storm * 0.012) * env.rumble;
    const fireBase = 0.03 * env.fire * (1 - this._curRain * 0.25);
    const emberBase = 0.018 * env.fire * (1 - this._curRain * 0.3);
    const sizzleBase = 0.0052 * env.fire;
    const arcHumBase = (0.0042 + storm * 0.0045) * env.arc;

    setGain(this.rainGain, rainBase);
    setGain(this.rainBodyGain, rainBodyBase);
    setGain(this.amberGain, amberBase);
    setGain(this.windGain, windBase);
    setGain(this.sandGain, sandBase);
    setGain(this.sandLowGain, sandLowBase);

    setGain(this.rumbleGain, rumbleBase);
    setGain(this.rumbleOscGain, rumbleOscBase);
    setGain(this.fireGain, fireBase);
    setGain(this.emberGain, emberBase);
    setGain(this.fireSizzleGain, sizzleBase);
    setGain(this.arcHumGain, arcHumBase);

    // 陣風與雨勢的起伏幅度跟著各層音量縮放，沒雨時不會自己響
    setGain(this._rainLfo.g, rainBase * 0.22);
    setGain(this._rainBodyLfo.g, rainBodyBase * 0.3);
    setGain(this._amberLfo.g, amberBase * 0.45);
    setGain(this._windLfo.g, windBase * 0.38);
    setGain(this._sandLfo.g, sandBase * 0.4);
    setGain(this._sandLowLfo.g, sandLowBase * 0.42);

    // 火焰晃動與低鳴呼吸的幅度
    setGain(this._rumbleLfo.g, rumbleBase * 0.35);
    setGain(this._rumbleOscLfo.g, rumbleOscBase * 0.4);
    setGain(this._fireLfo.g, fireBase * 0.38);
    setGain(this._emberLfo.g, emberBase * 0.35);
    setGain(this._fireSizzleLfo.g, sizzleBase * 0.5);
    setGain(this._arcHumLfo.g, arcHumBase * 0.4);
    setGain(this._arcHumFlicker.g, arcHumBase * 0.55);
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

  /**
   * 軌道殘骸撞擊地面的爆炸聲（全部即時合成）：
   *   高頻脆裂 → 低頻大鼓般的主爆與次低頻下潛 → 火球呼嘯 →
   *   碎石／金屬回彈碎響 → 沿廢墟回蕩的兩波低頻餘震。
   * distance（公尺）會讓聲音延遲抵達並衰減；size、speed、kind 調整規模與音色。
   * 這是環境事件音，不使用長笛語彙；落地後的持續燃燒聲由常駐火焰層負責。
   */
  debrisImpact({ pan = 0, distance = 40, size = 1, speed = 10, kind = 'concrete' } = {}) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const dist = Math.max(0, distance);
    const arrive = Math.min(0.45, dist / 343);
    const atten = 1 / (1 + dist / 95);
    const scale = Math.max(0.7, Math.min(1.8, size));
    const speedFactor = Math.max(0.8, Math.min(1.2, speed / 12));
    const vol = (0.55 + scale * 0.28) * speedFactor * (0.55 + atten * 0.75);
    const p = Math.max(-0.9, Math.min(0.9, pan));

    // 1. 撞擊瞬間的高頻脆裂
    this._noiseVoice({
      duration: 0.07 + Math.random() * 0.05,
      volume: 0.24 * vol,
      delay: arrive,
      attack: 0.002,
      filterType: 'bandpass',
      frequency: 1900 + Math.random() * 900,
      endFrequency: 520,
      q: 0.65,
      wet: 0.34,
      pan: p,
    });

    // 2. 主爆：低頻噪音從厚變悶
    this._noiseVoice({
      duration: 1.15 + Math.random() * 0.35,
      volume: 0.36 * vol,
      delay: arrive + 0.006,
      attack: 0.012,
      filterType: 'lowpass',
      frequency: 1500,
      endFrequency: 110,
      q: 0.72,
      wet: 0.48,
      pan: p * 0.75,
    });

    // 3. 次低頻下潛：兩顆低頻正弦撐出爆炸的「胸口震動」
    this._tone({
      frequency: 76 + Math.random() * 18,
      endFrequency: 25,
      duration: 2.0 + Math.random() * 0.4,
      volume: 0.2 * vol,
      type: 'triangle',
      filter: 150,
      filterEnd: 60,
      delay: arrive + 0.012,
      attack: 0.015,
      wet: 0.25,
      pan: p * 0.5,
    });
    this._tone({
      frequency: 48 + Math.random() * 8,
      endFrequency: 21,
      duration: 2.7 + Math.random() * 0.5,
      volume: 0.15 * vol,
      type: 'sine',
      filter: 95,
      delay: arrive + 0.03,
      attack: 0.04,
      wet: 0.22,
    });

    // 4. 貼地低頻衝擊（噪音）
    this._noiseVoice({
      duration: 1.5 + Math.random() * 0.4,
      volume: 0.26 * vol,
      delay: arrive + 0.01,
      attack: 0.03,
      filterType: 'lowpass',
      frequency: 220,
      endFrequency: 46,
      q: 0.9,
      wet: 0.3,
    });

    // 5. 火球向外翻滾的呼嘯
    this._noiseVoice({
      duration: 1.25 + Math.random() * 0.35,
      volume: 0.15 * vol,
      delay: arrive + 0.05,
      attack: 0.09,
      filterType: 'bandpass',
      frequency: 980,
      endFrequency: 160,
      q: 0.75,
      wet: 0.5,
      pan: p * 0.6,
    });

    // 6. 碎石與剝落物回彈：一連串短促、左右散開的碎響
    const bits = 7 + Math.floor(Math.random() * 5);
    for (let i = 0; i < bits; i++) {
      this._noiseVoice({
        duration: 0.02 + Math.random() * 0.055,
        volume: (0.026 + Math.random() * 0.04) * vol,
        delay: arrive + 0.05 + Math.random() * 0.78,
        attack: 0.002,
        filterType: 'bandpass',
        frequency: 320 + Math.random() * 2100,
        q: 1.5,
        wet: 0.34,
        pan: Math.max(-1, Math.min(1, p + (Math.random() - 0.5) * 0.95)),
      });
    }
    // 樓體或鋼板折斷的金屬撞擊
    if (kind === 'building' || kind === 'steel') {
      const clanks = kind === 'building' ? 2 : 1;
      for (let i = 0; i < clanks; i++) {
        this._metal({
          base: 170 + Math.random() * 280,
          duration: 0.32 + Math.random() * 0.28,
          volume: 0.034 * vol,
          delay: arrive + 0.08 + Math.random() * 0.34,
          wet: 0.44,
          pan: Math.max(-1, Math.min(1, p + (Math.random() - 0.5) * 0.5)),
        });
      }
    }

    // 7. 沿廢墟回蕩的兩波低頻餘震
    for (let i = 0; i < 2; i++) {
      this._noiseVoice({
        duration: 2.2 + Math.random() * 1.4,
        volume: (0.12 - i * 0.03) * vol,
        delay: arrive + 0.28 + i * 0.42,
        attack: 0.22,
        filterType: 'lowpass',
        frequency: 120 - i * 15,
        endFrequency: 48,
        q: 0.86,
        wet: 0.62,
        pan: Math.max(-1, Math.min(1, p * 0.6 + (Math.random() - 0.5) * 0.3)),
      });
    }

    this.lastDebrisImpact = {
      arrive,
      vol,
      pan: p,
      distance: dist,
      size: scale,
      speed: speedFactor,
      kind,
      at: ctx.currentTime,
    };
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

  // ── 長笛音色核心：所有生物聲音都是悠長、空靈的長笛 ─────────────────
  /**
   * 合成單音長笛：
   *   - 正弦主音 + 少量三角波泛音，笛聲圓潤不刺耳
   *   - 低通濾波隨滑音移動，去掉生硬的電子高頻
   *   - 帶通「氣息噪音」模擬吹氣聲，慢起音、長尾音
   *   - 輕微顫音在音頭之後才慢慢浮現，像真的吹奏長音
   *   - 大量送往空間殘響（wet），營造空曠廢墟裡的悠長回音
   */
  _flute({
    frequency = 392,
    endFrequency = null,
    duration = 1.6,
    volume = 0.026,
    delay = 0,
    attack = 0.18,
    wet = 0.72,
    pan = 0,
    breath = 0.18,
    vibratoRate = 4.6,
    vibratoDepth = null,
    harmonic = 0.26,
    detune = 0,
    bend = 0.05,
  } = {}) {
    if (!this.enabled || !this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + Math.max(0, delay);
    const f0 = Math.max(40, frequency);
    const f1 = Math.max(40, endFrequency ?? f0);
    const dur = Math.max(0.18, duration);
    const a = Math.min(Math.max(0.02, attack), dur * 0.42);
    const v = Math.max(0.0008, volume);

    const out = ctx.createGain();
    out.gain.value = 1;
    this._out(out, { wet, pan });

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(v, start + a);
    env.gain.linearRampToValueAtTime(v * 0.86, start + Math.min(dur * 0.62, a + dur * 0.37));
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    env.connect(out);

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(Math.min(7000, f0 * 6.2), start);
    toneFilter.frequency.exponentialRampToValueAtTime(
      Math.min(7000, Math.max(500, f1 * 6.2)),
      start + dur
    );
    toneFilter.Q.value = 0.7;
    toneFilter.connect(env);

    const onset = start + Math.min(0.13, Math.max(0.03, a * 0.75));
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0 * (1 - bend), start);
    osc.frequency.exponentialRampToValueAtTime(f0, onset);
    if (Math.abs(f1 - f0) > 0.5) {
      osc.frequency.exponentialRampToValueAtTime(f1, start + dur * 0.9);
    }
    if (detune) osc.detune.value = detune;
    const mainGain = ctx.createGain();
    mainGain.gain.value = 0.84;
    osc.connect(mainGain);
    mainGain.connect(toneFilter);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.detune.value = 5 + detune * 0.5;
    osc2.frequency.setValueAtTime(f0 * (1 - bend), start);
    osc2.frequency.exponentialRampToValueAtTime(f0, onset);
    if (Math.abs(f1 - f0) > 0.5) {
      osc2.frequency.exponentialRampToValueAtTime(f1, start + dur * 0.9);
    }
    const harmGain = ctx.createGain();
    harmGain.gain.value = harmonic * 0.5;
    osc2.connect(harmGain);
    harmGain.connect(toneFilter);

    const depth = vibratoDepth ?? Math.max(0.7, f0 * 0.0034);
    if (vibratoRate > 0 && depth > 0) {
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = vibratoRate;
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(0.0001, start);
      lfoGain.gain.linearRampToValueAtTime(depth, start + Math.min(dur * 0.55, 0.58));
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfoGain.connect(osc2.frequency);
      lfo.start(start);
      lfo.stop(start + dur + 0.05);
    }

    if (breath > 0) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      noise.loop = true;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.setValueAtTime(Math.min(6000, f0 * 2.1), start);
      band.frequency.exponentialRampToValueAtTime(
        Math.min(6000, Math.max(200, f1 * 2.1)),
        start + dur
      );
      band.Q.value = 0.85;
      const nGain = ctx.createGain();
      const nv = v * breath * 0.58;
      nGain.gain.setValueAtTime(0.0001, start);
      nGain.gain.linearRampToValueAtTime(nv, start + Math.min(0.09, a * 0.6 + 0.03));
      nGain.gain.exponentialRampToValueAtTime(0.0001, start + Math.min(dur, dur * 0.74 + 0.2));
      noise.connect(band);
      band.connect(nGain);
      nGain.connect(out);
      noise.start(start);
      noise.stop(start + dur + 0.06);
    }

    osc.start(start);
    osc.stop(start + dur + 0.08);
    osc2.start(start);
    osc2.stop(start + dur + 0.08);
  }

  /** 一組長笛和弦：音符錯開一點點、左右分散，像遠方好幾支長笛一起吹。 */
  _fluteChord(notes, {
    spread = 0.09,
    duration = 2.4,
    volume = 0.016,
    panSpread = 0.55,
    delay = 0,
    attack = 0.3,
    wet = 0.82,
    breath = 0.22,
    vibratoRate = 4.6,
  } = {}) {
    if (!this.enabled) return;
    const n = Math.max(1, notes.length);
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1);
      this._flute({
        frequency: notes[i],
        volume: volume * (1 - t * 0.24),
        duration: duration * (1 - t * 0.14),
        delay: delay + i * spread,
        pan: (t - 0.5) * 2 * panSpread,
        attack: attack + i * 0.02,
        wet,
        breath,
        vibratoRate: vibratoRate + i * 0.13,
        harmonic: 0.24,
        detune: (i % 2 === 0 ? -1 : 1) * 3,
      });
    }
  }

  /** 背景小個體偶爾發出的長笛呼喚：高音域、很輕、帶大量空間感。 */
  lifeVoice({ pitch = 1, pan = 0, size = 0.6 } = {}) {
    if (!this.enabled) return;
    const scale = [1, 1.125, 1.25, 1.5, 1.667, 2];
    const base = 329.63 * scale[Math.floor(Math.random() * scale.length)] * pitch;
    const vol = 0.0048 + Math.min(0.6, size) * 0.008;
    this._flute({
      frequency: base,
      endFrequency: base * (0.94 + Math.random() * 0.09),
      duration: 1.6 + Math.random() * 1.2,
      volume: vol,
      attack: 0.3,
      breath: 0.34,
      wet: 0.9,
      pan,
      harmonic: 0.2,
    });
    if (Math.random() < 0.45) {
      this._flute({
        frequency: base * (Math.random() < 0.5 ? 1.5 : 1.335),
        duration: 1.2 + Math.random() * 0.9,
        volume: vol * 0.65,
        delay: 0.3 + Math.random() * 0.4,
        attack: 0.34,
        breath: 0.3,
        wet: 0.95,
        pan: -pan * 0.7,
        harmonic: 0.18,
      });
    }
  }

  // ── 每幀更新 ────────────────────────────────────────────────────────
  update(dt) {
    if (!this.enabled) return;
    this._updateAmbience(dt);

    // 冬眠時：不再有心跳或冰晶，改成每隔幾秒一口低沉悠長的笛音，
    // 像地底深處傳來、幾乎被雪吸收的長笛長音。
    if (this.dormant) {
      this.heartTimer -= dt;
      if (this.heartTimer <= 0) {
        this.heartTimer = 3.6 + Math.random() * 1.6;
        const root = [98, 110, 130.81, 146.83][Math.floor(Math.random() * 4)];
        const pan = (Math.random() - 0.5) * 0.5;
        this._flute({
          frequency: root,
          duration: 3.4,
          volume: 0.018,
          attack: 1.0,
          breath: 0.34,
          wet: 0.9,
          vibratoRate: 3.4,
          pan,
        });
        this._flute({
          frequency: root * 3,
          endFrequency: root * 3 * 0.97,
          duration: 2.4 + Math.random() * 0.8,
          volume: 0.0055,
          delay: 0.4 + Math.random() * 0.5,
          attack: 0.8,
          breath: 0.28,
          wet: 0.95,
          pan: -pan * 0.8,
        });
      }
    }
  }

  // ── 生物動作：全部以長笛音色呈現 ──────────────────────────────────
  /** 移動：輕盈的滑步與延遲回音，像邊走邊哼著斷續的笛音。 */
  move(dt, speed) {
    if (!this.enabled || speed < 0.25) return;
    this.walkTimer -= dt;
    if (this.walkTimer > 0) return;
    this.walkTimer = 1.25 + Math.random() * 0.95;
    const scale = [1, 1.125, 1.25, 1.5, 1.335, 1.667];
    this._moveStep = ((this._moveStep || 0) + 1) % scale.length;
    const base = 261.63 * scale[this._moveStep];
    const pan = (Math.random() - 0.5) * 0.4;
    const vol = 0.01 + Math.min(0.55, speed * 0.09) * 0.018;
    this._flute({
      frequency: base,
      endFrequency: base * 1.059,
      duration: 1.45 + Math.random() * 0.65,
      volume: vol,
      attack: 0.3,
      breath: 0.3,
      wet: 0.82,
      pan,
    });
    if (Math.random() < 0.45) {
      this._flute({
        frequency: base * 1.5,
        duration: 1.0 + Math.random() * 0.4,
        volume: vol * 0.48,
        delay: 0.22,
        attack: 0.26,
        breath: 0.26,
        wet: 0.9,
        pan: -pan,
      });
    }
  }

  /** 捕獵：吸引→托拽→壓縮→電擊→吸食→回神，每個階段都是不同表情的笛聲。 */
  hunt(phase) {
    if (!this.enabled) return;
    if (phase === 'attract') {
      // 誘引：長音和聲慢慢張開，高音笛往上滑，像在吹奏召喚曲
      this._fluteChord([220, 329.63, 440], { duration: 2.9, volume: 0.013, spread: 0.16, attack: 0.45, breath: 0.26 });
      this._flute({ frequency: 392, endFrequency: 523.25, duration: 1.9, volume: 0.026, attack: 0.34, breath: 0.32, wet: 0.78 });
      this._flute({ frequency: 783.99, endFrequency: 880, duration: 1.6, volume: 0.008, delay: 0.45, attack: 0.4, breath: 0.28, wet: 0.92, pan: 0.3 });
    } else if (phase === 'drag') {
      // 托拽：下滑的長笛帶著緊繃氣息
      this._flute({ frequency: 329.63, endFrequency: 246.94, duration: 1.45, volume: 0.028, attack: 0.12, breath: 0.32, wet: 0.68 });
      this._flute({ frequency: 164.81, endFrequency: 130.81, duration: 1.55, volume: 0.02, delay: 0.08, attack: 0.2, breath: 0.26, wet: 0.8, pan: -0.25 });
    } else if (phase === 'compress') {
      // 壓縮：短促而壓力升高的上滑笛音，越收越緊
      this._flute({ frequency: 246.94, endFrequency: 392, duration: 0.72, volume: 0.03, attack: 0.06, breath: 0.3, wet: 0.6, vibratoRate: 6.2 });
      this._flute({ frequency: 369.99, endFrequency: 587.33, duration: 0.62, volume: 0.015, delay: 0.05, attack: 0.08, breath: 0.3, wet: 0.72, pan: 0.25 });
    } else if (phase === 'shock') {
      // 命中：高音笛一閃加上低音笛撐底，量體大但仍然是笛聲
      this._flute({ frequency: 783.99, endFrequency: 1046.5, duration: 0.35, volume: 0.042, attack: 0.025, breath: 0.4, wet: 0.6, pan: 0.2 });
      this._flute({ frequency: 98, endFrequency: 65.41, duration: 0.75, volume: 0.055, attack: 0.03, breath: 0.3, wet: 0.45 });
      this._fluteChord([261.63, 392, 523.25], { duration: 1.25, volume: 0.016, spread: 0.05, attack: 0.04, breath: 0.28 });
    } else if (phase === 'absorb') {
      // 吸食：和聲往上收束、氣息變深，像把能量吸進笛管裡
      this._flute({ frequency: 130.81, endFrequency: 196, duration: 1.45, volume: 0.03, attack: 0.16, breath: 0.34, wet: 0.7 });
      this._flute({ frequency: 293.66, endFrequency: 440, duration: 1.3, volume: 0.02, delay: 0.12, attack: 0.2, breath: 0.32, wet: 0.82, pan: 0.25 });
      this._fluteChord([146.83, 220, 293.66, 369.99], { duration: 1.7, volume: 0.01, spread: 0.1, attack: 0.25, breath: 0.3 });
    } else if (phase === 'recover') {
      // 回神：一口放鬆的下行長笛
      this._flute({ frequency: 329.63, endFrequency: 261.63, duration: 1.25, volume: 0.018, attack: 0.18, breath: 0.26, wet: 0.82 });
      this._flute({ frequency: 523.25, endFrequency: 392, duration: 1.1, volume: 0.008, delay: 0.18, attack: 0.25, breath: 0.24, wet: 0.9, pan: -0.25 });
    }
  }

  /** 冬眠：enter 是慢慢沉入地底的長笛，exit 是甦醒上揚的笛音。 */
  hibernate(mode) {
    if (!this.enabled) return;
    if (mode === 'enter') {
      this.dormant = true;
      this.heartTimer = 2.2;
      this._flute({ frequency: 196, endFrequency: 110, duration: 2.6, volume: 0.035, attack: 0.4, breath: 0.34, wet: 0.85, vibratoRate: 3.6 });
      this._flute({ frequency: 440, endFrequency: 329.63, duration: 2.2, volume: 0.012, delay: 0.18, attack: 0.5, breath: 0.32, wet: 0.92, pan: -0.3 });
      const crystals = [783.99, 987.77, 1174.66, 1567.98];
      for (let i = 0; i < crystals.length; i++) {
        this._flute({
          frequency: crystals[i],
          duration: 1.9 + i * 0.2,
          volume: 0.0065 * (1 - i * 0.12),
          delay: 0.15 + i * 0.2,
          attack: 0.28,
          breath: 0.4,
          wet: 0.92,
          pan: i % 2 === 0 ? -0.32 : 0.32,
        });
      }
    } else if (mode === 'exit') {
      this.dormant = false;
      this._flute({ frequency: 130.81, endFrequency: 329.63, duration: 1.8, volume: 0.032, attack: 0.3, breath: 0.34, wet: 0.78 });
      this._fluteChord([261.63, 392, 523.25], { duration: 2.4, volume: 0.014, spread: 0.1, attack: 0.25, breath: 0.28 });
      this._flute({ frequency: 659.25, endFrequency: 783.99, duration: 1.3, volume: 0.01, delay: 0.35, attack: 0.25, breath: 0.3, wet: 0.9, pan: 0.28 });
    }
  }

  /** 發波誘捕：enter 是展開的長笛和聲，exit 是慢慢收攏的下行笛音。 */
  attract(mode) {
    if (!this.enabled) return;
    if (mode === 'enter') {
      this.attracting = true;
      this.dormant = false;
      this._fluteChord([261.63, 329.63, 392, 523.25], { duration: 3.2, volume: 0.014, spread: 0.14, attack: 0.42, breath: 0.28 });
      this._flute({ frequency: 523.25, endFrequency: 783.99, duration: 1.9, volume: 0.022, delay: 0.1, attack: 0.36, breath: 0.34, wet: 0.84 });
      this._flute({ frequency: 1046.5, endFrequency: 1046.5 * 0.97, duration: 1.5, volume: 0.007, delay: 0.55, attack: 0.4, breath: 0.3, wet: 0.95, pan: 0.35 });
    } else if (mode === 'exit') {
      this.attracting = false;
      this._flute({ frequency: 392, endFrequency: 196, duration: 1.4, volume: 0.018, attack: 0.24, breath: 0.3, wet: 0.85 });
      this._flute({ frequency: 523.25, endFrequency: 329.63, duration: 1.2, volume: 0.008, delay: 0.16, attack: 0.26, breath: 0.28, wet: 0.92, pan: -0.3 });
    }
  }

  /** 共振波：一圈圈向外擴散的悠長笛音。 */
  pulse() {
    if (!this.enabled) return;
    this._flute({ frequency: 329.63, endFrequency: 440, duration: 1.35, volume: 0.024, attack: 0.16, breath: 0.34, wet: 0.84, pan: -0.2 });
    this._flute({ frequency: 659.25, endFrequency: 880, duration: 1.2, volume: 0.009, delay: 0.1, attack: 0.22, breath: 0.3, wet: 0.92, pan: 0.28 });
    this._fluteChord([220, 329.63, 440], { duration: 1.8, volume: 0.008, spread: 0.11, attack: 0.24, breath: 0.26 });
  }

  /** 螢光橘雨傷害：疼痛但仍以長笛表情呈現（顫抖的嘆息）；致死時是低沉的長笛哀鳴。 */
  hurt(power = 0.5, lethal = false) {
    if (!this.enabled) return;
    const p = Math.max(0, Math.min(1, power));
    const pan = (Math.random() - 0.5) * 0.4;
    const pitch = 329.63 * (1 - p * 0.22);
    this._flute({
      frequency: pitch * 1.06,
      endFrequency: pitch * 0.78,
      duration: 0.62 + p * 0.3,
      volume: 0.022 + p * 0.018,
      attack: 0.05,
      breath: 0.52,
      wet: 0.68,
      pan,
      vibratoRate: 7.4,
      vibratoDepth: Math.max(1.6, pitch * 0.012),
      bend: 0.09,
    });
    if (lethal) {
      this._flute({ frequency: 196, endFrequency: 82.41, duration: 2.6, volume: 0.038, attack: 0.16, breath: 0.4, wet: 0.88, vibratoRate: 3.4 });
      this._flute({ frequency: 293.66, endFrequency: 146.83, duration: 2.1, volume: 0.014, delay: 0.1, attack: 0.24, breath: 0.34, wet: 0.92, pan: -0.28 });
      this._fluteChord([110, 130.81, 164.81], { duration: 3.0, volume: 0.012, spread: 0.16, attack: 0.5, breath: 0.32 });
    }
  }

  /** 進化：一階一階往上攀升的長笛琶音；final 是壯闊的最終和弦。 */
  evolve(stage = 0, final = false) {
    if (!this.enabled) return;
    const roots = [196, 261.63, 329.63, 392];
    const root = roots[Math.min(roots.length - 1, Math.max(0, Math.round(stage * 3)))];
    const notes = [root, root * 1.25, root * 1.5, root * 2];
    for (let i = 0; i < notes.length; i++) {
      this._flute({
        frequency: notes[i],
        endFrequency: notes[i] * 1.02,
        duration: final ? 2.4 + i * 0.25 : 1.35 + i * 0.18,
        volume: (final ? 0.024 : 0.022) * (1 - i * 0.12),
        delay: 0.06 + i * (final ? 0.13 : 0.1),
        attack: 0.14 + i * 0.03,
        breath: 0.3,
        wet: 0.86,
        pan: (i - 1.5) * 0.22,
        vibratoRate: 4.8 + i * 0.2,
      });
    }
    if (final) {
      this._fluteChord([261.63, 329.63, 392, 493.88, 659.25], {
        duration: 3.4,
        volume: 0.013,
        spread: 0.16,
        attack: 0.5,
        breath: 0.28,
        wet: 0.9,
      });
    }
  }

  /** 解體重組：全部改用氣流與滑音笛聲，不再有金屬爆裂。 */
  disassemble(mode) {
    if (!this.enabled) return;
    if (mode === 'windup') {
      this._flute({ frequency: 196, endFrequency: 392, duration: 0.72, volume: 0.026, attack: 0.08, breath: 0.4, wet: 0.66, vibratoRate: 6.4 });
      this._flute({ frequency: 293.66, endFrequency: 587.33, duration: 0.62, volume: 0.012, delay: 0.06, attack: 0.1, breath: 0.36, wet: 0.8, pan: 0.25 });
    } else if (mode === 'burst') {
      this._flute({ frequency: 880, endFrequency: 440, duration: 0.55, volume: 0.034, attack: 0.03, breath: 0.5, wet: 0.72 });
      this._flute({ frequency: 130.81, endFrequency: 73.42, duration: 0.8, volume: 0.04, attack: 0.04, breath: 0.36, wet: 0.6, pan: -0.2 });
      this._fluteChord([261.63, 392, 587.33, 783.99], { duration: 1.4, volume: 0.011, spread: 0.09, attack: 0.06, breath: 0.34, wet: 0.86 });
    } else if (mode === 'gather') {
      this._flute({ frequency: 220, endFrequency: 440, duration: 1.15, volume: 0.024, attack: 0.3, breath: 0.4, wet: 0.78 });
      this._flute({ frequency: 392, endFrequency: 783.99, duration: 1.0, volume: 0.013, delay: 0.14, attack: 0.26, breath: 0.36, wet: 0.9, pan: 0.24 });
      this._flute({ frequency: 659.25, duration: 0.9, volume: 0.007, delay: 0.32, attack: 0.24, breath: 0.3, wet: 0.94, pan: -0.3 });
    } else if (mode === 'reform') {
      this._flute({ frequency: 392, endFrequency: 261.63, duration: 1.1, volume: 0.022, attack: 0.14, breath: 0.32, wet: 0.82 });
      this._flute({ frequency: 659.25, endFrequency: 523.25, duration: 0.9, volume: 0.008, delay: 0.12, attack: 0.2, breath: 0.28, wet: 0.9, pan: 0.26 });
    }
  }

  /**
   * R 重置進化「變身」音效：跟 disassemble 的手動解體分開，讓 R 有一整套自己的聲音身分。
   *   charge 蓄光閃爍（上升滑音＋越來越密的顫音）
   *   burst 解放解體（低頻爆音＋氣流炸開＋高音笛）
   *   cocoon 懸浮凝聚（玻璃般長笛和聲＋空氣振動）
   *   gather 螺旋吸聚（加速上升的音階＋吸氣噪音）
   *   release 變身完成（低頻落槌＋明亮大和弦＋晶體琶音）
   */
  transform(mode) {
    if (!this.enabled) return;

    if (mode === 'charge') {
      // 蓄光：低音往上爬、高音閃爍越來越亮、氣流越來越尖
      this._flute({ frequency: 146.83, endFrequency: 392, duration: 0.98, volume: 0.03, attack: 0.2, breath: 0.42, wet: 0.7, vibratoRate: 6.6, vibratoDepth: 0.02 });
      this._flute({ frequency: 293.66, endFrequency: 783.99, duration: 0.86, volume: 0.015, delay: 0.12, attack: 0.22, breath: 0.36, wet: 0.84, pan: 0.26, vibratoRate: 8.2, vibratoDepth: 0.025 });
      const ticks = [783.99, 987.77, 1174.66, 1567.98, 1975.53];
      for (let i = 0; i < ticks.length; i++) {
        this._flute({ frequency: ticks[i], duration: 0.34, volume: 0.007 + i * 0.0016, delay: 0.2 + i * 0.15, attack: 0.05, breath: 0.34, wet: 0.9, pan: i % 2 === 0 ? -0.32 : 0.32, vibratoRate: 9 + i });
      }
      this._tone({ frequency: 55, endFrequency: 82.41, duration: 0.95, volume: 0.035, attack: 0.35, filter: 260, wet: 0.12 });
      this._noiseVoice({ duration: 0.95, volume: 0.012, attack: 0.55, frequency: 380, endFrequency: 4200, q: 1.1, wet: 0.18, rate: 1.1 });
    } else if (mode === 'channel') {
      // 能量注入：三道光束般層層升起的長笛和聲＋嗡嗡低鳴＋逐漸變尖的氣流
      this._flute({ frequency: 261.63, endFrequency: 523.25, duration: 0.95, volume: 0.024, attack: 0.3, breath: 0.38, wet: 0.8, vibratoRate: 7.2, vibratoDepth: 0.025 });
      this._flute({ frequency: 392, endFrequency: 783.99, duration: 0.88, volume: 0.014, delay: 0.08, attack: 0.28, breath: 0.36, wet: 0.9, pan: 0.26, vibratoRate: 8.4, vibratoDepth: 0.03 });
      this._flute({ frequency: 587.33, endFrequency: 1174.66, duration: 0.82, volume: 0.01, delay: 0.16, attack: 0.26, breath: 0.34, wet: 0.94, pan: -0.26, vibratoRate: 9.2, vibratoDepth: 0.03 });
      this._flute({ frequency: 1046.5, duration: 0.8, volume: 0.007, delay: 0.3, attack: 0.28, breath: 0.36, wet: 0.96, pan: 0.36 });
      this._tone({ frequency: 65.41, endFrequency: 130.81, duration: 0.98, volume: 0.034, attack: 0.45, filter: 520, filterEnd: 180, wet: 0.14 });
      this._noiseVoice({ duration: 0.92, volume: 0.018, attack: 0.7, frequency: 420, endFrequency: 3600, q: 1.5, wet: 0.2, rate: 1.2 });
    } else if (mode === 'burst') {
      // 解放：低頻炸開、氣流橫掃、高音短笛像玻璃碎裂
      this._tone({ frequency: 130.81, endFrequency: 36.71, duration: 0.72, volume: 0.075, attack: 0.008, filter: 520, filterEnd: 120, wet: 0.18 });
      this._noiseVoice({ duration: 0.5, volume: 0.055, attack: 0.004, frequency: 3600, endFrequency: 420, q: 0.7, wet: 0.22, rate: 1 });
      this._flute({ frequency: 1046.5, endFrequency: 392, duration: 0.5, volume: 0.028, attack: 0.02, breath: 0.54, wet: 0.72, pan: 0.2 });
      this._flute({ frequency: 783.99, endFrequency: 261.63, duration: 0.62, volume: 0.022, delay: 0.03, attack: 0.025, breath: 0.5, wet: 0.76, pan: -0.24 });
      this._fluteChord([261.63, 392, 587.33, 783.99, 1046.5], { duration: 1.2, volume: 0.012, spread: 0.055, attack: 0.03, breath: 0.3, wet: 0.9 });
    } else if (mode === 'cocoon') {
      // 光繭：懸浮的玻璃和聲與緩慢呼吸的空氣聲
      this._choir({ notes: [329.63, 493.88, 659.25, 987.77], duration: 0.72, volume: 0.022, delay: 0.02, wet: 0.72, attack: 0.16 });
      this._flute({ frequency: 659.25, endFrequency: 698.46, duration: 0.55, volume: 0.014, attack: 0.14, breath: 0.4, wet: 0.88, pan: 0.2, vibratoRate: 7.4, vibratoDepth: 0.02 });
      this._flute({ frequency: 987.77, duration: 0.5, volume: 0.008, delay: 0.14, attack: 0.12, breath: 0.36, wet: 0.94, pan: -0.28 });
      this._noiseVoice({ duration: 0.52, volume: 0.014, attack: 0.16, frequency: 900, endFrequency: 2600, q: 1.4, wet: 0.22 });
    } else if (mode === 'gather') {
      // 吸聚：一串越來越快、越來越高的音階往中心灌入
      const arp = [261.63, 329.63, 392, 523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98, 1975.53];
      let t = 0;
      for (let i = 0; i < arp.length; i++) {
        this._flute({ frequency: arp[i], endFrequency: arp[i] * 1.04, duration: 0.34 + i * 0.015, volume: 0.008 + i * 0.0014, delay: t, attack: 0.03, breath: 0.36, wet: 0.84, pan: i % 2 === 0 ? -0.34 : 0.34, vibratoRate: 7 + i * 0.5 });
        t += 0.155 * Math.pow(0.86, i);
      }
      this._flute({ frequency: 196, endFrequency: 587.33, duration: 1.12, volume: 0.024, attack: 0.5, breath: 0.4, wet: 0.76, vibratoRate: 8.6, vibratoDepth: 0.03 });
      this._noiseVoice({ duration: 1.05, volume: 0.026, attack: 0.82, frequency: 300, endFrequency: 5200, q: 1.6, wet: 0.2, rate: 1.1 });
      this._tone({ frequency: 49, endFrequency: 98, duration: 1.05, volume: 0.04, attack: 0.7, filter: 420, wet: 0.12 });
    } else if (mode === 'release') {
      // 變身完成：低頻落槌、明亮大和弦、晶體琶音同時炸開
      this._tone({ frequency: 98, endFrequency: 32.7, duration: 0.95, volume: 0.085, attack: 0.008, filter: 640, filterEnd: 140, wet: 0.2 });
      this._noiseVoice({ duration: 0.85, volume: 0.05, attack: 0.005, frequency: 5200, endFrequency: 520, q: 0.7, wet: 0.24 });
      this._fluteChord([261.63, 329.63, 392, 523.25, 659.25, 783.99, 1046.5], { duration: 2.6, volume: 0.02, spread: 0.045, attack: 0.035, breath: 0.26, wet: 0.92, panSpread: 0.7 });
      const sparkles = [1046.5, 1318.51, 1567.98, 1975.53, 2349.32, 2637.02];
      for (let i = 0; i < sparkles.length; i++) {
        this._flute({ frequency: sparkles[i], duration: 1.2 + i * 0.16, volume: 0.008, delay: 0.05 + i * 0.07, attack: 0.06, breath: 0.34, wet: 0.94, pan: i % 2 === 0 ? 0.42 : -0.42, vibratoRate: 6 + i * 0.3 });
      }
      this._flute({ frequency: 392, endFrequency: 1046.5, duration: 0.9, volume: 0.026, attack: 0.04, breath: 0.44, wet: 0.78 });
      this._choir({ notes: [261.63, 392, 523.25, 783.99], duration: 1.8, volume: 0.02, delay: 0.08, wet: 0.78, attack: 0.1 });
    }
  }

  /** 繁殖儀式：start 集氣、channel 充能、birth 誕生，全由層層疊疊的長笛和聲組成。 */
  reproduce(phase) {
    if (!this.enabled) return;
    if (phase === 'start') {
      this._flute({ frequency: 196, endFrequency: 293.66, duration: 1.8, volume: 0.026, attack: 0.36, breath: 0.34, wet: 0.82 });
      this._fluteChord([196, 293.66, 392], { duration: 3.0, volume: 0.013, spread: 0.16, attack: 0.5, breath: 0.28, wet: 0.88 });
      const sparkles = [659.25, 783.99, 987.77, 1174.66];
      for (let i = 0; i < sparkles.length; i++) {
        this._flute({ frequency: sparkles[i], duration: 1.45 + i * 0.2, volume: 0.007, delay: 0.25 + i * 0.2, attack: 0.26, breath: 0.36, wet: 0.92, pan: i % 2 ? 0.38 : -0.38 });
      }
    } else if (phase === 'channel') {
      this._fluteChord([261.63, 392, 523.25, 659.25], { duration: 3.3, volume: 0.014, spread: 0.11, attack: 0.45, breath: 0.3, wet: 0.88 });
      this._flute({ frequency: 392, endFrequency: 783.99, duration: 1.8, volume: 0.022, attack: 0.34, breath: 0.38, wet: 0.82 });
      const arps = [523.25, 659.25, 783.99, 1046.5, 1318.51];
      for (let i = 0; i < arps.length; i++) {
        this._flute({ frequency: arps[i], duration: 1.1 + i * 0.12, volume: 0.0075, delay: 0.15 + i * 0.18, attack: 0.2, breath: 0.32, wet: 0.9, pan: i % 2 === 0 ? 0.34 : -0.34 });
      }
      this._flute({ frequency: 98, endFrequency: 130.81, duration: 1.7, volume: 0.024, delay: 0.5, attack: 0.36, breath: 0.32, wet: 0.72 });
    } else if (phase === 'birth') {
      this._flute({ frequency: 261.63, endFrequency: 523.25, duration: 1.6, volume: 0.034, attack: 0.08, breath: 0.38, wet: 0.72 });
      this._fluteChord([392, 523.25, 659.25, 783.99], { duration: 3.4, volume: 0.016, spread: 0.11, attack: 0.08, breath: 0.28, wet: 0.9 });
      this._flute({ frequency: 659.25, endFrequency: 1046.5, duration: 1.1, volume: 0.014, delay: 0.2, attack: 0.14, breath: 0.34, wet: 0.86, pan: 0.3 });
      this._flute({ frequency: 1046.5, duration: 1.5, volume: 0.006, delay: 0.4, attack: 0.3, breath: 0.34, wet: 0.94, pan: -0.3 });
    }
  }

  /**
   * 第四面牆互動（撲鏡頭）音效，同樣全部是長笛語彙：
   *   notice 機會的短促上揚笛、leap 上滑、slam 低音長笛+和聲爆開、
   *   chomp 帶音高的短笛、retreat 頑皮的階梯下行笛、land 落地的低音笛。
   */
  ambush(phase, index = 0) {
    if (!this.enabled) return;
    if (phase === 'notice') {
      for (let i = 0; i < 3; i++) {
        this._flute({
          frequency: 261.63 * (1 + i * 0.06),
          endFrequency: 329.63 * (1 + i * 0.06),
          duration: 0.55,
          volume: 0.02 + i * 0.004,
          delay: i * 0.13,
          attack: 0.05,
          breath: 0.42,
          wet: 0.72,
          pan: (i - 1) * 0.25,
        });
      }
    } else if (phase === 'leap') {
      this._flute({ frequency: 329.63, endFrequency: 987.77, duration: 0.55, volume: 0.036, attack: 0.06, breath: 0.48, wet: 0.72 });
      this._flute({ frequency: 493.88, endFrequency: 1318.51, duration: 0.5, volume: 0.014, delay: 0.04, attack: 0.08, breath: 0.42, wet: 0.82, pan: 0.28 });
    } else if (phase === 'slam') {
      this._flute({ frequency: 130.81, endFrequency: 65.41, duration: 0.85, volume: 0.055, attack: 0.025, breath: 0.36, wet: 0.56 });
      this._fluteChord([261.63, 392, 523.25, 698.46], { duration: 1.7, volume: 0.017, spread: 0.05, attack: 0.03, breath: 0.36, wet: 0.82 });
      this._flute({ frequency: 880, endFrequency: 1174.66, duration: 0.5, volume: 0.018, delay: 0.04, attack: 0.04, breath: 0.42, wet: 0.76, pan: 0.2 });
    } else if (phase === 'chomp') {
      const n = Math.max(0, index | 0);
      const pitch = 1 + n * 0.07;
      const pan = (n % 2 === 0 ? -1 : 1) * 0.18;
      this._flute({ frequency: 523.25 * pitch, endFrequency: 783.99 * pitch, duration: 0.32, volume: 0.038, attack: 0.025, breath: 0.42, wet: 0.68, pan });
      this._flute({ frequency: 130.81 * pitch, endFrequency: 98 * pitch, duration: 0.34, volume: 0.034, attack: 0.03, breath: 0.32, wet: 0.58, pan: -pan });
      this._flute({ frequency: 1046.5 * pitch, duration: 0.55, volume: 0.01, delay: 0.03, attack: 0.05, breath: 0.35, wet: 0.86, pan: pan * 0.6 });
    } else if (phase === 'retreat') {
      this._flute({ frequency: 659.25, endFrequency: 329.63, duration: 0.65, volume: 0.026, attack: 0.06, breath: 0.38, wet: 0.76, vibratoRate: 6.0 });
      const cackle = [1046.5, 987.77, 1174.66, 880, 1046.5, 783.99, 987.77];
      for (let i = 0; i < cackle.length; i++) {
        this._flute({
          frequency: cackle[i],
          endFrequency: cackle[i] * 1.12,
          duration: 0.42,
          volume: 0.014 * (1 - i * 0.06),
          delay: 0.06 + i * 0.1,
          attack: 0.04,
          breath: 0.4,
          wet: 0.82,
          pan: i % 2 === 0 ? -0.32 : 0.32,
        });
      }
      this._flute({ frequency: 880, endFrequency: 1174.66, duration: 0.9, volume: 0.016, delay: 0.82, attack: 0.08, breath: 0.36, wet: 0.86 });
    } else if (phase === 'land') {
      this._flute({ frequency: 174.61, endFrequency: 98, duration: 0.95, volume: 0.034, attack: 0.04, breath: 0.36, wet: 0.62 });
      this._flute({ frequency: 349.23, endFrequency: 261.63, duration: 0.8, volume: 0.011, delay: 0.06, attack: 0.1, breath: 0.32, wet: 0.82, pan: 0.22 });
    }
  }

  /** 舊名稱保留：等於繁殖儀式的誕生音效。 */
  split() {
    this.reproduce('birth');
  }
}
