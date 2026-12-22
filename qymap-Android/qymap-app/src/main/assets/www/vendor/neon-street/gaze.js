import * as THREE from 'three';
import { profiles, socketPaths } from './eyelids.js';

// All lengths below are in the same front projection as the eyelid meshes.
// Y in the profile points down, Y on the controller points up.
const eyes = {
  street:  { iris:[184,217.8], radius:23.7, travel:[8,5,2.4], light:[-9,1.5], color:0 },
  harbor:  { iris:[150,190.4], radius:24.6, travel:[8.7,5.5,5.5], light:[-10,-9], color:1 },
  festive: { iris:[181,190.5], radius:24.5, travel:[8.2,5.3,5.3], light:[-9,-9], color:2 }
};

export function limitGaze(edition, input, out=new THREE.Vector2()) {
  const [x,down,up]=eyes[edition].travel;
  const length=input.length();
  const gain=length ? Math.tanh(length)/length : 1;
  return out.set(x*input.x*gain, (input.y>0?up:down)*input.y*gain);
}

// Precompute a signed distance to the actual upper/lower spline. A single
// bilinear lookup avoids faceted corners and UV seams on the original face.
const masks=new Map();
function socketMask(edition) {
  if(masks.has(edition)) return masks.get(edition);

  const {iris}=eyes[edition];
  const edges=socketPaths(edition,96);
  const size=384;
  const pixels=new Uint8Array(size*size*4);
  const distances=new Float32Array(size*size).fill(10000);
  const top=new Float32Array(size).fill(1000),bottom=new Float32Array(size).fill(-1000);
  for(const [side,edge] of edges.entries()) {
    for(let k=1;k<edge.length;k++) {
      const a=edge[k-1],b=edge[k];
      const dx=b.x-a.x,dy=b.y-a.y;
      const x0=(a.x-iris[0])*4+size/2-.5, y0=(a.y-iris[1])*4+size/2-.5;
      for(let x=Math.max(0,Math.floor(x0-32));x<=Math.min(size-1,x0+4*dx+32);x++){
        const t=(x-x0)/(4*dx);
        if(t>=0 && t<=1) (side?bottom:top)[x]=y0+4*dy*t;
        const lo=Math.max(0,Math.floor(y0+Math.min(0,4*dy)-32));
        const hi=Math.min(size-1,y0+Math.max(0,4*dy)+32);
        for(let y=lo;y<=hi;y++){
          const u=x-x0,v=y-y0;
          const h=THREE.MathUtils.clamp((u*dx+v*dy)/(dx*dx+dy*dy),0,4);
          const d=(u-h*dx)**2+(v-h*dy)**2;
          const index=x+y*size;
          if(d<distances[index])distances[index]=d;
        }
      }
    }
  }
  for(let i=0;i<distances.length;i++){
    const x=i%size,y=Math.floor(i/size);
    const sign=y>=top[x]&&y<=bottom[x]?1:-1;
    pixels[i*4]=Math.round(127+sign*Math.min(127,Math.sqrt(distances[i])*4));
    pixels[i*4+1]=THREE.MathUtils.clamp(Math.round((y-top[x])*2),0,255);
    pixels[i*4+3]=255;
  }
  const tex=new THREE.DataTexture(pixels,size,size);
  tex.minFilter=tex.magFilter=THREE.LinearFilter;
  tex.needsUpdate=true;
  masks.set(edition,tex);
  return tex;
}

// No gaze-dependent vertex transforms. The face, its inlays and lids only
// inherit the existing chest breath. Turning is handled by the parent group.
const breathing=`
  #include <begin_vertex>
  float chest=smoothstep(-.47,-.23,position.y)*(1.-smoothstep(-.23,-.06,position.y));
  transformed.x+=chest*expression.y;
  transformed.z*=1.+chest*expression.y*2.;
  transformed.y+=smoothstep(-.42,-.07,position.y)*expression.y*.56;
`;

const eyeShader=`
  varying vec3 eyeLocal;
  uniform sampler2D eyeSocket;
  uniform vec2 eyeLook, glintCenter;
  uniform vec4 eyeSpec;
  uniform float palette;
  float disc(vec2 p,float radius,float aa){
    return 1.-smoothstep(radius-aa,radius+aa,length(p));
  }
  vec3 paintEye(vec3 base){
    vec2 face=(vec2(.5)-eyeLocal.zy)*498.;
    float side=face.x<eyeSpec.x ? 1. : -1.;
    vec2 local=vec2(eyeSpec.x-abs(face.x-eyeSpec.x),face.y)-eyeSpec.yz;
    vec2 p=vec2(local.x*side,local.y);
    float aa=clamp(.52*max(fwidth(p.x),fwidth(p.y)),.30,1.6);
    if(eyeLocal.x<.14 || max(abs(p.x),abs(p.y))>47.)return base;
    vec2 socket=palette<.5 ? vec2(0.) : texture2D(eyeSocket,.5+local/96.).rg;
    float rim=(socket.r*255.-127.)/16.;
    float shadow=socket.g*31.875;
    if(palette<.5){
      // Same curved lash and radial limit used by the Street blink shell.
      float x=local.x+eyeSpec.y, y=face.y;
      float t=clamp((x-141.)/81.,0.,1.);
      shadow=y-(190.+28.*t-18.*t*(1.-t));
      float ellipse=length(vec2((x-181.)/38.,(y-215.)/34.));
      rim=min(shadow,34.*(1.-ellipse));
    }
    if(rim<-.6-aa)return base;

    // Fixed sclera, contact shading under the lid and spherical falloff.
    bool sea=palette>.5&&palette<1.5;
    vec3 sclera=sea?vec3(.53,.78,.9):vec3(.74,.69,.63);
    float sphere=clamp(1.-dot(local+vec2(5.,0.),local+vec2(5.,0.))/1750.,0.,1.);
    sclera*=.63+.37*sqrt(sphere);
    float shade=(.62+.38*smoothstep(0.,13.,shadow))*(.74+.26*smoothstep(2.,10.,rim));

    // Translation in local units, with no scaling, UV warping or axis stretch.
    vec2 delta=eyeLook*vec2(1.,-1.);
    vec2 iris=p-delta;
    float radius=eyeSpec.w;
    float r=length(iris)/radius;
    float lower=smoothstep(-.55,1.,iris.y/radius);
    vec3 ring=sea?mix(vec3(.015,.28,.41),vec3(.09,.76,.92),lower)
                 :mix(vec3(.045,.013,.006),vec3(.127,.039,.012),lower);
    vec3 pupil=sea?vec3(.013,.21,.31):vec3(.030,.009,.005);
    vec3 limbus=sea?vec3(.008,.15,.22):vec3(.028,.006,.003);
    vec3 pigment=mix(pupil,ring,smoothstep(.58,.75,r));
    pigment=mix(pigment,limbus,smoothstep(.88,.99,r));
    vec3 color=mix(sclera,pigment,disc(iris,radius,aa))*shade;

    // Corneal reflections are anchored to the lens, not to the iris.
    vec2 lens=p-.15*delta;
    vec2 mainLight=lens-glintCenter;
    vec2 pinLight=lens-(palette<.5?vec2(8.,6.):vec2(9.,-5.));
    color+=vec3(.105,.095,.081)*exp(-dot(mainLight,mainLight)/70.);
    color=mix(color,vec3(1.83,1.79,1.7),disc(mainLight,sea?5.7:4.9,aa));
    color=mix(color,vec3(1.45,1.55,1.65),disc(pinLight,sea?3.1:1.85,aa));
    float width=palette<.5?3.1:3.6;
    vec3 liner=sea?vec3(.015,.033,.043):vec3(.041,.012,.006);
    color=mix(liner,color,smoothstep(width-aa,width+aa,rim));
    return mix(base,color,smoothstep(-.55-aa,.25+aa,rim));
  }
`;

export function bindEyes(mesh,edition,offset,motion={value:new THREE.Vector4()}) {
  const inlay=!!mesh.userData.streetInlay;
  const config=eyes[edition];
  const material=mesh.material;
  material.customProgramCacheKey=()=>inlay?'breathing-inlay':'rigid-eye-'+edition;
  material.onBeforeCompile=shader=>{
    shader.uniforms.expression=motion;
    shader.vertexShader='uniform vec4 expression;\n'+shader.vertexShader.replace('#include <begin_vertex>',breathing);
    if(inlay)return;
    Object.assign(shader.uniforms,{
      eyeSocket:{value:edition==='street'?null:socketMask(edition)},eyeLook:{value:offset},
      eyeSpec:{value:new THREE.Vector4(profiles[edition].axis,...config.iris,config.radius)},
      glintCenter:{value:new THREE.Vector2(...config.light)},palette:{value:config.color}
    });
    shader.vertexShader='varying vec3 eyeLocal;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\neyeLocal=position;');
    shader.fragmentShader=eyeShader+shader.fragmentShader.replace('#include <opaque_fragment>',
      'outgoingLight=paintEye(outgoingLight);\n#include <opaque_fragment>');
  };
}
