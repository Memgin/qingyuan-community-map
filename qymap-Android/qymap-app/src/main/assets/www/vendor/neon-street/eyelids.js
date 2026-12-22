// [horizontal position, upper rim, lower rim] in the same projection as gaze.js.
// Mirror about each model's face centre, independent of the tail and tassels.
import * as THREE from 'three';

// Each half is a pair of cubic Beziers. Identical vertical tangents at
// both corners avoid a cusp when the liner is inset from the aperture.
export const profiles = {
  festive: {axis:249.3, skin:0xc8773f, ink:0x49231a,
    top:[[134,188],[134,167],[148,157],[169,157],[195,157],[211,178],[211,204]],
    bottom:[[134,188],[134,208],[151,221],[174,221],[198,221],[211,215],[211,204]]},
  harbor: {axis:219.6, skin:0x356567, ink:0x172f3b,
    top:[[103,187],[103,168],[119,160],[139,160],[165,160],[183,182],[183,205]],
    bottom:[[103,187],[103,208],[119,222],[146,222],[170,222],[183,216],[183,205]]},
  street: {axis:249.5}
};

// Sample both paths at the same x. More samples at the corners resolve
// the vertical tangent without a fold or a gap between the two shells.
export function socketPaths(edition,steps) {
  const profile=profiles[edition];
  const left=profile.top[0][0],right=profile.top[6][0];
  return [profile.top,profile.bottom].map(points=>{
    const controls=points.map(p=>new THREE.Vector2(...p));
    const curves=[0,3].map(i=>new THREE.CubicBezierCurve(...controls.slice(i,i+4)));
    return Array.from({length:steps+1},(_,i)=>{
      if(!i)return controls[0];
      if(i===steps)return controls[6];
      const x=left+(right-left)*(.5-.5*Math.cos(i*Math.PI/steps));
      const curve=curves[Number(x>controls[3].x)];
      let lo=0,hi=1;
      for(let k=0;k<18;k++){
        const mid=(lo+hi)/2;
        if(curve.getPoint(mid).x<x)lo=mid;
        else hi=mid;
      }
      return new THREE.Vector2(x,curve.getPoint((lo+hi)/2).y);
    });
  });
}

// Sample the forward surface once. Both eyelids share a fitted depth field,
// with a small clearance for the moving iris.
function surface(position, left, right) {
  const stride = Math.ceil(right-left)+25;
  const field = new Float32Array(stride*150);
  for (let i=0;i<position.count;i++) {
    const depth=position.getX(i);
    if (depth<.12) continue;
    const u=Math.round((.5-position.getZ(i))*498-left)+12;
    const v=Math.round((.5-position.getY(i))*498)-120;
    if (u<0 || u>=stride || v<0 || v>=150) continue;
    const key=v*stride+u;
    field[key]=Math.max(field[key],depth);
  }
  return (x,y)=>{
    const center=(Math.round(y)-120)*stride+Math.round(x-left)+12;
    let sum=0, total=0, peak=0;
    for(let j=-5;j<=5;j++) for(let i=-5;i<=5;i++) {
      const z=field[center+j*stride+i];
      if (!z) continue;
      const w=Math.exp(-(i*i+j*j)/11);
      sum+=w*z;
      total+=w;
      peak=Math.max(peak,z-.00032*(i*i+j*j));
    }
    return Math.max(sum/total+.006,peak+.0035);
  };
}

import { streetLids } from './street-lids.js';
export function makeLids(mesh, edition) {
  if (edition==='street') return streetLids(mesh);
  const {axis,skin,ink,top:points}=profiles[edition];
  const group=new THREE.Group();
  group.name='Eyelids';
  const N=64, M=20;
  const start=points[0][0], end=points.at(-1)[0];
  const depth=surface(mesh.geometry.attributes.position,start,2*axis-start);
  const paths=socketPaths(edition,N);
  const lids=[];
  for(const mirror of [false,true]) {
    for(const upper of [true,false]) {
      const geometry=new THREE.BufferGeometry();
      const vertices=[], indices=[], uv=[];
      for(let i=0;i<=N;i++) {
        const u=i/N;
        const [top,bottom]=paths.map(path=>path[i]);
        const px=mirror ? 2*axis-top.x : top.x;
        const f=(top.x-start)/(end-start);
        const seam=THREE.MathUtils.lerp(points[0][1],points.at(-1)[1],f)+10*4*f*(1-f);
        const base=upper?top.y:bottom.y;
        for(let j=0;j<=M;j++) {
          const v=j/M;
          const py=THREE.MathUtils.lerp(base,seam+(upper ? .6 : -.6)*Math.sin(Math.PI*u),v);
          const z=depth(px,py)+(upper ? .001 : 0);
          vertices.push(z,.5-py/498,.5-px/498);
          uv.push(u,v);
          if(i && j) {
            const a=i*(M+1)+j,b=a-M-1;
            if(upper===mirror) indices.push(a,b,b-1,a,b-1,a-1);
            else indices.push(a,b-1,b,a,a-1,b-1);
          }
        }
      }
      geometry.setIndex(indices);
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
      geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
      // Filter surface detail in the normals so the painted pupil and
      // corneal highlights do not show through the closed eyelid.
      const normals=[];
      for(let i=0;i<vertices.length;i+=3) {
        const x=(.5-vertices[i+2])*498;
        const y=(.5-vertices[i+1])*498;
        const across=(mirror ? 2*axis-x : x)-(start+end)/2;
        const vertical=y-191;
        const normal=new THREE.Vector3(1,-vertical*.009,
          (mirror ? -1 : 1)*(.32-across*.008)).normalize();
        normals.push(...normal.toArray());
      }
      geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
      const material=new THREE.MeshStandardMaterial({color:skin,roughness:mesh.material.roughness,side:THREE.DoubleSide,transparent:true,depthWrite:false,forceSinglePass:true});
      const progress={value:0};
      material.onBeforeCompile=shader=>{
        shader.uniforms.closure=progress;
        shader.uniforms.liner={value:new THREE.Color(ink)};
        shader.vertexShader='varying vec2 lidUV;\n'+shader.vertexShader.replace(
          '#include <begin_vertex>','#include <begin_vertex>\nlidUV=uv;');
        shader.fragmentShader='varying vec2 lidUV; uniform float closure; uniform vec3 liner;\n'+
          shader.fragmentShader.replace('#include <color_fragment>',`
            #include <color_fragment>
            float gap=closure-lidUV.y;
            float aa=clamp(fwidth(lidUV.y)*.55,.003,.06);
            if(gap < -aa) discard;
            diffuseColor.a=smoothstep(-aa,aa,gap)*smoothstep(0.,aa,closure);
            float edge=1.-smoothstep(.052,.122,gap);
            diffuseColor.rgb=mix(diffuseColor.rgb,liner,edge);
          `);
      };
      const lid=new THREE.Mesh(geometry,material);
      lid.name=(mirror?'Right':'Left')+(upper?'UpperLid':'LowerLid');
      lid.renderOrder=upper?2:1;
      group.add(lid);
      lids.push({progress,upper});
    }
  }
  mesh.add(group);
  return m=>{
    group.visible=m.x>.001;
    group.position.set(0,m.y*.56,0);
    for(const {progress,upper} of lids) progress.value=upper?m.x:m.x*m.x;
  };
}
