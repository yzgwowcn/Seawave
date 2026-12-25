import * as THREE from 'three';
import { EnvironmentState, kelvinToTint } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { COASTAL_ROCKS } from '../ocean/Shoreline';

const SPRAY_VERT = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec4 aParams; // x = lifeSpeed, y = phase, z = baseSize, w = threshold

  uniform float uTime;
  uniform float uSprayIntensity;
  uniform float uWindSpeed;
  uniform vec2 uWindDir;
  uniform float uWaveHeight;
  uniform vec3 uCameraPos;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vLife;

  void main() {
    vUv = uv;

    float sprayMask = smoothstep(aParams.w - 0.14, aParams.w + 0.08, uSprayIntensity);
    if (sprayMask < 0.005) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      return;
    }

    float t = fract(uTime * aParams.x * (0.65 + uWindSpeed * 0.032) + aParams.y);
    vLife = t;

    // Wind-driven spindrift drift low over breaking wave crests & rocks
    vec2 drift = uWindDir * (t * (2.2 + uWindSpeed * 0.38));
    float lift = sin(t * 3.14159265) * (0.28 + uWaveHeight * 0.26) + t * 0.14;
    float swirl = sin(uTime * 0.9 + aParams.y * 12.0) * 0.25 * t;

    vec3 center = vec3(
      aOrigin.x + drift.x + swirl,
      aOrigin.y + lift,
      aOrigin.z + drift.y
    );

    vec3 toCam = normalize(uCameraPos - center);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
    vec3 up = cross(toCam, right);

    // Horizontally elongated wind-blown sea mist streaks (never giant white fog walls)
    float size = aParams.z * (0.45 + t * 0.95) * (0.65 + uSprayIntensity * 0.30);
    vec3 worldPos = center + right * (position.x * size * 1.55) + up * (position.y * size * 0.42);

    float lifeFade = smoothstep(0.0, 0.18, t) * smoothstep(1.0, 0.28, t);
    float dist = length(center - uCameraPos);
    float distFade = smoothstep(3.5, 9.0, dist) * (1.0 - smoothstep(38.0, 115.0, dist));

    vAlpha = sprayMask * lifeFade * distFade * clamp(0.022 + uSprayIntensity * 0.032, 0.0, 0.062);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPRAY_FRAG = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform float uSunIntensity;
  uniform float uCloudCoverage;
  uniform float uLightningFlash;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vLife;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    float radial = pow(1.0 - r2, 2.8);
    float wisp = 0.65 + 0.35 * sin(p.x * 6.5 + vLife * 4.5) * cos(p.y * 4.5 - vLife * 3.0);
    float alpha = radial * wisp * vAlpha;
    if (alpha < 0.002) discard;

    float daylight = mix(0.68, 0.26, smoothstep(0.35, 0.95, uCloudCoverage));
    vec3 col = vec3(0.62, 0.70, 0.78) * daylight * (0.60 + 0.40 * clamp(uSunIntensity, 0.2, 1.4)) * uColorTempTint;
    col += vec3(0.62, 0.78, 1.0) * uLightningFlash * 0.95;

    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * GPU-Instanced Wind-Blown Sea Spray & Coastal Rock Spindrift Mist.
 */
export class SeaSpray {
  public readonly mesh: THREE.Mesh;

  private readonly material: THREE.ShaderMaterial;
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor(profile: QualityProfile) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: SPRAY_VERT,
      fragmentShader: SPRAY_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uSprayIntensity: { value: 0.05 },
        uWindSpeed: { value: 4.2 },
        uWindDir: { value: new THREE.Vector2(0.4, 0.9) },
        uWaveHeight: { value: 0.7 },
        uCameraPos: { value: new THREE.Vector3() },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uSunIntensity: { value: 1.3 },
        uCloudCoverage: { value: 0.25 },
        uLightningFlash: { value: 0 },
      },
    });

    this.mesh = new THREE.Mesh(
      this.buildSprayGeometry(profile.sprayCount),
      this.material
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  private buildSprayGeometry(count: number): THREE.InstancedBufferGeometry {
    const base = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedBufferGeometry();
    inst.index = base.index;
    inst.attributes.position = base.attributes.position;
    inst.attributes.uv = base.attributes.uv;
    inst.instanceCount = count;

    const origins = new Float32Array(count * 3);
    const params = new Float32Array(count * 4);

    let seed = 55109;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      // 25% of spray puffs originate on the seaward/windward collision face of coastal rocks
      if (i < count * 0.25 && COASTAL_ROCKS.length > 0) {
        const rock = COASTAL_ROCKS[i % COASTAL_ROCKS.length];
        // Bias angle toward seaward/windward face (-Z: -PI*0.85 .. -PI*0.15)
        const ang = -Math.PI * (0.15 + rand() * 0.70);
        const rad = rock.radius * (0.82 + rand() * 0.42);
        origins[i * 3 + 0] = rock.x + Math.cos(ang) * rad;
        origins[i * 3 + 1] = 0.06 + rand() * 0.22;
        origins[i * 3 + 2] = rock.z + Math.sin(ang) * rad;

        params[i * 4 + 0] = 0.34 + rand() * 0.26;
        params[i * 4 + 1] = rand();
        params[i * 4 + 2] = 0.52 + rand() * 0.75;
        params[i * 4 + 3] = rand() * 0.72;
      } else {
        // Open-ocean wind-blown spindrift hovering over mid-ground wave crests
        const dist = 8.0 + Math.pow(rand(), 1.35) * 115.0;
        const spreadX = (rand() - 0.5) * dist * 1.65;
        origins[i * 3 + 0] = spreadX;
        origins[i * 3 + 1] = 0.1 + rand() * 0.45;
        origins[i * 3 + 2] = 8.0 - dist;

        params[i * 4 + 0] = 0.16 + rand() * 0.18;
        params[i * 4 + 1] = rand();
        params[i * 4 + 2] = 1.6 + rand() * 3.4;
        params[i * 4 + 3] = 0.12 + rand() * 1.15;
      }
    }

    inst.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
    inst.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
    base.dispose();
    return inst;
  }

  public applyQuality(profile: QualityProfile): void {
    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = this.buildSprayGeometry(profile.sprayCount);
    oldGeo.dispose();
  }

  public update(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number
  ): void {
    const active = state.sprayIntensity > 0.02;
    this.mesh.visible = active;
    if (!active) return;

    kelvinToTint(state.colorTemperature, this.colorTint);
    this.windDirVec.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );

    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uSprayIntensity.value = state.sprayIntensity;
    u.uWindSpeed.value = state.windSpeed;
    u.uWindDir.value.copy(this.windDirVec);
    u.uWaveHeight.value = state.waveHeight;
    u.uCameraPos.value.copy(cameraPos);
    u.uColorTempTint.value.copy(this.colorTint);
    u.uSunIntensity.value = state.sunIntensity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uLightningFlash.value = state.lightningFlash;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
