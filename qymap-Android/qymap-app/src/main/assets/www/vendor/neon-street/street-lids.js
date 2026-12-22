import * as THREE from 'three';

// Keep the eyelids on the original curved surface, including the corners.
// Share vertex buffers, but draw only triangles around each eye.
function eyePatch(source, right) {
  const p=source.attributes.position;
  const keep=new Uint8Array(p.count);
  for(let i=0;i<p.count;i++){
    const x=(.5+(right?1:-1)*p.getZ(i))*498;
    const y=(.5-p.getY(i))*498;
    keep[i]=p.getX(i)>.17 && x>122 && x<236 && y>170 && y<265;
  }
  // Smooth over the raised painted lash. Retain the sphere's large-scale
  // curvature and allow clearance for the moving iris on oblique views.
  const grid=new Float32Array(120*110);
  const key=i=>Math.round((.5-Math.abs(p.getZ(i)))*498)-120+
    (Math.round((.5-p.getY(i))*498)-165)*120;
  for(let i=0;i<p.count;i++) if(keep[i]){
    const k=key(i);
    grid[k]=Math.max(grid[k],p.getX(i));
  }
  const patch=new THREE.BufferGeometry();
  const indices=[], src=source.index.array;
  for(let i=0;i<src.length;i+=3){
    if(keep[src[i]] || keep[src[i+1]] || keep[src[i+2]]) indices.push(src[i],src[i+1],src[i+2]);
  }
  const remap=new Map(), points=[], normals=[];
  patch.setIndex(indices.map(i=>{
    if(remap.has(i)) return remap.get(i);
    const k=key(i);
    let sum=0,weight=0;
    for(let row=-8;row<=8;row++) for(let col=-8;col<=8;col++){
      const z=grid[k+row*120+col];
      if(!z) continue;
      const w=Math.exp(-(col*col+row*row)/32);
      sum+=z*w;
      weight+=w;
    }
    const index=remap.size;
    remap.set(i,index);
    points.push((weight?sum/weight:p.getX(i))+.006,p.getY(i),p.getZ(i));
    normals.push(1,0,0);
    return index;
  }));
  patch.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  patch.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  patch.boundingSphere=new THREE.Sphere(new THREE.Vector3(),1);
  return patch;
}

// Local units match the 498-unit projection of Street's painted eyelids.
// One opening for both pieces prevents independent contours crossing.
const coverage=`
  float x=lidCoord.x;
  float y=lidCoord.y;
  float t=clamp((x-141.)/81.,0.,1.);
  float bow=4.*t*(1.-t);
  float top=190.+t*28.-4.5*bow;
  // The inner half of the painted iris curves up sooner than the
  // outline of the sclera. Follow it at contact to avoid a white crescent.
  float seam=190.+28.*t+(39.-17.*t)*bow;
  float lower=215.+.045*(x-181.)+32.*sqrt(max(0.,1.-pow(abs((x-181.)/37.),2.)));
  float p=blink;
  float high=mix(top,seam,p);
  // Hold the lower rim through mid-blink, then ease it up into contact.
  float tuck=smoothstep(.29,.83,upperLid ? p*p : closure);
  float low=mix(lower,seam,tuck);
  // Release the middle first. Independent upper/lower interpolation
  // previously opened a narrow slit at each corner ahead of the pupil.
  // Redistribute the travel instead of expanding the mask or tinting sclera.
  float release=smoothstep(.49,.96,p);
  float span=max(0.,1.-pow(abs((x-183.)/39.),2.));
  // A narrower initial arc releases at the pupil. The 7/6 factor
  // preserves the integral when changing from span² to span³.
  float core=mix(1.,(7./6.)*span,smoothstep(.69,.94,p));
  float aperture=68.*(1.-p)*span*span*core;
  // Lift the upper edge first on release, leaving the lower rim at
  // the contact line until the centre of the opening is established.
  high=mix(high,low-aperture,release);
  float bound=length(vec2((x-181.)/38.,(y-215.)/34.));
  float mask=smoothstep(130.,137.,x)*(1.-smoothstep(224.,230.,x))
    *smoothstep(top-12.,top-4.,y);
  float footprint=max(1.-smoothstep(1.035,1.22,bound),
      (1.-smoothstep(5.,9.,abs(y-top))));
  mask*=footprint;
  float endFade=smoothstep(138.,144.,x)*(1.-smoothstep(217.,224.,x));
  float width=(2.1+1.15*(1.-p))*endFade;
  float line=1.-smoothstep(width-.45,width+.45,abs(y-high));

  float openArea=(1.-smoothstep(.908,.967,bound))*smoothstep(high-.8,high+.8,y)
    *(1.-smoothstep(low-.55,low+.55,y));
  float split=high+width+1.;
  if(upperLid ? y>split : y<=split) discard;
  float lowerInk=1.-smoothstep(1.,2.,abs(y-low));
  lowerInk*=smoothstep(4.,11.,low-high)*(1.-smoothstep(.96,1.03,bound));
  float sideInk=smoothstep(.903,.956,bound)*(1.-smoothstep(.968,1.003,bound))
    *smoothstep(high-1.,high+1.,y)*(1.-smoothstep(low-1.,low+1.,y));
  float ink=max(max(line*endFade,lowerInk),sideInk)*smoothstep(132.,138.,x)*(1.-smoothstep(224.,229.,x));
  // Blend only on adjacent fur, outside the painted lash and sclera.
  float margin=smoothstep(1.,1.16,bound);
  float skinBlend=smoothstep(top-14.,top+2.,y)
    *smoothstep(128.,144.,x)*(1.-smoothstep(218.,234.,x));
  float cover=mask*(1.-openArea)*mix(1.,skinBlend,margin);
  float alpha=max(cover,ink*footprint)*smoothstep(.0,.14,p);
  // Composite the antialiased rim against the visible eye only once.
  ink=mix(ink,1.,smoothstep(.01,.9,openArea));
  if(alpha<.001) discard;
  float roll=exp(-abs(y-high)*.135);
  diffuseColor.rgb=mix(diffuseColor.rgb*(1.02+.20*smoothstep(202.,248.,y)-.09*roll+.06*bow*sin(clamp((y-top)/48.,0.,1.)*3.14)),vec3(.044,.013,.006),ink);
  diffuseColor.a=alpha;
`;

export function streetLids(mesh){
  const group=new THREE.Group();
  group.name='Eyelids';
  const blink={value:0};
  // The original lash is painted onto a raised ridge. Hide its pigment
  // locally during the blink, even when seen past the shell at an angle.
  const gazeShader=mesh.material.onBeforeCompile;
  mesh.material.onBeforeCompile=shader=>{
    gazeShader(shader);
    shader.uniforms.streetBlink=blink;
    shader.vertexShader='uniform float streetBlink; varying vec3 streetLocal;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nstreetLocal=position;');
    // Suppress the specular highlight of the old raised lash as well.
    shader.vertexShader=shader.vertexShader.replace('#include <beginnormal_vertex>',`
      #include <beginnormal_vertex>
      if(position.x>.17){
        vec2 q=(.5-vec2(abs(position.z),position.y))*498.;
        float f=clamp((q.x-141.)/81.,0.,1.);
        float oldY=190.+28.*f-18.*f*(1.-f);
        float blend=smoothstep(134.,141.,q.x)*(1.-smoothstep(222.,229.,q.x))
          *(1.-smoothstep(3.5,7.,abs(q.y-oldY)))*smoothstep(0.,.14,streetBlink);
        vec3 skinNormal=normalize(vec3(1.,(221.-q.y)*.005,sign(position.z)*(.28+(180.-q.x)*.006)));
        objectNormal=normalize(mix(objectNormal,skinNormal,blend));
        // Soften the cheek shading beneath the eye without changing gaze or blink geometry.
        float cheek=smoothstep(130.,144.,q.x)*(1.-smoothstep(222.,236.,q.x))*smoothstep(234.,244.,q.y)*(1.-smoothstep(263.,274.,q.y));
        objectNormal=normalize(mix(objectNormal,skinNormal,.7*cheek));
      }
    `);
    shader.fragmentShader='varying vec3 streetLocal; uniform float streetBlink;\n'+
      shader.fragmentShader.replace('#include <map_fragment>',`
        #include <map_fragment>
        if(streetBlink>0. && streetLocal.x>.17){
          vec2 q=(.5-vec2(abs(streetLocal.z),streetLocal.y))*498.;
          float f=clamp((q.x-141.)/81.,0.,1.);
          float oldY=190.+28.*f-18.*f*(1.-f);
          float region=smoothstep(134.,139.,q.x)*(1.-smoothstep(224.,228.,q.x))
            *(1.-smoothstep(4.7,7.,abs(q.y-oldY)));
          diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.58,.135,.018),
            region*smoothstep(0.,.14,streetBlink));
        }
      `);
  };
  const lowerTravel={value:0};
  for(const right of [false,true]){
    const patch=eyePatch(mesh.geometry,right);
    for(const upper of [true,false]){
      const material=new THREE.MeshStandardMaterial({
        color:0xc96524,roughness:mesh.material.roughness,metalness:mesh.material.metalness,transparent:true,
        polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2,depthWrite:false
      });

      material.onBeforeCompile=shader=>{
        shader.uniforms.blink=blink;
        shader.uniforms.upperLid={value:upper};
        shader.uniforms.closure=upper?blink:lowerTravel;

        shader.vertexShader='varying vec2 lidCoord;\n'+shader.vertexShader.replace(
          '#include <begin_vertex>',`
          #include <begin_vertex>
          lidCoord=vec2(.5-abs(position.z),.5-position.y)*498.;
          float d=lidCoord.y-(190.+.34*(lidCoord.x-141.));
          transformed.x+=.001+.007*exp(-d*d/160.);
          `).replace('#include <beginnormal_vertex>',`
          #include <beginnormal_vertex>
          float a=(.5-abs(position.z))*498.;
          float b=(.5-position.y)*498.;
          // Follow the rounded cheek near the rim and the cornea inside.
          float dome=1.-smoothstep(.2,1.32,length(vec2((a-181.)/38.,(b-215.)/34.)));
          objectNormal=normalize(vec3(1.,(218.-b)*(.005+.005*dome),
            sign(position.z)*(.29+(180.-a)*(.006+.005*dome))));
          `);
        shader.fragmentShader='varying vec2 lidCoord; uniform float blink, closure; uniform bool upperLid;\n'+
          shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\n'+coverage);
      };
      const piece=new THREE.Mesh(patch,material);
      piece.name=(right?'Right':'Left')+(upper?'UpperLid':'LowerLid');
      group.add(piece);

    }
  }
  mesh.add(group);
  let warm=true;
  return m=>{
    group.visible=warm||m.x>.001; warm=false;
    blink.value=m.x;
    group.position.set(0,m.y*.56,0);
    lowerTravel.value=m.x*m.x;
  };
}
