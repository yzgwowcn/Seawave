import * as THREE from 'three';
import { EnvironmentState } from '../environment/EnvironmentState';

export const MAX_GERSTNER_WAVES = 24;
const GRAVITY = 9.81;

interface BaseWaveDef {
  dirX: number;
  dirZ: number;
  angle: number;
  wavelength: number;
  k: number;
  omega: number;
  phase0: number;
  isSwell: boolean;
  baseWeight: number;
}

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Computes time-evolved Phillips/JONSWAP complex spectrum:
// RG = h(k, t) complex
// BA = (kz_hat - i * kx_hat) * h(k, t) so a single 2D IFFT produces Dx in B and Dz in A!
const SPECTRUM_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uNoiseTex;
  uniform float uSize;
  uniform float uLength;
  uniform float uTime;
  uniform float uWindSpeed;
  uniform vec2 uWindDir;
  uniform float uAmpScale;
  uniform float uChoppiness;

  varying vec2 vUv;

  const float PI = 3.14159265359;
  const float G = 9.81;

  vec2 cMul(vec2 a, vec2 b) {
    return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
  }

  // Directional Phillips/JONSWAP-inspired ocean spectrum amplitude
  float phillipsSpectrum(vec2 kVec, float windSpeed, vec2 windDir) {
    float k2 = dot(kVec, kVec);
    if (k2 < 1e-6) return 0.0;

    float k = sqrt(k2);
    float L = (windSpeed * windSpeed) / G;
    float kL = k * L;

    vec2 kNorm = kVec / k;
    float kDotW = dot(kNorm, windDir);
    // Asymmetric directional spreading: suppresses opposing waves while preserving natural cross-swell
    float dirSpread = mix(0.18, 1.0, smoothstep(-0.3, 0.85, kDotW));
    float dirPower = pow(max(abs(kDotW), 0.08), 1.6) * dirSpread;

    // Small capillary cutoff prevents aliasing at Nyquist frequency
    float lSmall = uLength * 0.0045;
    float damping = exp(-k2 * lSmall * lSmall);

    // Phillips energy with JONSWAP peak enhancement near dominant wind wavenumber
    float ph = exp(-1.0 / max(kL * kL, 0.0001)) / (k2 * k2);
    float kp = 0.72 / max(L, 1.0);
    float jonswapPeak = 1.0 + 1.45 * exp(-pow((k - kp) / max(kp * 0.42, 0.001), 2.0));

    return ph * dirPower * damping * jonswapPeak;
  }

  void main() {
    vec2 cell = floor(vUv * uSize);
    vec2 n = cell - uSize * 0.5;
    vec2 kVec = (2.0 * PI * n) / uLength;
    float k = length(kVec);

    if (k < 1e-5) {
      gl_FragColor = vec4(0.0);
      return;
    }

    // Read deterministic Gaussian random numbers for +k and conjugate -k
    vec2 uvNeg = fract(vec2(1.0) - (cell + 0.5) / uSize);
    vec2 xiPos = texture2D(uNoiseTex, (cell + 0.5) / uSize).rg;
    vec2 xiNeg = texture2D(uNoiseTex, uvNeg).rg;

    float pPos = phillipsSpectrum(kVec, uWindSpeed, uWindDir);
    float pNeg = phillipsSpectrum(-kVec, uWindSpeed, uWindDir);

    float normScale = (uAmpScale * 0.032) / max(uLength * 0.015, 0.2);
    vec2 h0Pos = xiPos * sqrt(pPos * 0.5) * normScale;
    vec2 h0NegConj = vec2(xiNeg.x, -xiNeg.y) * sqrt(pNeg * 0.5) * normScale;

    // Deep-water dispersion relation: omega(k) = sqrt(g * k) — strictly time-continuous!
    float omega = sqrt(G * k);
    float phase = omega * uTime;
    vec2 expPos = vec2(cos(phase), sin(phase));
    vec2 expNeg = vec2(cos(phase), -sin(phase));

    // Hermitian time-evolved height spectrum h(k, t)
    vec2 hkt = cMul(h0Pos, expPos) + cMul(h0NegConj, expNeg);

    // Combined horizontal chop spectrum Z(k, t) = (kz_hat - i * kx_hat) * h(k, t)
    vec2 kHat = kVec / k;
    vec2 chopFactor = vec2(kHat.y, -kHat.x) * uChoppiness;
    vec2 zkt = cMul(chopFactor, hkt);

    gl_FragColor = vec4(hkt, zkt);
  }
`;

// Radix-2 Stockham Auto-Sort 1D Inverse FFT Pass (runs 2 complex channels RG & BA in parallel)
const FFT_BUTTERFLY_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uInput;
  uniform float uSize;
  uniform float uSubSize;    // 2, 4, 8, ..., N
  uniform float uHorizontal; // 1.0 = horizontal pass, 0.0 = vertical pass

  varying vec2 vUv;

  const float TWO_PI = 6.28318530718;

  vec2 cMul(vec2 a, vec2 b) {
    return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
  }

  void main() {
    vec2 coord = floor(vUv * uSize);
    float idx = mix(coord.y, coord.x, uHorizontal);

    float halfSub = uSubSize * 0.5;
    float j = mod(idx, halfSub);
    float k = floor(idx / uSubSize);

    float evenIdx = k * halfSub + j;
    float oddIdx = evenIdx + uSize * 0.5;

    vec2 uvEven = uHorizontal > 0.5
      ? vec2((evenIdx + 0.5) / uSize, (coord.y + 0.5) / uSize)
      : vec2((coord.x + 0.5) / uSize, (evenIdx + 0.5) / uSize);

    vec2 uvOdd = uHorizontal > 0.5
      ? vec2((oddIdx + 0.5) / uSize, (coord.y + 0.5) / uSize)
      : vec2((coord.x + 0.5) / uSize, (oddIdx + 0.5) / uSize);

    vec4 evenVal = texture2D(uInput, uvEven);
    vec4 oddVal = texture2D(uInput, uvOdd);

    // Twiddle factor for inverse FFT (+2*pi)
    float angle = (TWO_PI * mod(idx, uSubSize)) / uSubSize;
    vec2 twiddle = vec2(cos(angle), sin(angle));

    vec2 resRG = evenVal.rg + cMul(twiddle, oddVal.rg);
    vec2 resBA = evenVal.ba + cMul(twiddle, oddVal.ba);

    gl_FragColor = vec4(resRG, resBA);
  }
`;

// Post-IFFT Assembly Shader: applies alternating sign permutation and computes
// exact central-difference slopes & Jacobian crest-folding for foam!
const ASSEMBLE_DISP_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFftTex;
  uniform float uSize;
  uniform float uLength;

  varying vec2 vUv;

  vec3 readDisp(vec2 cell) {
    vec2 wrapped = mod(cell + uSize, uSize);
    vec4 v = texture2D(uFftTex, (wrapped + 0.5) / uSize);
    float perm = mod(wrapped.x + wrapped.y, 2.0) < 0.5 ? 1.0 : -1.0;
    // Normalize unnormalized 2D IFFT by 1/uSize; v.r = height, v.b = Dx, v.a = Dz
    return clamp(vec3(v.b, v.r, v.a) * (perm / uSize), vec3(-4.5), vec3(4.5));
  }

  void main() {
    vec2 cell = floor(vUv * uSize);
    vec3 c = readDisp(cell);
    vec3 px = readDisp(cell + vec2(1.0, 0.0));
    vec3 mx = readDisp(cell - vec2(1.0, 0.0));
    vec3 pz = readDisp(cell + vec2(0.0, 1.0));
    vec3 mz = readDisp(cell - vec2(0.0, 1.0));

    float inv2Dx = uSize / (2.0 * uLength);
    float dDx_dx = (px.x - mx.x) * inv2Dx;
    float dDz_dz = (pz.z - mz.z) * inv2Dx;
    float dDx_dz = (pz.x - mz.x) * inv2Dx;
    float dDz_dx = (px.z - mx.z) * inv2Dx;

    float jacobian = (1.0 + dDx_dx) * (1.0 + dDz_dz) - dDx_dz * dDz_dx;
    float folding = clamp(1.0 - jacobian, 0.0, 2.0);

    gl_FragColor = vec4(c.x, c.y, c.z, folding);
  }
`;

const ASSEMBLE_SLOPE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uDispTex;
  uniform float uSize;
  uniform float uLength;

  varying vec2 vUv;

  void main() {
    float texel = 1.0 / uSize;
    vec4 c = texture2D(uDispTex, vUv);
    float hxP = texture2D(uDispTex, vUv + vec2(texel, 0.0)).y;
    float hxM = texture2D(uDispTex, vUv - vec2(texel, 0.0)).y;
    float hzP = texture2D(uDispTex, vUv + vec2(0.0, texel)).y;
    float hzM = texture2D(uDispTex, vUv - vec2(0.0, texel)).y;

    float inv2Dx = uSize / (2.0 * uLength);
    float sx = (hxP - hxM) * inv2Dx;
    float sz = (hzP - hzM) * inv2Dx;

    gl_FragColor = vec4(sx, sz, c.a, 1.0);
  }
`;

interface FftCascade {
  length: number;
  ampScale: number;
  noiseTex: THREE.DataTexture;
  pingA: THREE.WebGLRenderTarget;
  pingB: THREE.WebGLRenderTarget;
  dispRT: THREE.WebGLRenderTarget;
  prevDispRT: THREE.WebGLRenderTarget;
  slopeRT: THREE.WebGLRenderTarget;
}

/**
 * Unified Multi-Scale Ocean Wave Spectrum Manager:
 * - Always maintains a 24-component JONSWAP directional Gerstner wave bank with
 *   fixed wavevectors & fixed dispersion speeds (guaranteeing ZERO phase jump across transitions).
 * - On High quality with float render target support, additionally runs a real-time
 *   2-cascade GPU WebGL2 Stockham FFT ocean solver (173m + 29.7m tiles) while retaining
 *   previous-frame displacement maps for exact coastal spectral horizontal velocity.
 */
export class WaveSpectrum {
  public readonly wavesA: THREE.Vector4[] = [];
  public readonly wavesB: THREE.Vector4[] = [];
  public activeWaveCount = MAX_GERSTNER_WAVES;
  public fftAvailable = false;
  public fftEnabled = false;

  private readonly baseWaves: BaseWaveDef[] = [];
  private readonly fftSize: number;
  private cascades: FftCascade[] = [];
  private lastFftTime = -999;
  private lastFftDt = 0;
  private fftInitialized = false;

  private quadScene: THREE.Scene | null = null;
  private quadCamera: THREE.OrthographicCamera | null = null;
  private quadMesh: THREE.Mesh | null = null;
  private spectrumMat: THREE.ShaderMaterial | null = null;
  private butterflyMat: THREE.ShaderMaterial | null = null;
  private assembleDispMat: THREE.ShaderMaterial | null = null;
  private assembleSlopeMat: THREE.ShaderMaterial | null = null;
  private fallbackTex: THREE.DataTexture;

  constructor(supportsFloatRT: boolean, fftSize = 128) {
    this.fftSize = fftSize;
    this.fftAvailable = supportsFloatRT;

    // 1x1 zero fallback texture when FFT is disabled on Medium/Low tiers
    this.fallbackTex = new THREE.DataTexture(
      new Float32Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.fallbackTex.needsUpdate = true;

    this.initBaseWaveBank();
  }

  public get dispTex0(): THREE.Texture {
    return this.cascades[0]?.dispRT.texture ?? this.fallbackTex;
  }

  public get prevDispTex0(): THREE.Texture {
    return this.cascades[0]?.prevDispRT.texture ?? this.fallbackTex;
  }

  public get slopeTex0(): THREE.Texture {
    return this.cascades[0]?.slopeRT.texture ?? this.fallbackTex;
  }

  public get dispTex1(): THREE.Texture {
    return this.cascades[1]?.dispRT.texture ?? this.fallbackTex;
  }

  public get prevDispTex1(): THREE.Texture {
    return this.cascades[1]?.prevDispRT.texture ?? this.fallbackTex;
  }

  public get slopeTex1(): THREE.Texture {
    return this.cascades[1]?.slopeRT.texture ?? this.fallbackTex;
  }

  public get prevFftDt(): number {
    return this.fftEnabled ? this.lastFftDt : 0;
  }

  public resetFftHistory(): void {
    this.fftInitialized = false;
    this.lastFftTime = -999;
    this.lastFftDt = 0;
  }

  public setMode(useFft: boolean, waveCount: number): void {
    const nextEnabled = useFft && this.fftAvailable;
    if (nextEnabled && !this.cascades.length) this.initGpuFft();
    if (nextEnabled !== this.fftEnabled) {
      this.resetFftHistory();
    }
    this.fftEnabled = nextEnabled;
    this.activeWaveCount = Math.min(MAX_GERSTNER_WAVES, Math.max(6, waveCount));
  }

  private initBaseWaveBank(): void {
    // Deterministic PRNG for non-repeating wave angles & initial phases (fixed seed -> zero per-frame jitter)
    let seed = 133791;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Scale A: 8 long-period oceanic Swells (19.7m - 84.3m) with closely paired irrational ratios
    // to generate natural dispersive wave-group beating without uniform breathing!
    const swellLengths = [84.3, 71.9, 53.7, 46.1, 34.9, 29.3, 23.7, 19.7];
    const swellAngles = [0.24, 0.39, -0.14, 0.58, 0.06, -0.34, 0.72, -0.52];

    for (let i = 0; i < swellLengths.length; i++) {
      const wl = swellLengths[i];
      const ang = swellAngles[i];
      const k = (Math.PI * 2) / wl;
      const omega = Math.sqrt(GRAVITY * k);
      this.baseWaves.push({
        dirX: Math.sin(ang),
        dirZ: Math.cos(ang), // +Z travels shoreward toward coastal viewer
        angle: ang,
        wavelength: wl,
        k,
        omega,
        phase0: rand() * Math.PI * 2,
        isSwell: true,
        baseWeight: 1.05 - i * 0.085,
      });
    }

    // Scale B: 16 Wind-driven Gravity Waves (1.43m - 16.9m) with strictly non-power-of-two wavelengths
    // and golden-angle directional distribution (NEVER symmetric +-45 or +-90 pairs!)
    const windCount = MAX_GERSTNER_WAVES - swellLengths.length;
    const goldenAngle = 2.399963229728653;

    for (let i = 0; i < windCount; i++) {
      const frac = i / Math.max(1, windCount - 1);
      // Irrational exponential spacing with fixed-seed micro-perturbation
      const wl = 16.9 * Math.pow(1.43 / 16.9, frac) * (0.93 + rand() * 0.14);
      const ang = ((i * goldenAngle + 0.37) % (Math.PI * 2)) - Math.PI;
      const k = (Math.PI * 2) / wl;
      const omega = Math.sqrt(GRAVITY * k);

      this.baseWaves.push({
        dirX: Math.sin(ang),
        dirZ: Math.cos(ang),
        angle: ang,
        wavelength: wl,
        k,
        omega,
        phase0: rand() * Math.PI * 2,
        isSwell: false,
        baseWeight: Math.pow(wl / 16.9, 0.68),
      });
    }

    for (let i = 0; i < MAX_GERSTNER_WAVES; i++) {
      const bw = this.baseWaves[i];
      this.wavesA.push(new THREE.Vector4(bw.dirX, bw.dirZ, bw.wavelength, 0));
      this.wavesB.push(
        new THREE.Vector4(0, bw.omega, bw.phase0, bw.isSwell ? 1 : 0)
      );
    }
  }

  private createGaussianNoiseTexture(size: number, seedInit: number): THREE.DataTexture {
    let s = seedInit >>> 0;
    const rand = (): number => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return Math.max(1e-6, s / 4294967296);
    };

    const data = new Float32Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      // Box-Muller transform for standard normal complex noise
      const u1 = rand();
      const u2 = rand();
      const r = Math.sqrt(-2.0 * Math.log(u1));
      const theta = 2.0 * Math.PI * u2;
      data[i * 4 + 0] = r * Math.cos(theta);
      data[i * 4 + 1] = r * Math.sin(theta);
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 1;
    }

    const tex = new THREE.DataTexture(
      data,
      size,
      size,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  private createFftRenderTarget(
    size: number,
    linearFilter: boolean
  ): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(size, size, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: linearFilter ? THREE.LinearFilter : THREE.NearestFilter,
      magFilter: linearFilter ? THREE.LinearFilter : THREE.NearestFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  private initGpuFft(): void {
    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.spectrumMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SPECTRUM_FRAG,
      uniforms: {
        uNoiseTex: { value: null },
        uSize: { value: this.fftSize },
        uLength: { value: 173.0 },
        uTime: { value: 0 },
        uWindSpeed: { value: 6.0 },
        uWindDir: { value: new THREE.Vector2(0.4, 0.9) },
        uAmpScale: { value: 1.0 },
        uChoppiness: { value: 0.9 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.butterflyMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FFT_BUTTERFLY_FRAG,
      uniforms: {
        uInput: { value: null },
        uSize: { value: this.fftSize },
        uSubSize: { value: 2 },
        uHorizontal: { value: 1 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.assembleDispMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: ASSEMBLE_DISP_FRAG,
      uniforms: {
        uFftTex: { value: null },
        uSize: { value: this.fftSize },
        uLength: { value: 173.0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.assembleSlopeMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: ASSEMBLE_SLOPE_FRAG,
      uniforms: {
        uDispTex: { value: null },
        uSize: { value: this.fftSize },
        uLength: { value: 173.0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quadMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      this.spectrumMat
    );
    this.quadScene.add(this.quadMesh);

    // Two non-commensurate cascades (173.0m & 29.7m) prevent visible tile repetition
    const configs = [
      { length: 173.0, ampScale: 1.15, seed: 42197 },
      { length: 29.7, ampScale: 0.42, seed: 98317 },
    ];

    this.cascades = configs.map((cfg) => ({
      length: cfg.length,
      ampScale: cfg.ampScale,
      noiseTex: this.createGaussianNoiseTexture(this.fftSize, cfg.seed),
      pingA: this.createFftRenderTarget(this.fftSize, false),
      pingB: this.createFftRenderTarget(this.fftSize, false),
      dispRT: this.createFftRenderTarget(this.fftSize, true),
      prevDispRT: this.createFftRenderTarget(this.fftSize, true),
      slopeRT: this.createFftRenderTarget(this.fftSize, true),
    }));
  }

  /**
   * Updates analytical JONSWAP wave amplitudes & runs GPU Stockham FFT passes when enabled.
   * When advanceFft is false (e.g., dt=0 frozen redraw), preserves current & previous FFT displacement maps.
   */
  public update(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    time: number,
    advanceFft = true
  ): void {
    const windSpeed = Math.max(0.5, state.windSpeed);
    const windDirX = Math.sin(state.windDirection);
    const windDirZ = Math.cos(state.windDirection);
    const swellDirX = Math.sin(state.swellDirection);
    const swellDirZ = Math.cos(state.swellDirection);

    // Peak wind wave wavelength scales physically with wind speed & waveLength parameter
    const peakWl = Math.max(
      4.0,
      Math.min(48.0, 0.52 * windSpeed * windSpeed * state.waveLength)
    );
    const windEnergy = Math.pow(THREE.MathUtils.clamp(windSpeed / 11.5, 0.28, 2.35), 1.18);
    // Directional spread exponent: narrow spread -> focused aligned walls; wide spread -> confused choppy sea
    const spreadExp = THREE.MathUtils.clamp(2.8 / Math.max(0.22, state.waveDirectionSpread), 1.1, 6.5);

    // Update fixed-k Gerstner wave amplitudes smoothly (zero phase jumps!)
    let totalSteepBudget = 0;
    for (let i = 0; i < MAX_GERSTNER_WAVES; i++) {
      const bw = this.baseWaves[i];

      let amp: number;
      if (bw.isSwell) {
        // Independent oceanic swell direction & inertia!
        const swellAlign = bw.dirX * swellDirX + bw.dirZ * swellDirZ;
        const swellDirFactor = 0.22 + 0.78 * Math.pow(Math.max(0, swellAlign * 0.5 + 0.5), 2.4);
        amp =
          0.145 *
          bw.baseWeight *
          state.swellStrength *
          state.swellAmplitude *
          (0.68 + 0.32 * state.waveHeight) *
          swellDirFactor;
      } else {
        // JONSWAP-inspired directional spreading around local wind direction
        const windAlign = bw.dirX * windDirX + bw.dirZ * windDirZ;
        const windDirFactor = 0.08 + 0.92 * Math.pow(Math.max(0, windAlign * 0.5 + 0.5), spreadExp);
        const logRatio = Math.log(bw.wavelength / peakWl);
        const spectralEnv = Math.exp(-0.46 * logRatio * logRatio);
        amp =
          0.092 *
          bw.baseWeight *
          (0.42 + 0.58 * spectralEnv) *
          state.waveHeight *
          state.windWaveAmplitude *
          windEnergy *
          windDirFactor;
      }

      // Compute horizontal steepness Q_i bounded safely so waves form sculptural walls & crests without folding/inverting
      // (Vertical wave height `amp` is preserved 100%!)
      const rawSteep =
        bw.k * amp * (bw.isSwell ? 0.78 : 1.32) * (0.46 + state.waveSteepness * 0.96);
      const steep = Math.min(rawSteep, 0.26);
      totalSteepBudget += steep;

      this.wavesA[i].w = amp;
      this.wavesB[i].x = steep;
    }

    // Bound cumulative horizontal steepness cleanly so constructive wave interference never folds vertices (J > 0.25)
    if (totalSteepBudget > 1.48) {
      const scale = 1.48 / totalSteepBudget;
      for (let i = 0; i < MAX_GERSTNER_WAVES; i++) {
        this.wavesB[i].x *= scale;
      }
    }

    // Run GPU Stockham FFT cascades on High quality (skip on dt=0 frozen redraw once initialized!)
    if (
      this.fftEnabled &&
      (advanceFft || !this.fftInitialized) &&
      this.quadScene &&
      this.quadCamera &&
      this.quadMesh &&
      this.spectrumMat &&
      this.butterflyMat &&
      this.assembleDispMat &&
      this.assembleSlopeMat
    ) {
      this.runGpuFft(renderer, state, time, windDirX, windDirZ);
    }
  }

  private runGpuFft(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    time: number,
    windDirX: number,
    windDirZ: number
  ): void {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    const dtFft = time - this.lastFftTime;
    const isContinuous =
      this.fftInitialized && dtFft > 1e-5 && dtFft < 1.5;

    const stages = Math.round(Math.log2(this.fftSize));
    const quadMesh = this.quadMesh!;
    const quadScene = this.quadScene!;
    const quadCamera = this.quadCamera!;
    const specMat = this.spectrumMat!;
    const bMat = this.butterflyMat!;
    const dispMat = this.assembleDispMat!;
    const slopeMat = this.assembleSlopeMat!;

    const fftWind = Math.max(4.0, state.windSpeed * 1.05);
    const chop = 0.34 + state.waveSteepness * 0.60;

    for (let cIdx = 0; cIdx < this.cascades.length; cIdx++) {
      const cascade = this.cascades[cIdx];

      if (isContinuous) {
        // Ping-pong previous FFT displacement target so coastal surface pass has exact rest-coord FFT velocity
        const tmp = cascade.prevDispRT;
        cascade.prevDispRT = cascade.dispRT;
        cascade.dispRT = tmp;
      }

      // 1. Spectrum evolution pass
      specMat.uniforms.uNoiseTex.value = cascade.noiseTex;
      specMat.uniforms.uLength.value = cascade.length;
      specMat.uniforms.uTime.value = time;
      specMat.uniforms.uWindSpeed.value = fftWind;
      specMat.uniforms.uWindDir.value.set(windDirX, windDirZ);
      specMat.uniforms.uAmpScale.value =
        cascade.ampScale * state.waveHeight * (cIdx === 0 ? 0.55 + 0.45 * state.swellStrength : 1.0);
      specMat.uniforms.uChoppiness.value = chop;

      quadMesh.material = specMat;
      renderer.setRenderTarget(cascade.pingA);
      renderer.render(quadScene, quadCamera);

      // 2. Horizontal Stockham IFFT stages
      let src = cascade.pingA;
      let dst = cascade.pingB;
      quadMesh.material = bMat;
      bMat.uniforms.uHorizontal.value = 1.0;

      for (let s = 1; s <= stages; s++) {
        bMat.uniforms.uInput.value = src.texture;
        bMat.uniforms.uSubSize.value = 1 << s;
        renderer.setRenderTarget(dst);
        renderer.render(quadScene, quadCamera);
        const tmp = src;
        src = dst;
        dst = tmp;
      }

      // 3. Vertical Stockham IFFT stages
      bMat.uniforms.uHorizontal.value = 0.0;
      for (let s = 1; s <= stages; s++) {
        bMat.uniforms.uInput.value = src.texture;
        bMat.uniforms.uSubSize.value = 1 << s;
        renderer.setRenderTarget(dst);
        renderer.render(quadScene, quadCamera);
        const tmp = src;
        src = dst;
        dst = tmp;
      }

      // 4. Assemble displacement + Jacobian folding
      dispMat.uniforms.uFftTex.value = src.texture;
      dispMat.uniforms.uLength.value = cascade.length;
      quadMesh.material = dispMat;
      renderer.setRenderTarget(cascade.dispRT);
      renderer.render(quadScene, quadCamera);

      if (!isContinuous) {
        // Cold start / seek: sync prevDispRT == dispRT -> zero startup velocity spike
        renderer.setRenderTarget(cascade.prevDispRT);
        renderer.render(quadScene, quadCamera);
      }

      // 5. Assemble central-difference slopes
      slopeMat.uniforms.uDispTex.value = cascade.dispRT.texture;
      slopeMat.uniforms.uLength.value = cascade.length;
      quadMesh.material = slopeMat;
      renderer.setRenderTarget(cascade.slopeRT);
      renderer.render(quadScene, quadCamera);
    }

    this.lastFftTime = time;
    this.lastFftDt = isContinuous ? dtFft : 0;
    this.fftInitialized = true;

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Fast CPU approximation of macro ocean height at (x, z) for SeaSpray emission.
   */
  public sampleHeightCPU(x: number, z: number, time: number): number {
    let h = 0;
    const count = Math.min(8, this.activeWaveCount);
    for (let i = 0; i < count; i++) {
      const a = this.wavesA[i];
      const b = this.wavesB[i];
      if (a.w < 0.001) continue;
      const k = (Math.PI * 2) / a.z;
      const phase = (a.x * x + a.y * z) * k - b.y * time + b.z;
      h += a.w * Math.sin(phase);
    }
    return h;
  }

  public dispose(): void {
    this.fallbackTex.dispose();
    for (const c of this.cascades) {
      c.noiseTex.dispose();
      c.pingA.dispose();
      c.pingB.dispose();
      c.dispRT.dispose();
      c.prevDispRT.dispose();
      c.slopeRT.dispose();
    }
    this.cascades = [];
    this.quadMesh?.geometry.dispose();
    this.spectrumMat?.dispose();
    this.butterflyMat?.dispose();
    this.assembleDispMat?.dispose();
    this.assembleSlopeMat?.dispose();
  }
}
