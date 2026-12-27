// Procedural Physical Atmospheric Sky Dome Fragment Shader
// Includes noise.glsl and lighting.glsl injected by Sky.ts

uniform vec3 uSunDir;
uniform float uSunIntensity;
uniform float uSkyTurbidity;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uFogDensity;
uniform vec3 uColorTempTint;
uniform float uLightningFlash;
uniform vec3 uLightningDir;

varying vec3 vWorldDir;

void main() {
  vec3 dir = normalize(vWorldDir);

  vec3 sky = computeSkyRadiance(
    dir,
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

  // Physically-proportioned solar disk (~0.53 deg angular diameter) with soft limb darkening
  // Attenuated naturally by overcast cloud thickness and horizon atmospheric extinction
  float cosSun = dot(dir, uSunDir);
  float cloudAtten = clamp(1.0 - smoothstep(0.42, 0.92, uCloudCoverage) * clamp(uCloudDensity, 0.0, 1.3), 0.0, 1.0);
  float angle = length(dir-uSunDir);
  float aa = max(.00035, .65*fwidth(angle));
  if (dir.y > -0.015 && uSunIntensity > 0.05 && cloudAtten > 0.01) {
    float sunDisk = 1.0-smoothstep(.00465-aa,.00465+aa,angle);
    float aureole = .72/(1.+pow(angle/.014,2.)) + .25*exp(-angle*20.);
    float sunCorona = pow(max(0.0, cosSun), 220.0) * 0.45 + pow(max(0.0, cosSun), 32.0) * 0.14;
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * uColorTempTint;
    float horizonClip = smoothstep(-0.012, 0.012, dir.y);
    sky += sunCol * (sunDisk * 24.0 + aureole + sunCorona) * cloudAtten * horizonClip;
  }

  // Subtle volumetric crepuscular glow near sunset horizon
  float sunsetGlow = (1.0 - smoothstep(0.01, 0.24, uSunDir.y)) * smoothstep(-0.04, 0.02, uSunDir.y);
  if (sunsetGlow > 0.01 && dir.y > -0.02) {
    float rayAngle = atan(dir.x - uSunDir.x, max(dir.y, 0.01));
    float rays = 0.5 + 0.5 * sin(rayAngle * 9.0 + valueNoise2D(vec2(rayAngle * 2.5, 1.3)) * 2.5);
    float rayMask = pow(max(0.0, cosSun), 5.0) * exp(-max(dir.y, 0.0) * 5.0) * sunsetGlow * cloudAtten;
    sky += vec3(1.0, 0.52, 0.22) * rays * rayMask * 0.16 * uSunIntensity;
  }

  gl_FragColor = vec4(sky, 1.0);
}
