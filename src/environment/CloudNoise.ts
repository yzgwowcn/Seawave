import * as THREE from 'three';

// One periodic, deterministic volume. R = rounded cells, GBA = independent
// smooth value fields used for humidity, eddies and breakup. No asset fetch.
export function createCloudNoise(): THREE.Data3DTexture {
  const n = 48, period = 6, stride = n / period;
  const data = new Uint8Array(n*n*n*4);
  let seed = 4401;
  const lattice = Float32Array.from({ length: period ** 3 * 6 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  });
  function index(x: number, y: number, z: number) {
    return 6 * (((z+period)%period * period + (y+period)%period)*period + (x+period)%period);
  }
  const fade = (x: number) => x*x*(3-2*x);
  const weight = (t: number, high: number) => high ? t : 1-t;
  let p = 0;
  for (let k=0; k<n; k++) for (let j=0; j<n; j++) for (let i=0; i<n; i++) {
    const x = i/stride, y = j/stride, z = k/stride;
    const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z);
    const u = fade(x-a), v = fade(y-b), w = fade(z-c);
    let nearest = 4, g = 0, blue = 0, alpha = 0;
    for (let dz=-1; dz<=1; dz++) for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) {
      const m = index(a+dx,b+dy,c+dz);
      const ex = x-a-dx-lattice[m], ey = y-b-dy-lattice[m+1], ez = z-c-dz-lattice[m+2];
      nearest = Math.min(nearest,ex*ex + ey*ey + ez*ez);
      if (dx<0 || dy<0 || dz<0) continue;
      const t = weight(u,dx)*weight(v,dy)*weight(w,dz);
      g += t*lattice[m+3];
      blue += t*lattice[m+4];
      alpha += t*lattice[m+5];
    }
    data[p++] = Math.round(255*Math.max(0,1-Math.sqrt(nearest)));
    data[p++] = Math.round(255*g);
    data[p++] = Math.round(255*blue);
    data[p++] = Math.round(255*alpha);
  }
  const texture = new THREE.Data3DTexture(data,n,n,n);
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
