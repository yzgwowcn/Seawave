import * as THREE from 'three';
import { EnvironmentState, kelvinToTint } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';

const RAIN_VERT = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec4 aParams; // x = speed, y = phase, z = sizeScale, w = threshold

  uniform float uTime;
  uniform float uRainIntensity;
  uniform float uWindSpeed;
  uniform vec2 uWindDir;
  uniform vec2 uRainDir;
  uniform vec3 uCameraPos;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vDist;

  void main() {
    vUv = uv;

    // Smoothly spawn more drops as rainIntensity grows (zero popping)
    float activeMask = smoothstep(aParams.w - 0.08, aParams.w + 0.04, uRainIntensity);
    if (activeMask < 0.005) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      return;
    }

    float fallSpeed = (14.5 + aParams.x * 7.5) * (0.85 + uRainIntensity * 0.35);
    vec3 windVel = vec3(
      uWindDir.x * uWindSpeed * 0.45 + uRainDir.x * 11.0,
      -fallSpeed,
      uWindDir.y * uWindSpeed * 0.45 + uRainDir.y * 11.0
    );

    // Wrap particles seamlessly inside a 3D coastal volume in front of the camera
    float boxH = 26.0;
    float boxW = 64.0;
    float boxD = 56.0;

    vec3 pos = aOrigin + windVel * (uTime + aParams.y * 10.0);
    pos.x = mod(pos.x + boxW * 0.5, boxW) - boxW * 0.5;
    pos.y = mod(pos.y, boxH) - 1.2;
    pos.z = 8.5 - mod(8.5 - pos.z, boxD);

    vec3 toCam = normalize(uCameraPos - pos);
    vec3 velDir = normalize(windVel);
    vec3 side = normalize(cross(toCam, velDir));

    float dist = length(pos - uCameraPos);
    vDist = dist;

    // Perspective-aware width & natural shutter-angle streak length:
    // Shorten near-camera streaks (< 10m) and add strong per-drop length & opacity variation to prevent uniform parallel white lines!
    float lenJitter = 0.38 + 0.95 * fract(aParams.x * 7.13 + aParams.y * 3.71);
    float nearShorten = mix(0.46, 1.0, smoothstep(2.2, 11.0, dist));
    float width = (0.0095 + dist * 0.00072) * aParams.z;
    float streakLen = (0.24 + fallSpeed * 0.013 + uWindSpeed * 0.009) * aParams.z * lenJitter * nearShorten;

    vec3 worldPos = pos + side * (position.x * width) + velDir * (position.y * streakLen);

    // Distance-based clarity & opacity: varied translucent near drops, melting into misty rain curtain in distance
    float opacityVar = 0.32 + 0.68 * fract(aParams.y * 11.3 + aParams.z * 5.7);
    float nearFade = smoothstep(2.2, 5.8, dist);
    float farFade = 1.0 - smoothstep(18.0, 50.0, dist);
    float groundFade = smoothstep(-0.2, 0.8, pos.y);
    vAlpha = activeMask * nearFade * farFade * groundFade * opacityVar * (0.15 + 0.22 * uRainIntensity);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const RAIN_FRAG = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vDist;

  void main() {
    // Smooth gaussian cross-section prevents aliased dashed-pixel breakup
    float dx = (vUv.x - 0.5) * 2.0;
    float across = exp(-dx * dx * 4.2);
    float along = smoothstep(0.0, 0.26, vUv.y) * smoothstep(1.0, 0.48, vUv.y);
    float shape = across * along;
    float alpha = shape * vAlpha;
    if (alpha < 0.0025) discard;

    // Distant drops soften and blend seamlessly into misty rain curtain
    vec3 col = mix(vec3(0.46, 0.54, 0.62), vec3(0.38, 0.45, 0.52), smoothstep(10.0, 42.0, vDist)) * uColorTempTint;
    col += vec3(0.72, 0.84, 1.0) * uLightningFlash * 1.45;

    alpha *= mix(1.0, 0.36, smoothstep(7.0, 38.0, vDist));

    gl_FragColor = vec4(col, alpha);
  }
`;

// Subtle micro-plume spray droplets popping briefly where raindrops strike the foreground water
const SPLASH_VERT = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec3 aParams; // x = rate, y = phase, z = threshold

  uniform float uTime;
  uniform float uRainIntensity;
  uniform vec3 uCameraPos;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vLife;

  void main() {
    vUv = uv;
    float activeMask = smoothstep(aParams.z - 0.1, aParams.z + 0.05, uRainIntensity);
    if (activeMask < 0.01) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      return;
    }

    float t = fract(uTime * aParams.x + aParams.y);
    vLife = t;

    // Brief delicate vertical mist kick-up (4-7cm tall, right on water surface)
    float pop = sin(t * 3.14159265);
    vec3 center = aOrigin + vec3(0.0, pop * 0.045, 0.0);

    vec3 toCam = normalize(uCameraPos - center);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
    vec3 up = cross(toCam, right);

    float width = 0.042 + t * 0.038;
    float height = 0.065 * pop + 0.02;
    vec3 worldPos = center + right * (position.x * width) + up * (position.y * height);

    float dist = length(center - uCameraPos);
    float fade = smoothstep(2.5, 4.5, dist) * (1.0 - smoothstep(8.0, 18.0, dist));
    vAlpha = activeMask * pop * fade * 0.18;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPLASH_FRAG = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vLife;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    // Soft upward droplet mist tuft (never a hard ring/donut!)
    float d = length(vec2(p.x * 1.15, p.y * 0.95 + 0.18));
    float tuft = exp(-d * d * 5.2) * smoothstep(-1.0, -0.35, p.y);
    float alpha = tuft * vAlpha;
    if (alpha < 0.004) discard;

    vec3 col = vec3(0.55, 0.62, 0.68) * uColorTempTint + vec3(0.65, 0.8, 1.0) * uLightningFlash;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * GPU-Instanced 3D Raindrop Particles + Ocean Surface Micro-Splashes.
 * Driven purely on the GPU by wind speed, wind direction, gravity, and rain intensity.
 */
export class Rain {
  public readonly group = new THREE.Group();

  private rainMesh: THREE.Mesh;
  private splashMesh: THREE.Mesh;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly splashMat: THREE.ShaderMaterial;
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor(profile: QualityProfile) {
    this.rainMat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uRainIntensity: { value: 0 },
        uWindSpeed: { value: 4.2 },
        uWindDir: { value: new THREE.Vector2(0.4, 0.9) },
        uRainDir: { value: new THREE.Vector2(0.1, 0.05) },
        uCameraPos: { value: new THREE.Vector3() },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uLightningFlash: { value: 0 },
      },
    });

    this.splashMat = new THREE.ShaderMaterial({
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uRainIntensity: { value: 0 },
        uCameraPos: { value: new THREE.Vector3() },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uLightningFlash: { value: 0 },
      },
    });

    this.rainMesh = new THREE.Mesh(this.buildRainGeometry(profile.rainCount), this.rainMat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 6;

    this.splashMesh = new THREE.Mesh(
      this.buildSplashGeometry(Math.floor(profile.rainCount * 0.22)),
      this.splashMat
    );
    this.splashMesh.frustumCulled = false;
    this.splashMesh.renderOrder = 5;

    this.group.add(this.rainMesh);
    this.group.add(this.splashMesh);
  }

  private buildRainGeometry(count: number): THREE.InstancedBufferGeometry {
    const base = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedBufferGeometry();
    inst.index = base.index;
    inst.attributes.position = base.attributes.position;
    inst.attributes.uv = base.attributes.uv;
    inst.instanceCount = count;

    const origins = new Float32Array(count * 3);
    const params = new Float32Array(count * 4);

    let seed = 77123;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      // Slightly denser in foreground-midground for rich depth parallax
      const zBias = Math.pow(rand(), 1.25);
      origins[i * 3 + 0] = (rand() - 0.5) * 64.0;
      origins[i * 3 + 1] = rand() * 26.0;
      origins[i * 3 + 2] = 8.0 - zBias * 54.0;

      params[i * 4 + 0] = rand(); // speed jitter
      params[i * 4 + 1] = rand(); // phase offset
      params[i * 4 + 2] = 0.72 + rand() * 0.65; // thickness/length variation
      params[i * 4 + 3] = rand() * 0.96; // intensity activation threshold
    }

    inst.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
    inst.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
    base.dispose();
    return inst;
  }

  private buildSplashGeometry(count: number): THREE.InstancedBufferGeometry {
    const base = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedBufferGeometry();
    inst.index = base.index;
    inst.attributes.position = base.attributes.position;
    inst.attributes.uv = base.attributes.uv;
    inst.instanceCount = count;

    const origins = new Float32Array(count * 3);
    const params = new Float32Array(count * 3);

    let seed = 99401;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      const zDist = 3.5 + Math.pow(rand(), 1.35) * 22.0;
      origins[i * 3 + 0] = (rand() - 0.5) * (zDist * 1.45);
      origins[i * 3 + 1] = 0.04;
      origins[i * 3 + 2] = 8.2 - zDist;

      params[i * 3 + 0] = 2.4 + rand() * 2.2;
      params[i * 3 + 1] = rand();
      params[i * 3 + 2] = rand() * 0.95;
    }

    inst.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
    inst.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 3));
    base.dispose();
    return inst;
  }

  public applyQuality(profile: QualityProfile): void {
    const oldRain = this.rainMesh.geometry;
    this.rainMesh.geometry = this.buildRainGeometry(profile.rainCount);
    oldRain.dispose();

    const oldSplash = this.splashMesh.geometry;
    this.splashMesh.geometry = this.buildSplashGeometry(
      Math.floor(profile.rainCount * 0.22)
    );
    oldSplash.dispose();
  }

  public update(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number
  ): void {
    const active = state.rainIntensity > 0.01;
    this.group.visible = active;
    if (!active) return;

    kelvinToTint(state.colorTemperature, this.colorTint);
    this.colorTint.multiplyScalar(.077+.923*THREE.MathUtils.smoothstep(state.sunElevation,-9,8));
    this.windDirVec.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );

    const ru = this.rainMat.uniforms;
    ru.uTime.value = time;
    ru.uRainIntensity.value = state.rainIntensity;
    ru.uWindSpeed.value = state.windSpeed;
    ru.uWindDir.value.copy(this.windDirVec);
    ru.uRainDir.value.copy(state.rainDirection);
    ru.uCameraPos.value.copy(cameraPos);
    ru.uColorTempTint.value.copy(this.colorTint);
    ru.uLightningFlash.value = state.lightningFlash;

    const su = this.splashMat.uniforms;
    su.uTime.value = time;
    su.uRainIntensity.value = state.rainIntensity;
    su.uCameraPos.value.copy(cameraPos);
    su.uColorTempTint.value.copy(this.colorTint);
    su.uLightningFlash.value = state.lightningFlash;
  }

  public dispose(): void {
    this.rainMesh.geometry.dispose();
    this.splashMesh.geometry.dispose();
    this.rainMat.dispose();
    this.splashMat.dispose();
  }
}
