// Common to the displaced mesh, top-down pass, foam history and surface shading.
// A quick run-up followed by a longer drawdown. Positive speed = landward.
vec2 swashPulse(vec2 p, float shore, float t, float height) {
  float x = p.x;
  float phase = t*.96 + .84*sin(.38*x+.19*t) + .29*sin(1.17*x-.28*t)
              + .13*sin(x*2.5+.51*t) + .51*shore;
  float theta = phase + .34*cos(phase);
  float set = .78 + .22*sin(.39*t-.48*x+.8*sin(.6*x));
  float power = (.15 + .082*clamp(height,0.,2.5))*set*smoothstep(0.,.48,height);
  float run = .5 + .5*sin(theta);
  return vec2(power*(.035+run*run),cos(theta)*(.42+.58*run)*smoothstep(0.,.48,height));
}

// Elevation alone must never whiten an entire wave face. Require both local
// convergence and a convex ridge, and limit the gain before optical extinction.
float spillingCrest(float crest, float compression, float curvature,
                    float patchiness, float threshold, float intensity, float coverage) {
  float ridge = smoothstep(.12,.43,crest);
  float fold = smoothstep(.025,.285,compression+.85*max(curvature,0.));
  float stress = .96*compression + .83*clamp(curvature,0.,.65)
               + .23*min(1.,crest) + .52*(patchiness-.5);
  float onset = .01+.57*threshold;
  float spill = smoothstep(onset,onset+.34,stress);
  float power = intensity*clamp(coverage*1.18,0.,1.55);
  return ridge*fold*spill*min(1.21,power)*mix(.49,1.06,smoothstep(.20,.68,patchiness));
}

float swashFoam(float depth, float speed, float noiseValue, float width) {
  float d = depth / max(width,.35);
  float lip = smoothstep(.0,.05,d)*(1.-smoothstep(.07,.38,d));
  float wash = smoothstep(-.45,.67,speed);
  float tongues = smoothstep(.23,.69,noiseValue);
  float fringe = lip*(.58+.47*wash)*(.41+.68*tongues);
  float bore = smoothstep(.19,.54,d)*(1.-smoothstep(.54,1.34,d));
  return fringe + bore*wash*tongues*.74;
}
