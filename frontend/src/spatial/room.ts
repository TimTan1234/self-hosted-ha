import * as THREE from 'three';
import { createView, release } from './view';
import { loadModel } from './load';
import { easeOutQuart, rubberBand, solveSpring } from './motion';
import type { Layout, lighting, Point, ProjectedMarker } from '@/utils/room3d';
import { readRoom, type RoomData, type Header } from './roomFile';

const MAX_CACHED_ROOMS = 8;
interface RoomCacheEntry {
  promise: Promise<RoomData>;
  waiters: Set<AbortSignal>;
  controller: AbortController;
  settled: boolean;
}
const decoded = new Map<string, RoomCacheEntry>();

function evictRooms() {
  if (decoded.size <= MAX_CACHED_ROOMS) return;
  for (const [key, entry] of decoded) {
    if (decoded.size <= MAX_CACHED_ROOMS) break;
    if (entry.settled) decoded.delete(key);
  }
}

export function loadRoom(url: string, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject<RoomData>(signal.reason);
  let entry = decoded.get(url);
  if (entry) {
    decoded.delete(url);
    decoded.set(url, entry);
  } else {
    const controller = new AbortController();
    const waiters = new Set<AbortSignal>();
    const current: RoomCacheEntry = {
      promise: fetchRoom(url, controller.signal),
      waiters,
      controller,
      settled: false,
    };
    const cleanup = new Map<AbortSignal, () => void>();
    const onSettled = (ok: boolean) => {
      current.settled = true;
      for (const [w, fn] of cleanup) w.removeEventListener('abort', fn);
      cleanup.clear();
      waiters.clear();
      if (ok) evictRooms();
      else if (decoded.get(url) === current) decoded.delete(url);
    };
    current.promise.then(() => onSettled(true), () => onSettled(false));
    (current as RoomCacheEntry & { _cleanup?: Map<AbortSignal, () => void> })._cleanup = cleanup;
    decoded.set(url, current);
    entry = current;
  }
  if (!entry.settled && !entry.waiters.has(signal)) {
    const current = entry;
    const cleanup = (current as RoomCacheEntry & { _cleanup?: Map<AbortSignal, () => void> })._cleanup!;
    const onAbort = () => {
      current.waiters.delete(signal);
      cleanup.delete(signal);
      if (!current.settled && current.waiters.size === 0) {
        if (decoded.get(url) === current) decoded.delete(url);
        current.controller.abort(signal.reason);
      }
    };
    current.waiters.add(signal);
    cleanup.set(signal, onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return entry.promise;
}

function fetchRoom(url: string, signal: AbortSignal) {
  return loadModel(url, signal, async bytes => {
    signal.throwIfAborted();
    if (typeof Worker === 'undefined') return readRoom(bytes);
    const worker = new Worker(new URL('./roomWorker.ts', import.meta.url), { type: 'module' });
    let onAbort: (() => void) | undefined;
    try {
      return await new Promise<RoomData>((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        worker.onerror = reject;
        worker.onmessage = e => e.data ? resolve(e.data) : reject(Error('无法读取房间'));
        worker.postMessage(bytes, [bytes]);
      });
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      worker.terminate();
    }
  });
}

type Light = ReturnType<typeof lighting>;
const film = `
uniform float ex;
vec3 film(vec3 x) {
  x *= ex;
  float m = max(x.r,max(x.g,x.b));
  vec3 t = vec3(1.) - exp(-x*1.25);
  vec3 d = mix(t,vec3(1.)-exp(-vec3(m)*1.25),smoothstep(.9,4.5,m)*.55);
  return pow(d,vec3(1./2.2));
}
vec4 finish(vec3 x) {
  float noise = fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
  return vec4(film(x)+(noise-.5)/255.,1.);
}`;
const shade = `
  vec3 li = c[0]*a.x+c[1]*a.y+c[2]*a.z+c[3]*a.w+
            c[4]*b.x+c[5]*b.y+c[6]*b.z+c[7]*b.w+
            c[8]*d.x+c[9]*d.y+c[10]*d.z+c[11]*d.w;
  gl_FragColor=finish(li*q+e);`;
const flat = 'varying vec2 u; void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';

function build(scene: THREE.Scene, { S, mesh, ghost, maps }: RoomData) {
  const vectors = (n: number) => Array.from({length:n}, () => new THREE.Vector3());
  const layers = [S.max, ...S.planes.map(p => p.max)].map(max => ({ max, value: vectors(12) }));
  const uni = {
    c: layers[0], k: {value: vectors(16)}, T: {value: 0}, ex: {value: 0},
    sky: {value: new THREE.Vector3()}, lo: {value: new THREE.Vector3(...S.lo)}, span: {value: S.span},
  };
  const textures: THREE.Texture[] = [];
  function add(geometry: THREE.BufferGeometry, vertexShader: string, fragmentShader: string,
    extra: Record<string,THREE.IUniform> = {}) {
    const material = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: {...uni,...extra},
      vertexShader, fragmentShader: film + fragmentShader });
    const obj = new THREE.Mesh(geometry, material);
    obj.frustumCulled = false;
    scene.add(obj);
    return obj;
  }
  const g = new THREE.BufferGeometry();
  const vb = new THREE.InterleavedBuffer(mesh.vertex, 4);
  const lb = new THREE.InterleavedBuffer(mesh.light, S.width);
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(vb, 3, 0, true));
  for (let i = 0; i < S.width/4; i++)
    g.setAttribute('ABD'[i], new THREE.InterleavedBufferAttribute(lb, 4, i*4, true));
  g.setAttribute('G', new THREE.BufferAttribute(mesh.material, 4));
  if (mesh.morph) g.setAttribute('Z', new THREE.BufferAttribute(mesh.morph, 4));
  g.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  const vary = 'centroid varying vec4 a,b,d; centroid varying float q; centroid varying vec3 e;';
  add(g, `
    uniform vec3 k[16],lo;
    uniform float span,T;
    attribute vec4 A,B,D,G;
    ${mesh.morph ? 'attribute vec4 Z;' : ''}
    ${vary}
    void main(){
      a=A*A; b=B*B; d=D*D;
      q=G.x/255.;
      e=G.y>254.?vec3(0.):k[int(G.y+.5)]*G.z/40.;
      vec3 p=(position${mesh.morph ? '+Z.xyz/65535.*T' : ''})*span+lo;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
    }`, `uniform vec3 c[12]; ${vary} void main(){${shade}}`);

  S.planes.forEach((p,n) => {
    const tx = [0,1,2].map(i => {
      const data = maps[n][i];
      const t = new THREE.DataTexture(data ?? new Uint8Array(4), data ? p.nu : 1, data ? p.nv : 1);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      textures.push(t);
      return { value: t };
    });
    const U = p.nu*p.step, V = p.nv*p.step;
    const xyz: number[] = [], uv: number[] = [], indices: number[] = [];
    function vertex(a: number,b: number) {
      xyz.push(...p.o.map((x,k) => x + p.u[k]*a + p.v[k]*b));
      uv.push(a/U,b/V);
    }
    if (p.poly) {
      p.poly.forEach(q => vertex(...q));
      for (let i=1; i<p.poly.length-1; i++) indices.push(0,i,i+1);
    } else for (const [a,b,x,y] of p.cells ?? [[0,0,U,V]]) {
      const i = xyz.length/3;
      vertex(a,b); vertex(x,b); vertex(x,y); vertex(a,y);
      indices.push(i,i+1,i+2,i,i+2,i+3);
    }
    const f = new THREE.BufferGeometry();
    f.setAttribute('position', new THREE.Float32BufferAttribute(xyz,3));
    f.setAttribute('uv', new THREE.Float32BufferAttribute(uv,2));
    f.setIndex(indices);
    add(f,flat,`
      uniform vec3 c[12];
      uniform float q;
      uniform sampler2D ta,tb,td;
      varying vec2 u;
      void main(){
        vec4 a=texture2D(ta,u), b=texture2D(tb,u), d=texture2D(td,u);
        a*=a; b*=b; d*=d;
        vec3 e=vec3(0.);
        ${shade}
      }`, {c:layers[n+1],ta:tx[0],tb:tx[1],td:tx[2],q:{value:p.albedo}});
  });
  const fan = { value: 0 }, tint = { value: new THREE.Vector3() };
  if (ghost) {
    const geometry = new THREE.BufferGeometry();
    const vertices = new THREE.InterleavedBuffer(ghost.vertex, 4);
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(vertices, 3, 0, true));
    geometry.setAttribute('opacityPair', new THREE.BufferAttribute(ghost.opacity, 2));
    geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(ghost.normal, 4), 3, 0, true));
    geometry.setIndex(new THREE.BufferAttribute(ghost.index, 1));
    const varying = 'centroid varying vec3 n,v; centroid varying float a,disc;';
    const vertex = `uniform vec3 lo; uniform float span,fan; attribute vec2 opacityPair;
      ${varying}
      void main(){
        vec4 p=modelViewMatrix*vec4(position*span+lo,1.);
        n=normalMatrix*normal; v=-p.xyz;
        disc=1.-opacityPair.x;
        a=mix(opacityPair.x,opacityPair.y,fan);
        gl_Position=a>0.?projectionMatrix*p:vec4(2.);
      }`;
    const depth = add(geometry, vertex, 'void main(){gl_FragColor=vec4(0.);}', { fan });
    depth.material.colorWrite = false;
    depth.renderOrder = 5;
    const glass = add(geometry, vertex, `uniform vec3 tint;
      ${varying}
      void main(){
        float f=1.-abs(dot(normalize(n),normalize(v)));
        gl_FragColor=vec4(tint,mix((.16+.5*pow(f,1.6))*.5,.62,disc)*a);
      }`, { fan, tint });
    glass.material.transparent = true;
    glass.material.depthWrite = false;
    glass.renderOrder = 6;
  }
  const w = S.window;
  if (w) {
    const pane = add(new THREE.PlaneGeometry(w.z1-w.z0,w.y1-w.y0),flat,
      'uniform vec3 sky; varying vec2 u; void main(){gl_FragColor=finish(sky*mix(.75,1.1,u.y));}');
    pane.rotation.y = Math.PI/2;
    pane.position.set(-S.wall+.01,(w.y0+w.y1)/2,(w.z0+w.z1)/2);
  }
  return {
    apply(light: Light) {
      light.k.forEach((v,i) => uni.k.value[i].fromArray(v));
      for (const { value, max } of layers)
        light.c.forEach((v,i) => value[i].fromArray(v).multiplyScalar(max[i] ?? 0));
      fan.value = light.fan;
      tint.value.set(.86,.90,.98).lerp(new THREE.Vector3(.32,.35,.40), light.day);
      uni.T.value = light.t;
      uni.sky.value.fromArray(light.sky);
      uni.ex.value = light.ex;
    },
    dispose() {
      textures.forEach(t => t.dispose());
      release(scene);
      scene.clear();
    },
  };
}

function fit(cam: THREE.PerspectiveCamera, S: Header, W: number, H: number, free: DOMRect,
  angle: Layout['phone'], turn: number, tilt: number, zoom: number, target: THREE.Vector3, base: number, reference = H) {
  cam.fov = Math.atan(Math.tan(base*Math.PI/360)*H/reference)*360/Math.PI;
  cam.clearViewOffset();
  cam.aspect = W/H;
  const [w,h,d] = S.size;
  const mid = new THREE.Vector3(w/2,h*.42,d/2);
  const corners = [-S.wall,w].flatMap(x => [-S.wall,h].flatMap(y =>
    [-S.wall,d].map(z => new THREE.Vector3(x,y,z)))).filter(v => v.x <= 0 || v.y <= 0 || v.z <= 0);
  const az = (angle.azimuth+turn)*Math.PI/180, el = (angle.elevation+tilt)*Math.PI/180;
  const dir = new THREE.Vector3(Math.sin(az)*Math.cos(el), Math.sin(el), Math.cos(az)*Math.cos(el));
  const box = new THREE.Box3(), v = new THREE.Vector3();
  function place(distance: number) {
    cam.position.copy(mid).addScaledVector(dir,distance);
    cam.lookAt(mid);
    const reach = Math.max(5.5, Math.hypot(w, h, d) * 0.6);
    cam.near = Math.max(.2, distance - reach);
    cam.far = distance + reach;
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    box.makeEmpty();
    for (const p of corners) box.expandByPoint(v.copy(p).project(cam));
  }
  let lo = 4, hi = Math.max(80, Math.hypot(w, h, d) * 8);
  for (let i=0; i<30; i++) {
    const distance = (lo+hi)/2;
    place(distance);
    box.getSize(v);
    if (v.x*W/2 > free.width || v.y*H/2 > free.height) lo=distance;
    else hi=distance;
  }
  place(hi);
  box.getCenter(v);
  v.lerp(target.clone().project(cam), (zoom-1)*1.2);
  const centerY = THREE.MathUtils.lerp(free.y+free.height/2,H/2,zoom-1);
  cam.setViewOffset(W,H,(1+v.x)*W/2-(free.x+free.width/2)/zoom,
    (1-v.y)*H/2-centerY/zoom,W/zoom,H/zoom);
}

// Where points of a model are on its resting picture of W x H pixels.
export function onPicture(
  S: Pick<Header, 'size' | 'wall'>,
  angle: Layout['phone'],
  W: number,
  H: number,
  points: number[][],
): [number, number][] {
  const cam = new THREE.PerspectiveCamera();
  fit(cam, S as Header, W, H, new DOMRect(0, 0, W, H), angle, 0, 0, 1, new THREE.Vector3(), 26);
  return points.map(at => {
    const v = new THREE.Vector3(...at).project(cam);
    return [(1 + v.x) * W / 2, (1 - v.y) * H / 2];
  });
}

export function travelPose(
  start: { turn: number; tilt: number; zoom: number },
  end: { turn: number; tilt: number },
  progress: number,
  startProgress: number,
  goal: 0 | 1,
) {
  const all = Math.abs(goal - startProgress) || 1;
  const left = Math.abs(goal - progress) / all;
  return {
    turn: end.turn + (start.turn - end.turn) * left,
    tilt: end.tilt + (start.tilt - end.tilt) * left,
    zoom: 1 + (start.zoom - 1) * left,
  };
}

export function travelSpring(progress: number, velocity: number, goal: 0 | 1) {
  return solveSpring(goal ? .46 : .40, 1, progress - goal, velocity, .0006, .00002);
}

export function room(canvas: HTMLCanvasElement, wall: boolean, bounds: () => DOMRect,
  project?: (markers: ProjectedMarker[]) => void) {
  const base = wall ? 24 : 26;
  const cam = new THREE.PerspectiveCamera(base);
  const view = createView(canvas,cam,wall,() => position());
  view.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  let model: ReturnType<typeof build>, header: Header, layout: Layout, light: Light;
  const flows = new Map<string, ReturnType<typeof airSheet>>();
  let turn = 0, turnVel = 0, tilt = 0, tiltVel = 0, zoom = 1, zoomVel = 0;
  let origin: DOMRect | undefined;
  let progress = 0, progressVel = 0;
  let sharpen: number | undefined;
  let finishTravel: (() => void) | undefined;
  function cancelTravel() {
    clearTimeout(sharpen);
    if (finishTravel) window.removeEventListener('resize', finishTravel);
    finishTravel = undefined;
    view.stop('enter');
  }
  function angleBounds() {
    const base = layout ? (wall ? (layout.wall ?? layout.phone) : layout.phone) : { azimuth: 35, elevation: 36 };
    return {
      minTurn: 6 - base.azimuth,
      maxTurn: 84 - base.azimuth,
      minTilt: 16 - base.elevation,
      maxTilt: 68 - base.elevation,
    };
  }
  function applyBound(value: number, min: number, max: number) {
    if (value < min) return min - rubberBand(min - value, 14);
    if (value > max) return max + rubberBand(value - max, 14);
    return value;
  }
  function area() {
    const dest = bounds();
    if (!origin) return dest;
    const mix = (a: number, b: number) => a + (b - a) * progress;
    return new DOMRect(mix(origin.x, dest.x), mix(origin.y, dest.y),
      mix(origin.width, dest.width), mix(origin.height, dest.height));
  }
  const target = new THREE.Vector3();
  const targetVel = new THREE.Vector3();
  // While the room swings into place, its dots already wait where it will come to rest.
  let swung = { turn: NaN, to: 0 };
  function position() {
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!model || !W || !H) return;
    const look = (angle: number) => fit(cam,header,W,H,area(),wall ? (layout.wall ?? layout.phone) : layout.phone,angle,tilt,zoom,target,base,
      origin ? origin.height+(H-origin.height)*progress : H);
    const rest = swung.turn === turn ? swung.to : turn;
    look(rest);
    if (project && !origin) place(project,W,H);
    if (rest !== turn) look(turn);
  }
  function place(project: (markers: ProjectedMarker[]) => void, W: number, H: number) {
    const screen = (at: number[]) => {
      const v = new THREE.Vector3(...at).project(cam);
      return { x: (1+v.x)*W/2, y: (1-v.y)*H/2 };
    };
    const [w,h,d] = header.size, edge = -header.wall;
    // The top of each wall is a sloping line in screen space, even while turning.
    const wallTop = (x: number) => {
      const peak = screen([edge,h,edge]);
      const end = screen(x < peak.x ? [edge,h,d] : [w,h,edge]);
      const t = end.x === peak.x ? 0 : THREE.MathUtils.clamp((x-peak.x)/(end.x-peak.x),0,1);
      return THREE.MathUtils.lerp(peak.y,end.y,t);
    };
    project(layout.devices.map(p => {
      // Only the button moves. Focus, lighting and air flow use the physical anchor.
      const [dx,dy] = p.markerOffset ?? [0,0];
      const anchor = screen(p.at);
      const x = anchor.x + dx;
      return { alias: p.alias, x, y: anchor.y+dy, temperature: p.show === 'temperature',
        wallY: dy < 0 ? wallTop(x) : undefined };
    }));
  }
  return {
    cover: view.cover,
    prepare: view.start,
    set(data: RoomData, next: Layout, initial: Light) {
      model?.dispose();
      view.stop();
      origin = undefined;
      flows.clear();
      header = data.S;
      layout = next;
      swung = { turn: NaN, to: 0 };
      turn = 0;
      turnVel = 0;
      tilt = 0;
      tiltVel = 0;
      zoom = 1;
      zoomVel = 0;
      targetVel.set(0, 0, 0);
      model = build(view.scene,data);
      model.apply(light = initial);
      position();
      view.invalidate();
    },
    update(next: Light, immediate: boolean) {
      const from = light;
      if (from && JSON.stringify(from) === JSON.stringify(next)) {
        view.stop('default');
        return;
      }
      function step(t: number) {
        const k = immediate || t === 1 ? t : easeOutQuart(t);
        const mix = (a: number,b: number) => a+(b-a)*k;
        const vec = (a: number[],b: number[]) => a.map((v,i) => mix(v,b[i]));
        light = t === 1 ? next : {
          c: from.c.map((v,i) => vec(v,next.c[i])), k: from.k.map((v,i) => vec(v,next.k[i])),
          fan: mix(from.fan,next.fan), day: mix(from.day,next.day),
          sky: vec(from.sky,next.sky), t: mix(from.t,next.t), ex: mix(from.ex,next.ex),
        };
        model.apply(light);
      }
      if (immediate) {
        view.stop('default');
        step(1);
        view.invalidate();
      } else view.animate(300, step);
    },
    air(alias: string, source: NonNullable<Point['air']>, color: 'cool' | 'warm') {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      let flow = flows.get(alias);
      if (!flow) {
        flow = airSheet(source);
        flows.set(alias, flow);
        view.scene.add(flow.mesh);
      }
      if (flow.mesh.visible && flow.color === color) return;
      flow.color = color;
      view.animate(2400, t => flow.draw(t, light.day), 'air:' + alias);
    },
    focus(at?: number[]) {
      if (wall) return;
      const start = zoom, from = target.clone();
      const goal = at ? 1.5 : 1;
      const to = at ? new THREE.Vector3(...at) : from;
      if (start === 1) {
        from.copy(to);
        targetVel.set(0, 0, 0);
      }
      const sZoom = solveSpring(0.36, 1, start - goal, zoomVel, 0.001, 0.0005);
      const sx = solveSpring(0.36, 1, from.x - to.x, targetVel.x, 0.002, 0.0005);
      const sy = solveSpring(0.36, 1, from.y - to.y, targetVel.y, 0.002, 0.0005);
      const sz = solveSpring(0.36, 1, from.z - to.z, targetVel.z, 0.002, 0.0005);
      const duration = Math.max(1, sZoom.duration, sx.duration, sy.duration, sz.duration);
      view.animate(duration, t => {
        if (t === 1) {
          target.copy(to);
          targetVel.set(0, 0, 0);
          zoom = goal;
          zoomVel = 0;
        } else {
          const ms = t * duration;
          target.set(to.x + sx.position(ms), to.y + sy.position(ms), to.z + sz.position(ms));
          targetVel.set(sx.velocity(ms), sy.velocity(ms), sz.velocity(ms));
          zoom = goal + sZoom.position(ms);
          zoomVel = sZoom.velocity(ms);
        }
        position();
      }, 'zoom');
    },
    angles() {
      const b = angleBounds();
      return { turn, goal: swung.turn === turn ? swung.to : turn, tilt, ...b };
    },
    orbit(nextTurn: number, nextTilt = tilt) {
      const b = angleBounds();
      turn = applyBound(nextTurn, b.minTurn, b.maxTurn);
      tilt = applyBound(nextTilt, b.minTilt, b.maxTilt);
      turnVel = 0;
      tiltVel = 0;
      view.animate(1, () => { position(); }, 'rotate');
    },
    releaseOrbit(velTurn = 0, velTilt = 0) {
      const b = angleBounds();
      const goalTurn = THREE.MathUtils.clamp(turn + velTurn * 140, b.minTurn, b.maxTurn);
      const goalTilt = THREE.MathUtils.clamp(tilt + velTilt * 140, b.minTilt, b.maxTilt);
      const sTurn = solveSpring(0.34, 0.92, turn - goalTurn, velTurn, 0.03, 0.002);
      const sTilt = solveSpring(0.34, 0.92, tilt - goalTilt, velTilt, 0.03, 0.002);
      const duration = Math.max(1, sTurn.duration, sTilt.duration);
      view.animate(duration, t => {
        if (t === 1) {
          turn = goalTurn;
          turnVel = 0;
          tilt = goalTilt;
          tiltVel = 0;
        } else {
          const ms = t * duration;
          turn = goalTurn + sTurn.position(ms);
          turnVel = sTurn.velocity(ms);
          tilt = goalTilt + sTilt.position(ms);
          tiltVel = sTilt.velocity(ms);
        }
        position();
      }, 'rotate');
    },
    resetView() {
      const sTurn = solveSpring(0.36, 1, turn, turnVel, 0.03, 0.002);
      const sTilt = solveSpring(0.36, 1, tilt, tiltVel, 0.03, 0.002);
      const duration = Math.max(1, sTurn.duration, sTilt.duration);
      view.animate(duration, t => {
        if (t === 1) {
          turn = 0;
          turnVel = 0;
          tilt = 0;
          tiltVel = 0;
        } else {
          const ms = t * duration;
          turn = sTurn.position(ms);
          turnVel = sTurn.velocity(ms);
          tilt = sTilt.position(ms);
          tiltVel = sTilt.velocity(ms);
        }
        position();
      }, 'rotate');
    },
    rotate(degrees?: number, _velocityDegPerMs?: number) {
      if (degrees != null) {
        turn = degrees;
        turnVel = 0;
        view.animate(1, () => {
          turn = degrees;
          position();
        }, 'rotate');
        return;
      }
      const sTurn = solveSpring(0.36, 1, turn, turnVel, 0.03, 0.002);
      const sTilt = solveSpring(0.36, 1, tilt, tiltVel, 0.03, 0.002);
      const duration = Math.max(1, sTurn.duration, sTilt.duration);
      view.animate(duration, t => {
        if (t === 1) {
          turn = 0;
          turnVel = 0;
          tilt = 0;
          tiltVel = 0;
        } else {
          const ms = t * duration;
          turn = sTurn.position(ms);
          turnVel = sTurn.velocity(ms);
          tilt = sTilt.position(ms);
          tiltVel = sTilt.velocity(ms);
        }
        position();
      }, 'rotate');
    },
    bind(b: () => DOMRect, p?: (markers: ProjectedMarker[]) => void) { bounds = b; project = p; },
    redraw: view.refit,
    coarse: view.coarse,
    hold: view.hold,
    isHeld: view.isHeld,
    pose(nextTurn: number, nextTilt: number) {
      turn = nextTurn;
      tilt = nextTilt;
      view.refit();
    },
    neutral() {
      cancelTravel();
      origin = undefined;
      swung = { turn: NaN, to: 0 };
      progress = progressVel = 0;
      turn = turnVel = tilt = tiltVel = zoomVel = 0;
      zoom = 1;
      targetVel.set(0, 0, 0);
      view.stop();
      for (const flow of flows.values()) flow.mesh.visible = false;
    },
    // One critically damped spring for both directions. It keeps its speed when the user turns back half way.
    // It ends at the resting angle, or on the way back at the angle the room has inside the whole home.
    travel(rect: DOMRect, goal: 0 | 1, done: () => void, near?: () => void, end = { turn: 0, tilt: 0 }) {
      cancelTravel();
      view.stop('rotate');
      view.stop('zoom');
      if (!origin) progress = goal ? 0 : 1;
      origin = rect;
      let revealed = false;
      const spring = travelSpring(progress, progressVel, goal);
      const start = { turn, tilt, zoom }, startProgress = progress;
      if (goal) {
        view.coarse(true);
        // Project once at the destination before takeoff, never against a moving camera.
        origin = undefined;
        turn = tilt = 0;
        position();
        origin = rect;
        turn = start.turn;
        tilt = start.tilt;
      }
      view.refit();
      const step = (t: number) => {
        const ms = t * spring.duration;
        progress = t === 1 ? goal : goal + spring.position(ms);
        progressVel = t === 1 ? 0 : spring.velocity(ms);
        const nextPose = travelPose(start, end, progress, startProgress, goal);
        turn = nextPose.turn;
        tilt = nextPose.tilt;
        zoom = nextPose.zoom;
        if (!revealed && (goal ? progress >= .8 : progress <= .04)) {
          revealed = true;
          near?.();
        }
        if (t === 1) {
          cancelTravel();
          origin = undefined;
          if (goal && project) sharpen = window.setTimeout(() => view.coarse(false), 80);
          done();
          if (!goal) return;
        }
        position();
      };
      finishTravel = () => { step(1); if (goal) view.refit(); };
      window.addEventListener('resize', finishTravel);
      view.animate(spring.duration, step, 'enter');
    },
    freeze() {
      clearTimeout(sharpen);
      view.stop('default');
      view.stop('zoom');
      for (const [alias, flow] of flows) {
        view.stop('air:' + alias);
        flow.mesh.visible = false;
      }
    },
    swing(from: number, to = 0) {
      const s = solveSpring(.46, 1, from-to, turnVel, .03, .002);
      swung = { turn: turn = from, to };
      position();
      view.animate(s.duration, t => {
        turn = t === 1 ? to : to + s.position(t * s.duration);
        turnVel = t === 1 ? 0 : s.velocity(t * s.duration);
        swung = t === 1 ? { turn: NaN, to: 0 } : { turn, to };
        position();
      }, 'rotate');
    },
    position,
    reframe() { position(); view.invalidate(); },
    dispose() { cancelTravel(); model?.dispose(); view.dispose(); },
  };
}

function airSheet({ at, to, width }: NonNullable<Point['air']>) {
  const length = Math.hypot(to[0], to[2]);
  const cols = 24, rows = 40;
  const xyz: number[] = [], uv: number[] = [], indices: number[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const u = i / cols, v = j / rows;
    const side = (u - .5) * width * (1 + .35 * v) / length;
    const out = 1 - (1 - v) ** 1.6;
    xyz.push(at[0] + to[0]*out - to[2]*side, at[1] + to[1]*v*v, at[2] + to[2]*out + to[0]*side);
    uv.push(u, v);
    if (i < cols && j < rows) {
      const k = j * (cols + 1) + i;
      indices.push(k, k+1, k+cols+1, k+1, k+cols+2, k+cols+1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  const uniforms = { t: { value: 0 }, tint: { value: new THREE.Vector3() }, k: { value: 0 } };
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    side: THREE.DoubleSide, transparent: true, depthWrite: false, uniforms,
    vertexShader: 'centroid ' + flat,
    fragmentShader: `uniform float t,k; uniform vec3 tint; centroid varying vec2 u;
      void main(){
        float s=0.;
        for(int i=0;i<6;i++){
          float f=float(i),c=.06+f*.176+.03*sin(f*2.4+u.y*3.0+t*.9);
          float w=.075+.045*fract(f*.618),p=fract(u.y*.55-t*(.50+.14*fract(f*.41))+f*.37),d=(u.x-c)/w;
          s+=exp(-d*d)*smoothstep(0.,.5,p)*smoothstep(1.,.5,p);
        }
        float veil=smoothstep(0.,.22,u.x)*smoothstep(1.,.78,u.x);
        float env=smoothstep(0.,.35,t)*smoothstep(2.4,1.7,t),front=smoothstep(0.,.25,t*1.5-u.y);
        float a=(.30*veil+.62*min(s,1.)*veil)*smoothstep(0.,.05,u.y)*pow(1.-u.y,1.25)*env*front*k;
        gl_FragColor=vec4(tint,a);
      }`,
  }));
  mesh.visible = false;
  mesh.renderOrder = 7;
  const daylight = new THREE.Vector3();
  return {
    mesh, color: '',
    draw(t: number, day: number) {
      mesh.visible = t < 1;
      uniforms.t.value = t * 2.4;
      uniforms.k.value = .72 + day * .03;
      const cool = this.color === 'cool';
      uniforms.tint.value.fromArray(cool ? [.60,.88,1] : [1,.68,.42])
        .lerp(daylight.fromArray(cool ? [.30,.64,.93] : [.97,.58,.28]), day);
    },
  };
}
