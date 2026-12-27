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

  // Sparse fixed stars in angular cells. The cloud dome naturally covers
  // them, including broken cirrus. Keep the horizon free of subpixel noise.
  if (uSunDir.y < -.10 && uCloudCoverage < .86) {
    vec2 grid=dir.xz/(1.+max(dir.y,0.))*188.;
    vec2 cell=floor(grid);
    vec3 seed=fract(cell.xyx*vec3(.1031,.1030,.0973));
    seed+=dot(seed,seed.yzx+33.33);
    vec3 star=fract((seed.xxy+seed.yzz)*seed.zyx);
    vec2 offset=fract(grid)-(.19+.62*star.xy);
    float point=exp(-dot(offset,offset)*74.)*smoothstep(.964,1.,star.z);
    sky+=vec3(.29,.33,.42)*point*smoothstep(.06,.48,dir.y)
      *(1.-smoothstep(-.27,-.10,uSunDir.y))*(1.-smoothstep(.28,.86,uCloudCoverage));
  }
  gl_FragColor = vec4(sky, 1.0);
}
