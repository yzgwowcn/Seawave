// Physically based atmospheric scattering (Rayleigh + Mie), solar radiance,
// cloud-coupled ambient sky luminance, and aerial perspective fog.
// Calibrated in TRUE LINEAR HDR color space (before ACES Filmic + Linear->sRGB OutputPass).

const float PI = 3.14159265359;

// Incident sky energy relative to daylight. The blue hour outlasts direct light.
vec3 skyFill(float sunY) {
  vec3 dark = vec3(.067,.087,.129);
  vec3 blue = vec3(.125,.235,.44);
  return mix(mix(dark,blue,smoothstep(-.30,-.074,sunY)),
             vec3(1.),smoothstep(-.102,.112,sunY));
}

// Henyey-Greenstein phase function
float phaseHG(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1e-4, 1.0 + g2 - 2.0 * g * cosTheta);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

// Physically inspired direct solar color & transmittance based on solar elevation (Linear HDR)
vec3 computeSunColor(vec3 sunDir, float turbidity) {
  float elev = max(sunDir.y, -0.02);
  float airMass = 1.0 / (max(elev, 0.015) + 0.15 * pow(max(elev * 57.2958 + 3.885, 0.5), -1.253));
  airMass = min(airMass, 18.0);

  // Rayleigh + Mie spectral extinction coefficients (red/gold survives longest at low elevation)
  vec3 betaR = vec3(0.055, 0.145, 0.345);
  vec3 betaM = vec3(0.020, 0.025, 0.032) * (0.42 + 0.20 * turbidity);
  vec3 transmittance = exp(-(betaR + betaM) * airMass * 0.78);

  // Golden-hour ozone & coastal aerosol warmth
  float lowSun = 1.0 - smoothstep(0.01, 0.24, elev);
  vec3 goldenBias = mix(vec3(1.0, 0.98, 0.94), vec3(1.12, 0.94, 0.71), lowSun);

  // Finite solar disc and aerosol forward scattering soften the very
  // saturated red tail of the direct-only spectrum at grazing incidence.
  transmittance = mix(transmittance, transmittance.r*vec3(.88,.56,.32),lowSun*.48);
  return transmittance * goldenBias * 2.6 * smoothstep(-.00465,.00465,sunDir.y);
}

// Compute sky radiance in LINEAR HDR space along view direction `dir`
vec3 computeSkyRadiance(
  vec3 dir,
  vec3 sunDir,
  float turbidity,
  float cloudCoverage,
  float cloudDensity,
  float sunIntensity,
  float fogDensity,
  vec3 colorTempTint,
  float lightningFlash,
  vec3 lightningDir
) {
  vec3 d = normalize(dir);
  float y = max(d.y, 0.0005);
  float cosTheta = dot(d, sunDir);
  float sunElev = sunDir.y;

  float horizonPow = pow(1.0 - clamp(y, 0.0, 1.0), 3.4);
  float horizonGlow = exp(-y * (6.2 + 2.8 * smoothstep(0.0, 0.35, sunElev)));

  float dayFactor = smoothstep(-0.04, 0.26, sunElev);
  float sunsetFactor = (1.0 - smoothstep(0.02, 0.30, sunElev)) * smoothstep(-0.08, 0.03, sunElev);

  // TRUE LINEAR-SPACE photographic sky colors (avoiding washed-out sRGB-as-linear values!)
  // Clear coastal daylight: rich cerulean zenith -> crisp airy horizon blue
  vec3 dayZenith = vec3(0.022, 0.105, 0.365);
  vec3 dayMid = vec3(0.068, 0.215, 0.485);
  vec3 dayHorizon = vec3(0.245, 0.415, 0.565);

  // Cinematic golden-hour sunset: deep cobalt-indigo zenith -> soft twilight violet -> molten amber near sun
  vec3 sunsetZenith = vec3(0.012, 0.032, 0.145);
  vec3 sunsetMid = vec3(0.095, 0.072, 0.165);
  vec3 sunsetHorizonCool = vec3(0.22, 0.16, 0.24);
  vec3 sunsetHorizonWarm = vec3(0.86, 0.28, 0.055);
  float sunHorizAlign = pow(max(0.0, cosTheta * 0.5 + 0.5), 3.8);
  vec3 sunsetHorizon = mix(sunsetHorizonCool, sunsetHorizonWarm, clamp(0.035 + 0.965 * sunHorizAlign, 0.0, 1.0));

  vec3 clearZenith = mix(sunsetZenith, dayZenith, dayFactor);
  vec3 clearMid = mix(sunsetMid, dayMid, dayFactor);
  vec3 clearHorizon = mix(sunsetHorizon, dayHorizon, dayFactor);

  // Smooth multi-stop Rayleigh elevation gradient
  vec3 rayleighSky = mix(clearZenith, clearMid, 1.0 - smoothstep(0.14, 0.55, y));
  rayleighSky = mix(rayleighSky, clearHorizon, pow(1.0 - y, 4.2));

  // Broad Rayleigh phase and a short, sunlit marine aerosol layer.
  // Use the same angular radiance for the dome, refracted light and reflections.
  float sideBlue = (1.0 - cosTheta*cosTheta) * dayFactor;
  rayleighSky *= mix(vec3(1.), vec3(.69,.83,.97), sideBlue * smoothstep(.0,.47,y));
  float slant = exp(-y * 7.5) * dayFactor;
  rayleighSky += vec3(.068,.062,.048) * slant * (.22+.78*sunHorizAlign);

  // Subtle mauve-lavender twilight band above the warm sunset horizon
  float twilightBand = exp(-pow(abs(y - 0.18) * 5.6, 2.0)) * sunsetFactor;
  rayleighSky = mix(rayleighSky, vec3(0.20, 0.10, 0.22), twilightBand * 0.58);

  // Atmospheric turbidity gently adds coastal marine aerosol softness near the horizon
  float turbBlend = clamp((turbidity - 1.8) / 10.0, 0.0, 0.72);
  vec3 hazeColor = mix(
    vec3(0.24, 0.34, 0.44),
    mix(vec3(0.26, 0.18, 0.26), vec3(0.78, 0.32, 0.10), sunHorizAlign),
    sunsetFactor * 0.85
  );
  rayleighSky = mix(rayleighSky, hazeColor * (0.48 + 0.52 * dayFactor), turbBlend * (0.22 + 0.65 * horizonPow));

  // Anti-solar earth shadow below the pink twilight arch.
  float anti = sunsetFactor*max(0.,-cosTheta);
  rayleighSky = mix(rayleighSky,vec3(.109,.147,.268),anti*exp(-y*14.));
  rayleighSky += vec3(.096,.028,.039)*anti*twilightBand;

  // Restrained, photographic Mie forward scattering around the sun
  vec3 sunCol = computeSunColor(sunDir, turbidity);
  float mieNarrow = phaseHG(cosTheta, 0.84) * 0.38;
  float mieWide = phaseHG(cosTheta, 0.42) * 0.18;
  float mieStrength = (0.065 + 0.085 * clamp(turbidity * 0.35, 0.2, 2.2)) * clamp(sunIntensity, 0.0, 1.8);
  vec3 mieScatter = sunCol * (mieNarrow + mieWide) * mieStrength * (0.35 + 0.85 * horizonGlow);

  // Sunset warm azimuthal horizon bloom tightly embracing the solar corridor
  float sunAzimGlow = pow(max(0.0, cosTheta * 0.5 + 0.5), 6.5) * horizonGlow * sunsetFactor;
  mieScatter += vec3(1.25, 0.38, 0.07) * sunAzimGlow * 0.72 * clamp(sunIntensity, 0.2, 1.6);

  vec3 clearSky = rayleighSky * (0.65 + 0.45 * dayFactor) + mieScatter;

  // Overcast, Rainy & Storm cloud-deck sky attenuation (calibrated in Linear space)
  float overcastAmount = smoothstep(0.42, 0.96, cloudCoverage) * clamp(cloudDensity, 0.0, 1.5);
  overcastAmount = clamp(overcastAmount * 0.84, 0.0, 0.96);

  float stormDarken = smoothstep(0.88, 1.48, cloudDensity);
  vec3 overcastZenith = mix(vec3(0.085, 0.112, 0.145), vec3(0.022, 0.030, 0.044), stormDarken);
  vec3 overcastHorizon = mix(vec3(0.205, 0.242, 0.278), vec3(0.062, 0.078, 0.098), stormDarken);
  vec3 overcastSky = mix(overcastZenith, overcastHorizon, pow(1.0 - y, 2.4));
  // Subtle diffused solar glow piercing thin overcast
  overcastSky += sunCol * pow(max(0.0, cosTheta), 4.0) * 0.045 * (1.0 - stormDarken * 0.9);

  vec3 sky = mix(clearSky, overcastSky, overcastAmount);

  // Delicate coastal marine horizon mist band
  float mistBand = exp(-y * (14.5 - 6.5 * clamp(fogDensity, 0.0, 1.2)));
  vec3 mistTint = mix(
    mix(clearHorizon * 0.92, overcastHorizon, overcastAmount),
    vec3(0.82, 0.36, 0.14),
    sunsetFactor * (1.0 - overcastAmount) * 0.62 * sunHorizAlign
  );
  sky = mix(sky, mistTint, mistBand * clamp(0.14 + fogDensity * 0.58, 0.0, 0.88));

  // Scattered light persists after the disk sets. Confine the twilight
  // arch to the solar bearing so the anti-solar sky cools independently.
  if (sunElev < .025) {
    float nautical = smoothstep(-.31,-.09,sunElev);
    float civil = smoothstep(-.132,.025,sunElev);
    float marine = exp(-3.65*y);
    vec3 night = mix(vec3(.009,.015,.032),vec3(.029,.046,.078),marine);
    vec3 afterglow = vec3(.29,.068,.022)*pow(max(0.,cosTheta),6.)*exp(-10.*y);
    vec3 blue = mix(vec3(.012,.035,.108),vec3(.089,.137,.227),marine);
    blue += afterglow*(1.-overcastAmount);
    vec3 late = mix(night,blue,nautical)*mix(1.,.76,overcastAmount);
    sky = mix(late,sky,civil);
  }

  // Distant storm lightning illuminating the cloud deck
  if (lightningFlash > 0.001) {
    float lAlign = pow(max(0.0, dot(d, normalize(lightningDir))), 3.2);
    float lSpread = 0.18 + 0.82 * lAlign;
    sky += vec3(0.55, 0.70, 1.0) * lightningFlash * lSpread * 1.45;
  }

  sky *= colorTempTint;
  return max(sky, vec3(0.0));
}

// Compute horizon fog color aligned with current view azimuth & exact sky-dome horizon elevation
vec3 computeHorizonFogColor(
  vec3 viewDirXZ,
  vec3 sunDir,
  float turbidity,
  float cloudCoverage,
  float cloudDensity,
  float sunIntensity,
  float fogDensity,
  vec3 colorTempTint,
  float lightningFlash,
  vec3 lightningDir
) {
  vec3 horizonDir = normalize(vec3(viewDirXZ.x, 0.004, viewDirXZ.z));
  return computeSkyRadiance(
    horizonDir,
    sunDir,
    turbidity,
    cloudCoverage,
    cloudDensity,
    sunIntensity,
    fogDensity,
    colorTempTint,
    lightningFlash,
    lightningDir
  );
}

// Compute scalar aerial perspective fog blend factor in [0, 1] (C1-smooth all the way to horizon!)
float computeAtmosphereFogFactor(
  float dist,
  float worldY,
  float visibility,
  float fogDensity,
  float rainIntensity
) {
  float sigma = (2.75 / max(visibility, 220.0)) * (0.58 + fogDensity * 0.92 + rainIntensity * 0.72);
  float heightFalloff = exp(-max(worldY, 0.0) * 0.015);
  float expFog = 1.0 - exp(-dist * sigma * (0.68 + 0.32 * heightFalloff));

  // Smooth C1 horizon dissolution starting gently from 480m to 3350m (NO hard max() kink at 1450m!)
  float horizonFade = pow(smoothstep(480.0, 3350.0, dist), 1.65);
  return clamp(1.0 - (1.0 - expFog) * (1.0 - horizonFade), 0.0, 1.0);
}

// Physically inspired aerial perspective & marine haze blending
vec3 applyAtmosphereFog(
  vec3 color,
  float dist,
  float worldY,
  vec3 viewDir,
  vec3 sunDir,
  float visibility,
  float fogDensity,
  float rainIntensity,
  float turbidity,
  float cloudCoverage,
  float cloudDensity,
  float sunIntensity,
  vec3 colorTempTint,
  float lightningFlash,
  vec3 lightningDir
) {
  float fogAmount = computeAtmosphereFogFactor(dist, worldY, visibility, fogDensity, rainIntensity);

  vec3 fogColor = computeHorizonFogColor(
    vec3(viewDir.x, 0.0, viewDir.z),
    sunDir,
    turbidity,
    cloudCoverage,
    cloudDensity,
    sunIntensity,
    fogDensity,
    colorTempTint,
    lightningFlash,
    lightningDir
  );

  // Subtle forward sun scatter in marine mist
  float cosSun = max(0.0, dot(viewDir, sunDir));
  vec3 sunCol = computeSunColor(sunDir, turbidity);
  float sunMist = pow(cosSun, 7.0) * (1.0 - cloudCoverage * 0.85) * sunIntensity * 0.14;
  fogColor += sunCol * sunMist * clamp(fogDensity + 0.15, 0.0, 1.0);

  // Low sea spray separates the middle distance from both the shore
  // and the far horizon. Desaturate red last along the solar corridor.
  float salt = (1.0-exp(-dist*.008)) * exp(-max(worldY,0.)*.14)
             * (.088+.075*clamp(fogDensity,0.,1.));
  vec3 scatter = mix(vec3(.77,.92,1.),vec3(1.,.94,.86),pow(cosSun,5.));
  return mix(mix(color,fogColor,salt*scatter), fogColor, fogAmount);
}

// GGX Microfacet Specular Distribution (Trowbridge-Reitz)
float distributionGGX(float NdotH, float roughness) {
  float a = max(roughness * roughness, 0.00025);
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-6);
}

// Smith GGX Geometry masking-shadowing
float geometrySmith(float NdotV, float NdotL, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  float ggxV = NdotV / (NdotV * (1.0 - k) + k);
  float ggxL = NdotL / (NdotL * (1.0 - k) + k);
  return ggxV * ggxL;
}

// Schlick Fresnel for dielectric air-water interface (IOR = 1.333 -> F0 = 0.0204)
float fresnelWater(float cosTheta) {
  float f0 = 0.0204;
  return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}
