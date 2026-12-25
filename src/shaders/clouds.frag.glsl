// Photorealism V2 — Multi-Layer Spherical-Shell Volumetric Cloud Dome Fragment Shader
// Features:
// - True spherical Earth-atmosphere shell ray intersection (eliminates horizontal horizon cutoff band!)
// - Multi-altitude clouds: Sculpted 3D Cumulus/Stratocumulus towers (1.3km - 2.75km) + High Cirrus veil (4.4km)
// - 3D Worley cauliflower erosion + curl domain warping for crisp curly edges (no blurry horizontal cotton smear!)
// - Beer-Powder self-shadowing, dual-lobe Henyey-Greenstein silver lining, and sun-occlusion contrast.

uniform float uTime;
uniform vec3 uSunDir;
uniform float uSunIntensity;
uniform float uSkyTurbidity;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudSpeed;
uniform float uFogDensity;
uniform vec2 uWindDir;
uniform vec3 uColorTempTint;
uniform float uLightningFlash;
uniform vec3 uLightningDir;
uniform int uCloudSteps;

varying vec3 vWorldDir;

float ign(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

// Spherical Earth-shell distance from sea-level observer to altitude `h` meters along unit ray `dir`
const float EARTH_RADIUS = 6360000.0;
const float CLOUD_BOTTOM = 1320.0;
const float CLOUD_TOP = 2780.0;
const float CIRRUS_ALT = 4600.0;

float intersectSphericalShell(float dirY, float altitude) {
  float b = EARTH_RADIUS * max(dirY, 0.0);
  float c = altitude * (2.0 * EARTH_RADIUS + altitude);
  return sqrt(b * b + c) - b;
}

float sampleCumulusDensity(vec3 p, float heightFrac) {
  // Subtle upper-level wind shear tilts cloud turrets naturally downwind
  vec2 shear = uWindDir * (pow(heightFrac, 1.4) * 210.0);
  vec2 windOffset = uWindDir * (uTime * (20.0 + uCloudSpeed * 54.0));

  // Near-isotropic 3D scale (no extreme horizontal stretching!) preserves crisp billowing 3D cloud volumes
  vec3 q = vec3(
    (p.x - windOffset.x + shear.x) * 0.000245,
    heightFrac * 1.15,
    (p.z - windOffset.y + shear.y) * 0.000245
  );

  // Realistic cumulus vertical envelope: crisp flat condensation base, tall rounded cauliflower turrets
  float baseEnvelope = smoothstep(0.0, 0.11, heightFrac) * smoothstep(1.0, 0.28, heightFrac);
  if (baseEnvelope < 0.004) return 0.0;

  // Macro cloud cluster map + mid-altitude stratocumulus shelf variation
  float macroCluster = fbm2D(q.xz * 0.82 + vec2(3.7, -2.1));
  float thicknessVar = fbm2D(FBM_ROT * q.xz * 0.44 + vec2(-5.2, 8.4));
  // Local cloud top height varies across clusters (some tall cumulus towers, some lower puffs)
  float localTop = mix(0.48, 1.0, smoothstep(0.25, 0.78, thicknessVar));
  float heightMask = smoothstep(0.0, 0.10, heightFrac) * smoothstep(localTop, localTop * 0.35, heightFrac);
  if (heightMask < 0.004) return 0.0;

  // 3D curl/domain warp for curly turbulent cloud billows
  vec3 warp = vec3(
    valueNoise3D(q * 2.4 + vec3(4.1, 1.7, 7.9)) - 0.5,
    valueNoise3D(q * 2.4 + vec3(9.3, 6.2, 2.5)) - 0.5,
    valueNoise3D(q * 2.4 + vec3(13.7, 3.4, 5.1)) - 0.5
  ) * 0.34;

  float bodyFbm = fbm3D(q * 2.25 + warp);

  // Multi-scale 3D Worley cellular billows + curly fine edge erosion!
  float billowCoarse = 1.0 - worley3D((q + warp * 0.55) * 2.9);
  float billowFine   = 1.0 - worley3D((q + warp * 0.30) * 6.8 + vec3(0.0, -uTime * 0.012, 0.0));
  float wispyCurl    = valueNoise3D((q - warp * 0.4) * 12.5);

  float baseShape = macroCluster * 0.48 + bodyFbm * 0.36 + billowCoarse * 0.24;

  // Erode outer shell with fine Worley cauliflower cells & curly wisps so cloud edges are crisp, never blurry!
  float erosion = (1.0 - billowFine) * 0.18 + (1.0 - wispyCurl) * 0.085;
  float sculpted = baseShape - erosion * (1.15 - baseShape * 0.55);

  float cov = clamp(uCloudCoverage, 0.0, 1.0);
  float threshold = mix(0.66, 0.19, cov);
  // Tighter transition edge in fair weather gives crisp cumulus contours; slightly softer in heavy rain stratus
  float edgeWidth = mix(0.095, 0.20, cov);

  float d = smoothstep(threshold, threshold + edgeWidth, sculpted * (0.84 + 0.30 * heightMask));
  d *= heightMask;

  return clamp(d * uCloudDensity * 1.72, 0.0, 2.0);
}

// High-altitude wispy cirrus / altocumulus layer (~4.6km)
vec4 evaluateHighCirrus(vec3 dir, vec3 sunCol, vec3 skyTopCol, float cosTheta) {
  float cirrusVis = (1.0 - smoothstep(0.62, 0.94, uCloudCoverage)) * clamp(uCloudCoverage * 2.4, 0.0, 1.0);
  if (cirrusVis < 0.01) return vec4(0.0);

  float tCirrus = intersectSphericalShell(dir.y, CIRRUS_ALT);
  if (tCirrus > 42000.0) return vec4(0.0);

  vec2 p = dir.xz * tCirrus * 0.00011 - uWindDir * (uTime * (0.0025 + uCloudSpeed * 0.003));
  vec2 streakWarp = vec2(fbm2D(p * 1.8), fbm2D(FBM_ROT * p * 1.8 + 5.7)) * 0.45;
  // Wind-sheared fibrous cirrus streaks
  vec2 streakUv = vec2(
    dot(p + streakWarp, uWindDir) * 0.85,
    dot(p + streakWarp, vec2(-uWindDir.y, uWindDir.x)) * 2.65
  );
  float f1 = fbm2D(streakUv * 2.1);
  float f2 = ridgedFbm2D(streakUv * 4.3);
  float mask = smoothstep(0.54, 0.86, f1 * 0.68 + f2 * 0.42) * cirrusVis * smoothstep(0.015, 0.16, dir.y);
  float alpha = clamp(mask * 0.28, 0.0, 0.32);
  if (alpha < 0.003) return vec4(0.0);

  float phase = 0.55 + clamp(phaseHG(cosTheta, 0.72) * 2.4, 0.0, 1.8);
  vec3 col = skyTopCol * 0.75 + sunCol * phase * 0.52;
  return vec4(col, alpha);
}

void main() {
  vec3 dir = normalize(vWorldDir);

  if (dir.y <= 0.003 || uCloudCoverage < 0.015 || uCloudDensity < 0.015) {
    discard;
  }

  // Smooth horizon extinction with zero clamp discontinuity!
  float horizonFade = smoothstep(0.003, 0.095, dir.y);

  float tStart = intersectSphericalShell(dir.y, CLOUD_BOTTOM);
  float tEnd = intersectSphericalShell(dir.y, CLOUD_TOP);

  // Cap maximum ray-march distance so all steps concentrate densely in the visible cloud slab (zero stipple noise!)
  float maxShellDist = 36000.0;
  if (tStart > maxShellDist) {
    discard;
  }
  float marchDist = min(tEnd - tStart, 4200.0);

  int steps = clamp(uCloudSteps, 10, 32);
  float stepLen = marchDist / float(steps);
  float jitter = ign(gl_FragCoord.xy);
  float t = tStart + jitter * stepLen;

  float cosTheta = dot(dir, uSunDir);
  float hgForward = phaseHG(cosTheta, 0.78);
  float hgSilver  = phaseHG(cosTheta, 0.36);
  float hgBack    = phaseHG(cosTheta, -0.28);
  float phase = hgForward * 0.48 + hgSilver * 0.34 + hgBack * 0.18;
  float silverLining = 0.42 + clamp(phase * 4.2, 0.0, 3.1);

  vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * max(uSunIntensity, 0.10) * uColorTempTint;
  float sunsetFactor = smoothstep(0.26, 0.015, uSunDir.y);
  float stormFactor = smoothstep(0.85, 1.48, uCloudDensity);

  // Rich sculptural contrast between bright sunlit cloud crowns and deep blue-gray shadowed cloud bases!
  vec3 skyTopCol = mix(
    vec3(0.32, 0.45, 0.62),
    vec3(0.062, 0.082, 0.118),
    stormFactor
  ) * uColorTempTint;
  vec3 cloudBaseCol = mix(
    vec3(0.085, 0.118, 0.175),
    vec3(0.019, 0.026, 0.038),
    stormFactor
  ) * uColorTempTint;

  vec3 sunsetRim = vec3(1.38, 0.45, 0.10) * sunsetFactor * clamp(uSunIntensity, 0.2, 1.6);

  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 32; i++) {
    if (i >= steps || transmittance < 0.018) break;

    vec3 pos = dir * t;
    // Exact altitude above spherical Earth surface
    float alt = length(pos + vec3(0.0, EARTH_RADIUS, 0.0)) - EARTH_RADIUS;
    float heightFrac = clamp((alt - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM), 0.0, 1.0);
    float density = sampleCumulusDensity(pos, heightFrac);

    if (density > 0.004) {
      // Two-tap directional shadow march + multi-scattering octave approximation for deep 3D cloud relief
      vec3 sunPos1 = pos + uSunDir * 145.0;
      float alt1 = length(sunPos1 + vec3(0.0, EARTH_RADIUS, 0.0)) - EARTH_RADIUS;
      float h1 = clamp((alt1 - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM), 0.0, 1.0);
      float d1 = alt1 < CLOUD_TOP ? sampleCumulusDensity(sunPos1, h1) : 0.0;

      vec3 sunPos2 = pos + uSunDir * 420.0;
      float alt2 = length(sunPos2 + vec3(0.0, EARTH_RADIUS, 0.0)) - EARTH_RADIUS;
      float h2 = clamp((alt2 - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM), 0.0, 1.0);
      float d2 = alt2 < CLOUD_TOP ? sampleCumulusDensity(sunPos2, h2) : 0.0;

      float opticalDepthSun = (d1 * 0.58 + d2 * 0.92 + density * 0.28) * (1.28 + stormFactor * 0.85);

      // Dual-octave Beer-Powder multiple scattering: bright silver rims + sculptural internal self-shadows
      float beerPrimary = exp(-opticalDepthSun * 1.85);
      float beerMulti   = exp(-opticalDepthSun * 0.55) * 0.34;
      float powder      = 1.0 - exp(-opticalDepthSun * 3.2);
      float lightEnergy = (beerPrimary + beerMulti) * mix(1.0, 0.42 + 1.15 * powder, 0.68);

      vec3 direct = sunCol * lightEnergy * silverLining * (0.48 + 0.52 * heightFrac);
      // Internal ambient occlusion darkens deep cloud cores & flat undersides
      float coreAO = mix(0.58, 1.0, smoothstep(1.1, 0.05, density));
      vec3 ambient = mix(cloudBaseCol, skyTopCol, smoothstep(0.04, 0.90, heightFrac)) * coreAO;

      float sunFacing = 0.26 + 0.74 * max(0.0, cosTheta * 0.5 + 0.5);
      ambient += sunsetRim * (0.28 + 0.62 * (1.0 - heightFrac)) * sunFacing * (0.20 + 0.80 * beerPrimary);

      if (uLightningFlash > 0.001) {
        float lAlign = pow(max(0.0, dot(dir, normalize(uLightningDir))), 2.4);
        ambient += vec3(0.65, 0.80, 1.0) * uLightningFlash * (0.35 + 1.9 * lAlign) * (0.45 + 0.55 * (1.0 - heightFrac));
      }

      vec3 stepScatter = (direct * 0.82 + ambient * 0.86) * density;
      float stepExtinction = exp(-density * stepLen * 0.0028);

      vec3 integ = (stepScatter - stepScatter * stepExtinction) / max(density, 0.0001);
      accumLight += transmittance * integ;
      transmittance *= stepExtinction;
    }

    t += stepLen;
  }

  // Blend high-altitude wispy cirrus behind remaining transmittance
  vec4 cirrus = evaluateHighCirrus(dir, sunCol, skyTopCol, cosTheta);
  if (cirrus.a > 0.002) {
    accumLight += transmittance * cirrus.rgb * cirrus.a;
    transmittance *= (1.0 - cirrus.a);
  }

  float alpha = (1.0 - transmittance) * horizonFade;
  if (alpha < 0.004) {
    discard;
  }

  vec3 cloudColor = accumLight / max(1.0 - transmittance, 0.001);

  // Smooth distance-based aerial perspective dissolves distant horizon clouds seamlessly into sky haze
  vec3 horizonFog = computeHorizonFogColor(
    vec3(dir.x, 0.0, dir.z),
    uSunDir,
    uSkyTurbidity,
    uCloudCoverage,
    uCloudDensity,
    uSunIntensity,
    uFogDensity,
    uColorTempTint,
    uLightningFlash,
    uLightningDir
  );
  float distFog = 1.0 - exp(-tStart * 0.000085 * (0.75 + uFogDensity * 0.85));
  cloudColor = mix(cloudColor, horizonFog, clamp(distFog, 0.0, 0.94));

  gl_FragColor = vec4(cloudColor, alpha);
}
