// Ocean vertex shader — camera-centered radial-log LOD grid displaced by multi-scale waves
// Includes noise.glsl and waves.glsl injected by Ocean.ts

uniform float uTime;
uniform vec3 uCameraPos;

varying vec3 vWorldPos;
varying vec3 vMacroNormal;
varying float vJacobian;
varying float vCurvature;
varying float vCrestHeight;
varying float vRestDepth;
varying float vCamDist;

void main() {
  vec4 worldInit = modelMatrix * vec4(position, 1.0);
  vec2 worldXZ = worldInit.xz;

  float camDist = length(worldXZ - uCameraPos.xz);
  float restDepth = getRestWaterDepth(worldXZ);

  WaveSample ws = evaluateOceanWaves(worldXZ, uTime, camDist);
  vec3 displacedPos = vec3(
    worldXZ.x + ws.displacement.x,
    ws.displacement.y,
    worldXZ.y + ws.displacement.z
  );

  // Keep shoreline edge cleanly aligned over sloping beach to avoid z-fighting
  float seabedY = getSeabedHeight(displacedPos.xz);
  if (restDepth < 0.05) {
    displacedPos.y = max(displacedPos.y, seabedY - 0.03);
  }

  vWorldPos = displacedPos;
  vMacroNormal = ws.normal;
  vJacobian = ws.jacobian;
  vCurvature = ws.curvature;
  vCrestHeight = ws.crestHeight;
  vRestDepth = restDepth;
  vCamDist = length(displacedPos - uCameraPos);

  gl_Position = projectionMatrix * viewMatrix * vec4(displacedPos, 1.0);
}
