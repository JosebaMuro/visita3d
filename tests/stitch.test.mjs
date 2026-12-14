import * as S from '../src/stitch.js';
const { rad, deg } = S;
// sanity: cameraPose(poseMatrix)
for (const [y,p,r] of [[0,0,0],[30,10,0],[-120,45,5],[170,-60,-8],[0,90,0]]) {
  const c = S.cameraPose(S.poseMatrix(rad(y),rad(p),rad(r)));
  console.log('pose', y,p,r,'->', deg(c.yaw).toFixed(1), deg(c.pitch).toFixed(1), deg(c.roll).toFixed(1));
}
// Euler: phone upright facing north: alpha 0, beta 90, gamma 0
console.log('euler upright', S.cameraPose(S.fromEuler(0,90,0)), 'alpha 90 ->', deg(S.cameraPose(S.fromEuler(90,90,0)).yaw));
// synthetic equirect: procedural texture
const W0 = 2048, H0 = 1024;
const src = new Uint8ClampedArray(W0*H0*4);
for (let y=0;y<H0;y++) for (let x=0;x<W0;x++){ const o=(y*W0+x)*4;
  const v = 128+60*Math.sin(x/23)*Math.cos(y/17)+50*Math.sin((x+y)/7.3)*Math.sin(x*y/9000)+ ((x>>6)+(y>>6))%2*30;
  src[o]=v; src[o+1]=(v*0.7+x/10)%256; src[o+2]=(255-v); src[o+3]=255; }
const sampleEq = (yaw,pitch) => { const x=Math.floor(((yaw+Math.PI)/(2*Math.PI))*W0)%W0, y=Math.min(H0-1,Math.floor((Math.PI/2-pitch)/Math.PI*H0)); return (y*W0+x)*4; };
function render(R, w, h, f){ const d=new Uint8ClampedArray(w*h*4); for(let v=0;v<h;v++)for(let u=0;u<w;u++){ const dir=S.apply(R,[(u+0.5-w/2)/f,-(v+0.5-h/2)/f,-1]); const [yw,pt]=S.dirToYawPitch(dir); const o=sampleEq(yw,pt), k=(v*w+u)*4; d[k]=src[o];d[k+1]=src[o+1];d[k+2]=src[o+2];d[k+3]=255;} return {data:d,width:w,height:h}; }
const w=360,h=480; const longF=rad(66), shortF=rad(51);
const {hfov,vfov}=S.fovForFrame(longF,shortF,w,h);
console.log('fov', deg(hfov).toFixed(1), deg(vfov).toFixed(1));
const f = (w/2)/Math.tan(hfov/2);
const plan = S.capturePlan(hfov,vfov);
console.log('plan', plan.length, 'rows', [...new Set(plan.map(p=>deg(p.pitch).toFixed(0)))].join(','), 'per row', Object.values(plan.reduce((a,p)=>(a[p.row]=(a[p.row]||0)+1,a),{})).join(','));
let rng=1; const rnd=()=>{rng=(rng*16807)%2147483647; return rng/2147483647-0.5;};
const shots=[]; let drift=0;
for (const t of plan){ drift+=rad(0.25); const Rtrue=S.poseMatrix(t.yaw+rnd()*rad(4),t.pitch+rnd()*rad(4),rnd()*rad(4));
  const img=render(Rtrue,w,h,f);
  const Rmeas=S.mul(S.rotZ(drift+rnd()*rad(1.5)), S.mul(Rtrue, S.rotX(rnd()*rad(1.5))));
  shots.push({img,Rtrue,R:Rmeas,f}); }
const err=(a,b)=>deg(S.angleBetween(S.apply(a,[0,0,-1]),S.apply(b,[0,0,-1])));
const mos=S.createMosaic(720); const fac=3;
let before=0, after=0;
for (const [i,s] of shots.entries()){ const l=S.downLuma(S.luma(s.img),fac); const fl=s.f/fac;
  if(i>0){ const r=S.refineRotation(mos,l,s.R,fl); s.R=r.R; s.gain=r.gain; s.moved=r.moved; if(r.moved&&r.delta) for(let k=i+1;k<shots.length;k++) shots[k].R=S.mul(S.rotZ(r.delta[0]),shots[k].R); }
  S.addToMosaic(mos,l,s.R,fl); }
// compare relative error to first shot (global rotation is arbitrary)
const G = S.mul(shots[0].Rtrue, S.T(shots[0].R));
for (const s of shots){ const Rc=S.mul(G,s.R); after+=err(Rc,s.Rtrue); }
console.log('mean orientation error after refine (deg):', (after/shots.length).toFixed(2), 'moved', shots.filter(s=>s.moved).length);
const out = await S.stitch(shots, 2048);
let holes=0; for(let o=0;o<out.data.length;o+=4) if(out.data[o+3]!==255) holes++;
console.log('stitched', out.width, out.height, 'unfilled', holes);
