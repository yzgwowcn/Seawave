// Ocean vertex shader — camera-centered radial-log LOD grid displaced by multi-scale waves
// Includes noise.glsl and waves.glsl injected by Ocean.ts

uniform float uTime;
uniform vec3 uCameraPos;
uniform vec4 uDebugFlagsA;

varying vec3 vWorldPos;
varying vec2 vRestXZ;
uniform sampler2D uResponse;
uniform vec2 uCoastBoundsMin, uCoastBoundsSize;
varying vec3 vMacroNormal;
varying float vJacobian;
varying float vCurvature;
varying float vCrestHeight;
varying float vRestDepth;
varying float vCamDist;
varying float vRadialU;
varying float vStretchRatio;
varying float vDistFadeHigh;
varying float vDistFadeAll;

void main() {
  vec4 worldInit = modelMatrix * vec4(position, 1.0);
  vec2 worldXZ = worldInit.xz;

  float camDist = length(worldXZ - uCameraPos.xz);
  float restDepth = getRestWaterDepth(worldXZ);

  WaveSample ws = evaluateOceanWaves(worldXZ, uTime, camDist);
  float macroOn = uDebugFlagsA.x;
  vec3 displacedPos = vec3(
    worldXZ.x + ws.displacement.x * macroOn,
    ws.displacement.y * macroOn,
    worldXZ.y + ws.displacement.z * macroOn
  );

  vec2 q = (displacedPos.xz-uCoastBoundsMin)/uCoastBoundsSize;
  vec4 wave = vec4(0.);
  if (all(greaterThan(q, vec2(0.))) && all(lessThan(q, vec2(1.)))) {
    wave = texture2D(uResponse, q) * macroOn;
  }
  displacedPos.y += wave.r;

  // Keep shoreline edge cleanly aligned over sloping beach to avoid z-fighting
  float seabedY = getSeabedHeight(displacedPos.xz);
  if (restDepth < 0.05) {
    displacedPos.y = max(displacedPos.y, seabedY - 0.03);
  }

  vWorldPos = displacedPos;
  vRestXZ = worldXZ;
  vMacroNormal = normalize(mix(vec3(0.0, 1.0, 0.0), ws.normal, macroOn) - vec3(wave.b,0.,wave.a) * ws.normal.y);
  vJacobian = mix(1.0, ws.jacobian, macroOn);
  vCurvature = ws.curvature * macroOn;
  vCrestHeight = ws.crestHeight * macroOn;
  vRestDepth = restDepth;
  vCamDist = length(displacedPos - uCameraPos);
  vRadialU = uv.y;
  vStretchRatio = mix(1.0, ws.stretchRatio, macroOn);
  vDistFadeHigh = ws.distFadeHigh;
  vDistFadeAll = ws.distFadeAll;

  gl_Position = projectionMatrix * viewMatrix * vec4(displacedPos, 1.0);
}
