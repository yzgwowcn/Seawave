uniform mat4 uShadowVP;
uniform sampler2D uDuneDepth;
uniform float uCast;

// Orthographic depth, fixed to the dunes rather than the viewer. Blend out
// the map at its edges so camera travel never reveals the light frustum.
float duneShadow(vec3 world,float bias){
  if(uCast<.5)return 0.;
  vec3 uv=(uShadowVP*vec4(world,1.)).xyz*.5+.5;
  float fade=1.-smoothstep(.44,.5,max(abs(uv.x-.5),abs(uv.y-.5)));
  if(fade<=0.)return 0.;
  vec2 size=vec2(textureSize(uDuneDepth,0));
  vec2 q=uv.xy*size-.5;
  vec2 f=fract(q);
  vec2 p=(floor(q)+.5)/size;
  vec2 d=1./size;
  vec4 depths=vec4(textureLod(uDuneDepth,p,0.).r,textureLod(uDuneDepth,p+vec2(d.x,0.),0.).r,
                   textureLod(uDuneDepth,p+vec2(0.,d.y),0.).r,textureLod(uDuneDepth,p+d,0.).r);
  vec4 blocked=step(depths,vec4(uv.z-bias/70.));
  return fade*mix(mix(blocked.x,blocked.y,f.x),mix(blocked.z,blocked.w,f.x),f.y);
}
