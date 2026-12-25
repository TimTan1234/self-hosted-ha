import * as THREE from 'three';
import type { garageScene } from '@/utils/garage';
import { load } from './load';
import { createView, motionLayer, release } from './view';
import { easeOutQuart, solveSpring } from './motion';

export { load };
type State = ReturnType<typeof garageScene>;
type Model = Awaited<ReturnType<typeof load>>;

function environment(renderer: THREE.WebGLRenderer, light: boolean) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color().setScalar(light ? .14 : .012);
  const soft = (w: number, h: number, x: number, y: number, z: number, i: number, ty = .5) => {
    const f = .45,
      m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          c: { value: new THREE.Color(i, i, i * 1.03) },
          s: { value: new THREE.Vector2(w, h) },
          f: { value: Math.min(f, Math.min(w, h) / 2) }
        },
        vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: 'varying vec2 u;uniform vec3 c;uniform vec2 s;uniform float f;void main(){vec2 d=min(u,1.-u)*s;gl_FragColor=vec4(c*smoothstep(0.,f,d.x)*smoothstep(0.,f,d.y),1.);}'
      }));
    m.position.set(x, y, z);
    m.lookAt(0, ty, 0);
    studio.add(m);
  };
  if (!light) {
    soft(8, 2.2, .3, 5.4, -.4, 5.2);
    soft(14, 1.1, 0, 3.4, -7, 5);
    soft(1.1, 4.2, -7.5, 2.3, .6, 2.6);
    soft(12, 1.5, -1, 4.6, 7.2, 2.2);
    soft(1.2, 2.6, -5.6, 1.7, 5.2, .8);
    soft(9, .16, -.5, 2.0, 8, 5);
  } else {
    soft(9, 4.2, 0, 5.2, .2, 4.4);
    soft(14, 1.0, 0, 3.4, -7, 2.2);
    soft(1.4, 4.4, -7.5, 2.6, .4, 2.6);
    soft(13, 1.7, -1, 4.2, 7.4, 2.5);
    soft(9, .22, -.5, 1.9, 8, 3.2);
    const fl = new THREE.Mesh(new THREE.CircleGeometry(16, 48), new THREE.MeshBasicMaterial({
      color: new THREE.Color().setScalar(.62)
    }));
    fl.rotation.x = -Math.PI / 2;
    fl.position.y = -.35;
    studio.add(fl);
  }

  const pm = new THREE.PMREMGenerator(renderer);
  const target = pm.fromScene(studio, .004, .1, 100, {
    size: 256
  });
  pm.dispose();
  release(studio);
  return target;
}

const strength = (state: State) => ({ ok: 1, half: .38, idle: 0, danger: 1 })[state.tone];
const green: [number, number, number] = [.1, .86, .36];
const tint = (state: State): [number, number, number] => state.tone === 'danger' ? [1, .16, .1] : green;

function samples(B: THREE.Vector2) {
  const rr = .95;
  const at = (t: number) => {
    const qx = B.x - rr,
      qy = B.y - rr,
      La = Math.PI / 2 * rr,
      L = 2 * qx + La + 2 * qy + .6 * La;
    let s = t * L;
    if (s < 2 * qx) return [qx - s, B.y];
    s -= 2 * qx;
    if (s < La) return [-qx - rr * Math.sin(s / rr), qy + rr * Math.cos(s / rr)];
    s -= La;
    if (s < 2 * qy) return [-B.x, qy - s];
    s -= 2 * qy;
    return [-qx - rr * Math.cos(s / rr), -qy - rr * Math.sin(s / rr)];
  };
  return Array.from({ length: 28 }, (_, i) => {
    const t = (i + .5) / 28,
      v = at(t);
    return new THREE.Vector3(v[0], v[1], 0);
  });
}

export function garage(canvas: HTMLCanvasElement, wall: boolean, data: Model, initial: State, light: boolean) {
  const { meta, indices, vertices, shadow } = data;
  const side = meta.port.side === 'left' ? 1 : -1;
  const cam = new THREE.PerspectiveCamera(21, 1, .1, 100);
  const background = () => new THREE.Color(getComputedStyle(canvas).getPropertyValue('--color-bg').trim());
  const physical = (color: THREE.ColorRepresentation, o: THREE.MeshPhysicalMaterialParameters = {}) => new THREE.MeshPhysicalMaterial({
    color,
    roughness: .4,
    ...o
  });
  const paint = physical(light ? meta.paint.light : meta.paint.dark, {
    metalness: meta.paint.metalness,
    roughness: meta.paint.roughness,
    clearcoat: 1,
    clearcoatRoughness: .06
  });
  const glass = physical(0x050607, {
      roughness: .05,
      envMapIntensity: light ? .55 : .8
    }),
    trim = physical(0x0b0c0e, {
      roughness: .5
    }),
    rubber = physical(0x0e0f10, {
      roughness: .85
    }),
    rim = physical(0x8a9098, {
      roughness: .28,
      metalness: .95
    });
  const head = new THREE.Color(2.2, 2.3, 2.5), rear = new THREE.Color(1.2, .05, .04);
  const lamp = new THREE.MeshBasicMaterial({ color: head }),
    tail = new THREE.MeshBasicMaterial({ color: rear });

  const scene = new THREE.Scene();
  const geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  // three 根据 normal 属性是否存在选择平滑着色，两个分量在顶点着色器中解码。
  const vb = new THREE.InterleavedBuffer(vertices, 6);
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(vb, 3, 0, true));
  geo.setAttribute('occl', new THREE.InterleavedBufferAttribute(vb, 1, 3, true));
  geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(vb, 2, 4, true));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);
  const mats = {
      lamp,
      tail,
      glass,
      rim,
      rubber,
      paint,
      trim
    },
    list = meta.parts.map(p => mats[p.role]);
  meta.parts.forEach((p, i) => geo.addGroup(p.start, p.count, i));
  const car = new THREE.Mesh(geo, list);
  car.scale.setScalar(meta.scale);
  scene.add(car);
  car.updateMatrixWorld(true);
  const ext = new THREE.Vector2(meta.floor[2] * 2, meta.floor[3] * 2);
  const occlusion = new THREE.DataTexture(shadow, meta.floor[0], meta.floor[1], THREE.RedFormat);
  occlusion.magFilter = occlusion.minFilter = THREE.LinearFilter;
  occlusion.unpackAlignment = 1;
  occlusion.needsUpdate = true;

  // 地面和车漆共用沿灯线弧长均分的 28 个采样点。
  const B = new THREE.Vector2(meta.half[0] + .26, 1.30);

  const soc = initial.level ?? -1;
  const power = strength(initial);
  const reflected = new THREE.Vector3(...tint(initial)).multiplyScalar((light ? .5 : 1) * power);
  const pts = samples(B);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShaderMaterial({
    uniforms: {
      side: { value: side },
      ao: { value: occlusion },
      ext: { value: ext },
      b: { value: B },
      soc: { value: soc },
      tgt: { value: initial.target ?? -1 },
      on: { value: power },
      g: { value: new THREE.Vector3(...tint(initial)) },
      bg: { value: background() },
      lite: { value: light ? 1 : 0 },
      glow: { value: 1 },
      idle: { value: new THREE.Vector3(.8, .84, .9) },
      pt: { value: pts }
    },
    vertexShader: 'uniform float side;varying vec2 p;void main(){vec4 w=modelMatrix*vec4(position,1.);p=w.xz*vec2(1.,side);gl_Position=projectionMatrix*viewMatrix*w;}',
    fragmentShader: `varying vec2 p;uniform sampler2D ao;uniform vec2 ext,b;uniform float soc,tgt,on,lite,glow;uniform vec3 g,bg,idle;uniform vec3 pt[28];const float r=.95;
  float peri(vec2 p){vec2 q=b-r;float La=1.5708*r,L=2.*q.x+La+2.*q.y+.6*La,s=-1.;if(p.x>-q.x)s=p.y>0.&&p.x<=q.x?q.x-p.x:-1.;else if(p.y>q.y)s=2.*q.x+r*atan(-p.x-q.x,p.y-q.y);else if(p.y>-q.y)s=2.*q.x+La+q.y-p.y;else s=2.*q.x+La+2.*q.y+r*atan(-p.y-q.y,-p.x-q.x);return s/L;}
  void main(){vec2 e=p/vec2(5.2,3.4);float pool=glow*exp(-dot(e,e));vec2 uv=p/ext+.5;float occ=1.;if(all(greaterThan(uv,vec2(0)))&&all(lessThan(uv,vec2(1)))){vec2 m=min(uv,1.-uv);occ=mix(1.,texture2D(ao,uv).r,smoothstep(0.,.16,min(m.x,m.y)));}
    vec3 col=mix(bg,mix(vec3(.058,.061,.068),vec3(.93,.94,.95),lite),pool);col*=mix(1.,mix(mix(.10,.16,lite),1.,pow(occ,mix(1.15,1.9,lite))),glow);
    vec2 q=abs(p)-b+r;float d=abs(length(max(q,0.))+min(max(q.x,q.y),0.)-r);float t=peri(p);float px=fwidth(d);
    float lit=1.-smoothstep(soc-.002,soc+.002,t);float core=1.-smoothstep(.013,.013+px*1.5,d);float sum=0.;for(int i=0;i<28;i++){vec2 v=p-pt[i].xy;sum+=pt[i].z/(dot(v,v)+.030);}
    vec3 tone=mix(idle*.55,g,on);float spill=sum*.00150*on*mix(1.,.5,lite);
    col+=tone*spill*mix(.35,1.,occ);float in01=step(0.,t)*step(t,1.);core*=in01;col=mix(col,tone*mix(1.9,mix(.42,1.,on),lite),core*lit);col=mix(col,mix(vec3(.11),vec3(.32),lite),core*(1.-lit)*.85*glow);float tick=(1.-smoothstep(.0022,.0034,abs(t-tgt)))*(1.-smoothstep(.055,.060,d))*in01;col=mix(col,mix(vec3(.80),vec3(.10),lite),tick);
    gl_FragColor=vec4(col,1.);float fade=smoothstep(1.,.25,length(p/vec2(10.5,7.5)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor=vec4(gl_FragColor.rgb*fade,fade);
  }`
  }));
  floor.material.transparent = true;
  floor.material.premultipliedAlpha = true;
  floor.renderOrder = -1;
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const body = [paint, glass, trim, rubber, rim];
  for (const m of body) m.side = THREE.DoubleSide;
  for (const m of body) m.onBeforeCompile = s => {
    s.uniforms.side = { value: side };
    s.uniforms.pt = { value: pts };
    s.uniforms.g = { value: reflected };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 wP;varying vec3 wN;varying float vO;attribute float occl;uniform float side;')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal=vec3(normal.xy,1.-abs(normal.x)-abs(normal.y));if(objectNormal.z<0.)objectNormal.xy=(1.-abs(objectNormal.yx))*vec2(objectNormal.x<0.?-1.:1.,objectNormal.y<0.?-1.:1.);objectNormal=normalize(objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nwP=(modelMatrix*vec4(position,1.)).xyz*vec3(1.,1.,side);wN=normalize(mat3(modelMatrix)*objectNormal)*vec3(1.,1.,side);vO=occl;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\nif(!gl_FrontFacing)gl_FragColor.rgb=vec3(.006);')
      // 只在法线变化剧烈的亚像素倒角上加粗糙度，抑制反光亮点，避免平滑曲面显出三角面。
      .replace('#include <lights_physical_fragment>', THREE.ShaderChunk.lights_physical_fragment.replaceAll('+= geometryRoughness', '+= smoothstep(.02,.2,geometryRoughness)'))
      .replace('#include <common>', '#include <common>\nvarying vec3 wP;varying vec3 wN;varying float vO;uniform vec3 pt[28];uniform vec3 g;')
      .replace('#include <aomap_fragment>', `
    float oc=clamp(vO,0.,1.),od=oc*oc;reflectedLight.indirectDiffuse*=od;float so=clamp(pow(saturate(dot(geometryNormal,geometryViewDir))+oc,exp2(-16.*material.roughness-1.))-1.+oc,0.,1.);reflectedLight.indirectSpecular*=so*mix(.5,1.,oc);
    #ifdef USE_CLEARCOAT
    clearcoatSpecularIndirect*=smoothstep(.05,.75,oc);
    #endif`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nfloat bl=0.;vec3 nn=normalize(wN);for(int i=0;i<28;i++){vec3 v=vec3(pt[i].x,0.,pt[i].y)-wP;float d2=dot(v,v)+.02;bl+=pt[i].z*max(dot(nn,v),0.)*max(-v.y,0.)/(d2*d2);}totalEmissiveRadiance+=diffuseColor.rgb*g*bl*.045*mix(1.,.15,metalnessFactor);');
  };

  const { x, y } = meta.port;
  const hit = new THREE.Raycaster(new THREE.Vector3(x, y, 5 * side), new THREE.Vector3(0, 0, -side)).intersectObject(car)[0];
  if (!hit) {
    release(scene);
    occlusion.dispose();
    throw Error('充电口不在车身上');
  }
  const port = hit.point,
    phase = { value: .3 },
    pulse = { value: Number(initial.flow) };
  const end = x > 0 ? 1 : -1;
  const point = (x: number, y: number, z: number) => new THREE.Vector3(port.x + x, y, port.z + side * z),
    curve = new THREE.CatmullRomCurve3(end > 0 ? [
      port, point(.01, y - .012, .15), point(.06, y - .25, .34),
      point(.16, .26, .46), point(.36, .05, .6), point(.7, .021, .74),
      point(1.5, .021, .95), point(3.6, .021, 1.7), point(16, .021, 6.6),
    ] : [port.clone(), port.clone().add(new THREE.Vector3(-.01, -.012, side * .15)), port.clone().add(new THREE.Vector3(-.10, -.28, side * .40)), point(-.30, .26, .62), point(-.62, .05, .80), point(-1.05, .021, .90), point(-1.9, .021, .84), point(-3.6, .021, .30), point(-8, .021, -.9)]);
  const cableMat = physical(light ? 0x34383d : 0x8d949e, {
    roughness: .42
  });
  cableMat.onBeforeCompile = s => {
    s.uniforms.ph = phase;
    s.uniforms.pulses = { value: end > 0 ? cable.getLength() / 4.11 : 2.2 };
    s.uniforms.on = pulse;
    s.uniforms.g = { value: new THREE.Vector3(...green) };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vL;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvL=uv.x;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vL;uniform float ph,on,pulses;uniform vec3 g;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nfloat k=fract(vL*pulses+ph);totalEmissiveRadiance+=g*on*(.05+1.6*pow(smoothstep(0.,1.,1.-abs(k-.5)*2.),6.));');
  };
  const path = curve.getPoints(260);
  for (const p of path) p.y = Math.max(p.y, .021);
  const cable = new THREE.CatmullRomCurve3(path);
  const geometry = new THREE.TubeGeometry(cable, end > 0 ? 680 : 320, .02, 14);
  const tube = new THREE.Mesh(geometry, cableMat);
  const plug = new THREE.Mesh(new THREE.CapsuleGeometry(.042, .13, 8, 24), trim.clone());
  plug.position.copy(curve.getPoint(.012));
  plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(.01));
  tube.layers.enable(motionLayer);
  scene.add(plug, tube);

  let turn = 0, turnVel = 0, viewW = 0, viewH = 0, back = 1;
  function placeCamera(w: number, h: number) {
    viewW = w;
    viewH = h;
    const phone = w < h,
      az = (phone ? 47 : 30) * Math.PI / 180 + turn * Math.PI / 180,
      el = (phone ? 12 : 9) * Math.PI / 180;
    const distance = back * (phone ? 26.6 * Math.max(1, .46 * h / w) : 12.6 * Math.max(1, 1.32 * h / w));
    cam.fov = phone ? 25 : 21;
    cam.position.set(-Math.sin(az) * Math.cos(el) * distance, .55 + Math.sin(el) * distance, side * Math.cos(az) * Math.cos(el) * distance);
    cam.lookAt(0, .55, 0);
    cam.setViewOffset(w, h, w * (phone ? .02 * side * end : -.085), h * (phone ? .012 : -.06), w, h);
    cam.updateMatrixWorld();
    const box = new THREE.Box2();
    const pos = tube.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(pos, i).project(cam);
      box.expandByPoint(new THREE.Vector2((point.x + 1) * w / 2, (point.y + 1) * h / 2));
    }
    box.expandByScalar(3);
    view.renderer.setScissor(Math.floor(box.min.x), Math.floor(box.min.y), Math.ceil(box.max.x - box.min.x), Math.ceil(box.max.y - box.min.y));
  }
  const view = createView(canvas, cam, wall, placeCamera, scene);
  let env = environment(view.renderer, light);
  scene.environment = env.texture;
  view.renderer.toneMappingExposure = light ? 1 : 1.05;
  const uniforms = floor.material.uniforms;
  let level = soc, flow = Number(initial.flow);
  // What the entrance still holds back: the light line, its light on the car, the current in the cable.
  let line = 1, lit = 1, live = 1;
  function shine() {
    uniforms.soc.value = level < 0 ? level : level * line;
    pts.forEach((p, i) => p.z = THREE.MathUtils.clamp(uniforms.soc.value * 28 - i, 0, 1));
    pulse.value = flow * live;
    // The studio light stays out at first, so that the light line finds the car in the dark.
    const glow = THREE.MathUtils.lerp(.05 + .95 * lit, 1, uniforms.lite.value);
    scene.environmentIntensity = uniforms.glow.value = glow;
    lamp.color.copy(head).multiplyScalar(glow);
    tail.color.copy(rear).multiplyScalar(glow);
  }

  function update(state: State, lite: boolean, first = false) {
    if (lite !== light) {
      light = lite;
      env.dispose();
      env = environment(view.renderer, light);
      scene.environment = env.texture;
    }
    const start = level,
      from = uniforms.on.value,
      old = uniforms.g.value.clone();
    const previousTarget = uniforms.tgt.value;
    const end = state.level ?? -1,
      color = new THREE.Vector3(...tint(state));
    const base = paint.color.clone(),
      cable = cableMat.color.clone(),
      bg = uniforms.bg.value.clone();
    const next = new THREE.Color(light ? meta.paint.light : meta.paint.dark),
      ground = background();
    const cord = new THREE.Color(light ? 0x34383d : 0x8d949e);
    const wasLight = uniforms.lite.value,
      wasFlow = flow;
    const opacity = cableMat.opacity;

    function step(t: number) {
      const k = t === 1 ? 1 : easeOutQuart(t);
      const alpha = THREE.MathUtils.lerp(opacity, Number(state.wired), k);
      tube.visible = plug.visible = alpha > 0;
      for (const material of [cableMat, plug.material]) {
        material.opacity = alpha;
        if (material.transparent !== (alpha < 1)) {
          material.transparent = alpha < 1;
          material.needsUpdate = true;
        }
      }
      level = THREE.MathUtils.lerp(start, end, k);
      uniforms.tgt.value = previousTarget < 0 || state.target === null
        ? state.target ?? -1 : THREE.MathUtils.lerp(previousTarget, state.target, k);
      uniforms.on.value = THREE.MathUtils.lerp(from, strength(state), k);
      uniforms.g.value.lerpVectors(old, color, k);
      uniforms.lite.value = THREE.MathUtils.lerp(wasLight, Number(light), k);
      reflected.copy(uniforms.g.value).multiplyScalar((1 - .5 * uniforms.lite.value) * uniforms.on.value);
      paint.color.lerpColors(base, next, k);
      cableMat.color.lerpColors(cable, cord, k);
      uniforms.bg.value.lerpColors(bg, ground, k);
      glass.envMapIntensity = .8 - .25 * uniforms.lite.value;
      view.renderer.toneMappingExposure = 1.05 - .05 * uniforms.lite.value;
      flow = THREE.MathUtils.lerp(wasFlow, Number(state.flow), k);
      shine();
    }
    if (first) {
      view.stop('default');
      step(1);
    }
    else view.animate(340, step);
    view.loop(30, state.flow ? ms => {
      phase.value = (phase.value + ms / 2200) % 1;
    } : undefined);
  }
  function rotate(degrees?: number, velocityDegPerMs?: number) {
    if (degrees != null) {
      turn = degrees;
      turnVel = 0;
      view.animate(1, () => {
        turn = degrees;
        if (viewW && viewH) placeCamera(viewW, viewH);
      }, 'rotate');
      return;
    }
    const vel = velocityDegPerMs ?? turnVel;
    const goal = turn + vel * 160;
    const spring = solveSpring(0.42, 1, turn - goal, vel, 0.04, 0.002);
    view.animate(spring.duration, t => {
      if (t === 1) {
        turn = goal;
        turnVel = 0;
      } else {
        const ms = t * spring.duration;
        turn = goal + spring.position(ms);
        turnVel = spring.velocity(ms);
      }
      if (viewW && viewH) placeCamera(viewW, viewH);
    }, 'rotate');
  }
  function resetView() {
    const wrapped = ((turn + 180) % 360 + 360) % 360 - 180;
    turn = wrapped;
    const spring = solveSpring(0.38, 1, wrapped, turnVel, 0.04, 0.002);
    view.animate(spring.duration, t => {
      if (t === 1) {
        turn = 0;
        turnVel = 0;
      } else {
        const ms = t * spring.duration;
        turn = spring.position(ms);
        turnVel = spring.velocity(ms);
      }
      if (viewW && viewH) placeCamera(viewW, viewH);
    }, 'rotate');
  }
  update(initial, light, true);
  // The light line runs to the battery level, its light finds the car, and the camera settles.
  function arrive(still = false) {
    const ms = still ? 1 : 1250;
    const part = (t: number, from: number, to: number) => THREE.MathUtils.clamp((t - from) / (to - from), 0, 1);
    // A finger on the car takes over the key 'rotate' and ends this turn.
    turnVel = 0;
    view.animate(ms, t => { turn = -13 * (1 - easeOutQuart(t)); }, 'rotate');
    view.animate(ms, t => {
      line = easeOutQuart(part(t, .04, .86));
      lit = THREE.MathUtils.smoothstep(t, .1, .72);
      live = part(t, .86, 1);
      back = 1 + .07 * (1 - easeOutQuart(t));
      shine();
      if (viewW && viewH) placeCamera(viewW, viewH);
    }, 'arrive');
  }
  return {
    arrive,
    ...view,
    update,
    rotate,
    resetView,
    getTurn: () => turn,
    dispose() {
      env.dispose();
      occlusion.dispose();
      view.dispose();
    }
  };
}
