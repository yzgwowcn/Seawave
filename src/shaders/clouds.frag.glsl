// Seawave V4.7.1. Cloud Lab inspired weather profiles and advected erosion.
// All distances in metres. Y up. Integrate linear light before the scene tone map.
varying vec2 vUv;
uniform highp sampler3D uVolume;
uniform vec4 uLayer; // base altitude, vertical extent, cell span, rows
uniform vec4 uFlow;  // shear, lift, vorticity, erosion
uniform vec3 uVeil;  // ice veil, shelf, underside light gain
uniform vec3 uMotion;
uniform vec2 uWindDir;
uniform vec3 uSunDir, uColorTempTint, uLightningDir;
uniform float uSunIntensity, uSkyTurbidity, uCloudCoverage, uCloudDensity;
uniform float uFogDensity, uVisibility, uLightningFlash;
#ifdef SEAWAVE_LIGHT_SHADER
const int uCloudSteps=12;
#else
uniform int uCloudSteps;
#endif

const float earth = 6360000.;
float rangeAt(float elevation, float altitude) {
  float b = earth*elevation;
  float c = altitude*(2.*earth+altitude);
  return c/(sqrt(b*b+c)+b);
}

vec4 cells(vec3 p) {
  return textureLod(uVolume, p/6., 0.);
}

// Orient the weather bands along the wind, but sample the billows in metres
// on all three axes. Shear affects the centres, not the aspect of each lobe.
float densityAt(vec3 p, float h, bool shadow, out float gap) {
  gap = 0.;
  if (h <= 0. || h >= 1.) return 0.;
  float closed = smoothstep(.56,.96,uCloudCoverage);
  float shelf = uVeil.y;
  float span = uLayer.z;
  vec2 q = vec2(dot(p.xz,uWindDir), dot(p.xz,vec2(-uWindDir.y,uWindDir.x)))/span;
  q.x -= uMotion.x + .29*uFlow.x*h*(.4+h);
  vec2 bands = q*mix(vec2(1.),vec2(.74,1.36),uLayer.w);
  vec4 flow = cells(vec3(bands*.61+vec2(2.25,4.3),.92+.34*h-uMotion.z*.19));
  float humidity = dot(flow.gb,vec2(.64,.36));
  float lift = uFlow.y*(humidity-.39);
  float z = h*uLayer.y/span;
  vec3 pos = vec3(q,z-uMotion.z*.29);
  vec3 warp = cells(pos*1.62+vec3(3.7,1.2,.3)).gba-.5;
  pos += (.19+.105*uFlow.z)*warp + .18*(flow.bag-.5);
  vec4 mass = cells(pos*1.88+vec3(1.8,2.9,4.7));
  vec4 lobes = cells(pos*3.96 + .63*mass.bga + vec3(0.,0.,-.11*uMotion.z));
  float tower = smoothstep(.26,.83,mass.g*.56 + humidity*.44);
  float fold = shelf*(.48*flow.r+.36*mass.r+.16*lobes.g);
  float bottom = .08 + .11*closed + (.5-flow.a)*.15 - .16*fold;
  float top = clamp(.35 + .41*tower + lift + .24*closed,.27,1.);
  float baseDist = (h-bottom)*uLayer.y/span;
  float topDist = (top-h)*uLayer.y/span;
  float skin = min(baseDist + closed*(.14*(mass.r-.46)+.09*(lobes.r-.47)),
                   topDist+.21*(mass.r-.46));
  if (skin < -.12) return 0.;

  // Intersect a variable condensation envelope with the cellular body.
  // The nested, rotated 3D fields break up the silhouette at every scale.
  float body = .37*humidity + .29*mass.g + .34*mass.r;
  float threshold = mix(.749,.346,uCloudCoverage) + .045*(1.-closed)
                    + .067*(1.-smoothstep(.25,.43,uCloudCoverage));
  float shape = body-threshold + .12*(tower-.5) + .11*fold;
  float detail = .22*(lobes.r-.44)+.091*(lobes.b-.5);
  // Shadow probes use the low-pass body. Sub-voxel erosion belongs to
  // the view ray; coarse occluders give a steadier transmitted edge.
  if (shadow) {
    float broad = min(skin*.96,shape) + detail*(.52+.39*uFlow.w);
    return smoothstep(-.083,.091,broad)*clamp(.32+3.6*broad,.14,1.2)
       *uCloudDensity*1.54*smoothstep(0.,.045,h)*(1.-smoothstep(.89,1.,h));
  }
  vec4 curls = cells(pos.yzx*8.7 + .78*lobes.agb + warp);
  detail += .14*(curls.r-.45)+.068*(curls.g-.5);
  if (uCloudSteps>12) {
    vec4 small = cells(pos.zxy*19.5 + .80*curls.bga+.44*lobes.gba);
    detail += .082*(small.r-.45)+.041*(small.a-.5);
    if (uCloudSteps>22) detail += .05*(cells(pos*41.3+small.bag).r-.46);
  }
  float edge = min(skin*.96,shape) + detail*(.52+.39*uFlow.w);
  float exposure = .42*(mass.g-.5) + .38*(flow.g-.5) + .48*(mass.r-.48)
                  + .26*(lobes.r-.47) + detail;
  gap = 1.-smoothstep(-.22,.25,exposure+.12*fold);
  float density = smoothstep(-.048,.066,edge) * clamp(.32+3.6*edge,.14,1.2);
  return density*uCloudDensity*1.54*smoothstep(0.,.045,h)*(1.-smoothstep(.89,1.,h));
}

// A weak, broken high layer above the convective cells. Use a finite
// spherical range and tangential warp to avoid long straight radial fibres.
vec4 iceLayer(vec3 dir, vec3 sun, float warmth) {
  float weight = uVeil.x*smoothstep(.075,.29,dir.y)*smoothstep(.015,.30,uCloudCoverage);
  if (weight < .002) return vec4(0.);
  // Curved high-altitude layer. Include the vertical component in
  // the texture domain so the fibres cannot converge into a flat fan.
  vec3 ice = dir * (1.9 + .4*(1.-dir.y));
  vec2 p = ice.xz;
  vec2 q = vec2(dot(p,uWindDir),dot(p,vec2(-uWindDir.y,uWindDir.x)));
  q.x -= uMotion.y;
  vec4 w = cells(vec3(q*1.62,ice.y*1.62));
  q += .34*(w.gb-.5) + .11*(cells(vec3(q*6.3,ice.y*6.)).ab-.5);
  vec4 a = cells(vec3(q*vec2(3.1,4.3),ice.y*4.3));
  vec4 b = cells(vec3(q*vec2(7.5,12.1),ice.y*9.)+a.gba*.75);
  float veil = smoothstep(.43,.76,.39*w.b+.36*a.g+.25*b.a);
  vec3 color = mix(vec3(.68,.76,.92),vec3(1.52,.67,.46),warmth)+sun*.22;
  return vec4(color,veil*weight*.37);
}

void main() {
  vec3 dir = cloudMapDir(vUv);
  float start = rangeAt(dir.y,uLayer.x);
  float end = rangeAt(dir.y,uLayer.x+uLayer.y);
  float fade = smoothstep(.006,.081,dir.y)*(1.-smoothstep(30000.,53000.,start));
  if (fade<.001) { gl_FragColor = vec4(0.); return; }

  float cosTheta = dot(dir,uSunDir);
  float warm = (1.-smoothstep(.045,.245,uSunDir.y))*smoothstep(-.105,.008,uSunDir.y);
  vec3 fill = skyFill(uSunDir.y);
  float wet = smoothstep(.72,1.48,uCloudDensity);
  float shelf = uVeil.y;
  // Broad multiple scattering plus a narrow forward lobe at thin edges.
  float phase = .36 + min(1.85,phaseHG(cosTheta,.74)*.66+phaseHG(cosTheta,.35)*.76);
  float corona = min(4.5,phaseHG(cosTheta,.91)*.48);
  float sunlit=smoothstep(-.072,.025,uSunDir.y);
  float clearAir=smoothstep(900.,15000.,uVisibility);
  float facing=max(cosTheta,0.);
  vec3 sunlight = computeSunColor(uSunDir,uSkyTurbidity)*uSunIntensity*uColorTempTint;
  vec3 base = mix(vec3(.094,.129,.204),vec3(.039,.058,.090),wet);
  vec3 top = mix(vec3(.71,.82,1.03),vec3(.18,.235,.325),wet);
  vec3 rim = vec3(1.18,.39,.118)*warm*(.105+.895*facing*facing)*(1.-.82*wet);
  float flash = uLightningFlash*(.19+2.8*pow(max(0.,dot(dir,uLightningDir)),4.));

  int count = clamp(uCloudSteps,10,44);
  float lengthM = min(end-start, min(13200.,5.4*uLayer.y));
  float ds;
  // Decorrelate depth samples between strata. A single repeated offset
  // produces a screen-aligned lattice over the underside of low cloud.
  // Break the diagonal lattice of the interleaved gradient with a
  // static per-texel scramble. Keep the sample pattern fixed across frames.
  float gradient = 52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)));
  vec3 hash = fract(gl_FragCoord.xyx*vec3(.1031,.1030,.0973));
  hash += dot(hash,hash.yzx+33.33);
  float jitter = fract(gradient+.48*fract((hash.x+hash.y)*hash.z));
  float t;
  float T = 1.;
  vec3 light = vec3(0.);
  float extinction = mix(.0061,.00455,smoothstep(.26,.68,uCloudCoverage)) * clamp(1400./uLayer.y,.54,1.42);
  float shadowStep = min(190.,uLayer.z*.091);
  float roof = smoothstep(.61,.93,uCloudCoverage);
  vec3 diffuseSky = mix(vec3(.51,.59,.70),vec3(.30,.385,.49),shelf);
  vec3 seaBounce = mix(vec3(.052,.066,.091),vec3(.029,.039,.055),shelf);
  float spread = mix(.63,1.,roof);
  for (int i=0;i<44;i++) {
    if (i>=count || T<.012) break;
    // Spend more samples near the underside of deep rain clouds.
    float u = (float(i)+.5+spread*(fract(jitter+float(i)*.618034)-.5))/float(count);
    float bias = .25+.46*wet;
    t = start+lengthM*u*(1.-bias*(1.-u));
    ds = lengthM*(1.+bias*(2.*u-1.))/float(count);
    vec3 p = dir*t;
    float h = (p.y+dot(p.xz,p.xz)*(.5/earth)-uLayer.x)/uLayer.y;
    float gap, unused;
    float d = densityAt(p,h,false,gap);
    if (d>.001) {
      float dh = uSunDir.y*shadowStep/uLayer.y;
      float d1=d, d2=d, above=d, nearD=d;
      if (sunlit>0.) {
        d1=densityAt(p+uSunDir*shadowStep,h+dh,true,unused);
        d2=d1;
        if(count>12) d2=densityAt(p+uSunDir*(shadowStep*3.35),h+dh*3.35,true,unused);
        if(count>22) nearD=densityAt(p+uSunDir*shadowStep*.32,h+dh*.32,true,unused);
      }
      if(count>12) above=densityAt(p+vec3(0.,1.42*shadowStep,0.),h+1.42*shadowStep/uLayer.y,true,unused);
      // Ease the shadow probes out across twilight to avoid a lighting pop.
      float occlusionFade=smoothstep(0.,.32,sunlit);
      d1=mix(d,d1,occlusionFade);
      d2=mix(d,d2,occlusionFade);
      nearD=mix(d,nearD,occlusionFade);
      float tau = (.19*d+.54*nearD+.86*d1+1.43*d2)*clamp(shadowStep*extinction,.71,1.29);
      float beam = exp(-2.52*tau);
      float diffuse = .205*exp(-1.02*tau)+.063*exp(-.36*tau);
      float openSky = exp(-1.9*above-.48*d);
      float powder = 1.-exp(-3.4*d);
      float rimLight = clamp(.5+.77*(d-nearD),0.,1.);
      // Irradiance from the sky aperture, weaker sea bounce and transmitted
      // light are evaluated separately so dense cores retain their contrast.
      float visibility = .48*gap+.33*openSky+.19*rimLight;
      // A broad sky opening lights the cloud shoulder on the sun side.
      // Nearby occlusion controls the transition into the recessed core.
      float aperture = smoothstep(.23,.89,visibility + .14*(d-nearD));
      float relief = .18 + .82*smoothstep(.14,.84,visibility);
      float shoulder = (.39+.61*max(0.,cosTheta))*(.28+.72*rimLight);
      vec3 ambient = mix(base,top,smoothstep(.08,.86,h))*(.23+.57*visibility);
      ambient += roof*(seaBounce + diffuseSky*(.039+.70*aperture*aperture+.29*diffuse)
                  + vec3(.15,.154,.159)*shoulder*relief);
      ambient *= mix(uVeil.z,1.,smoothstep(.10,.76,h));
      ambient *= mix(1.,.66+.34*gap,warm);
      // The cloud floor sees cool sea bounce, while the taller lobes
      // retain skylight further into twilight. Preserve light at night.
      ambient *= fill * mix(vec3(.68,.76,.91),vec3(1.06,1.05,1.02),aperture);
      ambient += seaBounce*fill*(.30+.50*gap)*(1.-h);
      ambient += vec3(.17,.058,.043)*warm*sunlit*h*gap*(1.-wet);
      ambient += smoothstep(-.083,-.014,uSunDir.y+.028*h)*rim*(.04+.68*beam+.43*diffuse)*(.88-.39*h);
      ambient += vec3(.60,.77,1.)*flash*(.45+.55*powder);
      float silver=corona*beam*powder*(.30+.70*rimLight)*(1.-wet*.84);
      vec3 scatter = ambient + sunlight*(phase*beam + diffuse + silver)*(.31+.46*h+.35*powder)
                   * mix(.76+.24*rimLight,1.,roof);
      float absorbed = 1.-exp(-extinction*ds*d);
      light += T*absorbed*scatter;
      T *= 1.-absorbed;
    }

  }
  vec4 ice = iceLayer(dir,sunlight,warm);
  light += T*ice.a*ice.rgb*fill;
  T *= 1.-ice.a;
  vec3 haze = computeHorizonFogColor(vec3(dir.x,0.,dir.z),uSunDir,uSkyTurbidity,
    uCloudCoverage,uCloudDensity,uSunIntensity,uFogDensity,uColorTempTint,uLightningFlash,uLightningDir);
  // Slant-path haze from the marine boundary layer. Visibility varies
  // independently from cloud amount, so a clear sky can still be humid.
  float optical=start*mix(.000096,.000025,clearAir)*(.86+uFogDensity*.48);
  float aerial=1.-exp(-optical);
  float veil=exp(-dir.y*9.)*pow(facing,6.)*(1.-T)*(1.-.86*wet);
  light+=sunlight*veil*(.035+.065*(1.-clearAir));
  light = mix(light,haze*(1.-T),aerial);
  gl_FragColor = vec4(light,1.-T)*fade;
}
