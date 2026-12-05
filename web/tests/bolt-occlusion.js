import { Color, Mesh, Vector2, Vector3, WebGLRenderTarget } from "three";

// Freeze one real hit. Only the temporary foreground geometry changes between images.
export function probeBolt(view, target, actor, troop, troopId, receiverId, save) {
  const { renderer, scene, camera, effects } = view;
  const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const body = target.bodyPoint("center", new Vector3()), ndc = body.clone().project(camera);
  const side = 112, x = Math.round((ndc.x + 1) * w/2 - side/2), y = Math.round((ndc.y + 1) * h/2 - side/2);
  const towardCamera = camera.getWorldDirection(new Vector3()).negate();
  const saved = troop.root.position.clone(), terrain = view.terrain.root, terrainY = terrain.position.y;
  const hidden = effects.root.children.filter(o => o.visible && o !== actor.root);
  for (const node of hidden) node.visible = false;
  const receivers = new Map([[receiverId, target.root]]);
  const images = {};
  function read(hit, image) {
    actor.root.visible = hit;
    effects.backdrop.capture(renderer, scene, camera, effects.root, actor.inputs,
      [view.field, view.ground.mesh], receivers);
    renderer.render(scene,camera);
    const data = new Uint8Array(side*side*4);
    gl.readPixels(x,y,side,side,gl.RGBA,gl.UNSIGNED_BYTE,data);
    if (image && save) images[image] = renderer.domElement.toDataURL().split(",")[1];
    return data;
  }
  // Read the actual troop silhouette independently of the spell's colour and depth buffers.
  // A colour difference against the scenery also includes shadows and antialiased edges.
  function troopMask() {
    const mask = new WebGLRenderTarget(w,h), prev = renderer.getRenderTarget();
    const background = scene.background, layers = camera.layers.mask, marked = [];
    const clear = renderer.getClearColor(new Color()), alpha = renderer.getClearAlpha();
    troop.root.traverseVisible(mesh => {
      if (mesh instanceof Mesh && [mesh.material].flat().some(m => m.visible && m.depthWrite)) {
        marked.push([mesh,mesh.layers.mask]);
        mesh.layers.enable(29);
      }
    });
    const pixels = new Uint8Array(side*side*4);
    try {
      camera.layers.set(29); scene.background = null; renderer.setClearColor(0,0);
      renderer.setRenderTarget(mask); renderer.render(scene,camera);
      renderer.readRenderTargetPixels(mask,x,y,side,side,pixels);
    } finally {
      for (const [mesh,mask] of marked) mesh.layers.mask = mask;
      camera.layers.mask = layers; scene.background = background;
      renderer.setClearColor(clear,alpha); renderer.setRenderTarget(prev); mask.dispose();
    }
    return pixels;
  }
  const delta = (a,b,i) => Math.max(...[0,1,2].map(c => Math.abs(a[i+c]-b[i+c])));
  try {
    const on = read(true, "tower"), off = read(false, "without");
    const results = {}, parity = {};
    function compareMultiple(name) {
      const alone = read(true);
      receivers.set(troopId, troop.root);
      const together = read(true);
      let different = 0;
      for (let i = 0; i < alone.length; i += 4) if (delta(alone,together,i) > 3) different++;
      receivers.delete(troopId);
      parity[name] = different;
    }
    compareMultiple("clear");
    let silhouette;
    function blocked(name, multi) {
      const withHit = read(true, multi ? undefined : name), without = read(false);
      let covered = 0, leaks = 0, edgeChanges = 0;
      // The canvas silhouette is multisampled while the depth texture is single-sampled.
      const opaque = i => name === "terrain" || silhouette[i+3] === 255;
      for (let i = 0; i < on.length; i+=4) {
        if (delta(on,off,i)<12 || !opaque(i)) continue;
        const px = (i/4)%side, py = Math.floor(i/4/side);
        if (px<1 || py<1 || px>=side-1 || py>=side-1 ||
            [-side-1,-side,-side+1,-1,1,side-1,side,side+1].some(n => !opaque(i+4*n))) {
          if (delta(withHit,without,i)>3) edgeChanges++;
          continue;
        }
        covered++;
        if (delta(withHit,without,i)>3) leaks++;
      }
      results[name + (multi ? "Multi" : "")] = {covered, leaks, edgeChanges};
    }
    // Centre the actual troop's silhouette on the same camera ray.
    troop.root.position.add(body.clone().sub(troop.bodyPoint("center", new Vector3())))
      .addScaledVector(towardCamera, 300);
    troop.root.updateMatrixWorld(true);
    silhouette = troopMask();
    blocked("unit", false);
    receivers.set(troopId,troop.root);
    blocked("unit", true);
    receivers.delete(troopId);
    // Another receiver can sit behind the nearest tower surface but in front of the flash.
    troop.root.position.addScaledVector(towardCamera, -280);
    troop.root.updateMatrixWorld(true);
    compareMultiple("nested");
    troop.root.position.copy(saved);
    troop.root.updateMatrixWorld(true);
    receivers.set(troopId, troop.root);
    // Raise the live map mesh across the sight line; keep its native cutout and depth shader.
    terrain.position.y = body.y + 250;
    blocked("terrain", true);
    receivers.delete(troopId);
    blocked("terrain", false);
    return {results, parity, images};
  } finally {
    troop.root.position.copy(saved);
    troop.root.updateMatrixWorld(true);
    terrain.position.y = terrainY;
    for (const node of hidden) node.visible = true;
    actor.root.visible = true;
    effects.backdrop.capture(renderer, scene, camera, effects.root, effects.needsBackdrop,
      [view.field, view.ground.mesh], effects.hitReceivers);
    renderer.render(scene,camera);
  }
}

// Repeat host-shaped contacts on distinct models while keeping rig poses, seeds,
// screen coverage and sample ages identical between both rendering policies.
export function benchmarkBolt(view, frame, contact, count = 24) {
  const {renderer, effects} = view, gl = renderer.getContext();
  const dummy = frame.units.find(u => u.kind === "training_unit_dummy");
  const units = Array.from({length: count}, (_, i) => ({
    ...dummy, id: 1000 + i, x: frame.map.width / 2 + ((i % 6) - 2.5) * 46,
    y: frame.map.height / 2 + (Math.floor(i / 6) - 1.5) * 45,
  }));
  const cues = units.map((u,i) => ({...contact, seq: 1000+i, tick: frame.tick,
    fact: { kind: "spellContact", data: {...contact.fact.data, key: "severing_bolt_passive", target: u.id,
      position: {x:u.x,y:u.y}} }}));
  const stream = {...frame, units: [...frame.units, ...units], cues: [], spells: [], spellTails: []};
  view.camera.clearViewOffset();
  view.reset();
  view.render(stream, frame.tick);
  view.render({...stream, cues}, frame.tick);
  const times = [2, 2.2, 2.4, 2.6], readback = new Uint8Array(4);
  const done = () => gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,readback);
  function draw(i) { view.render(stream, frame.tick + times[i % times.length]); done(); }
  for (let i=0;i<12;i++) draw(i);
  if (effects.hitReceivers.size !== count) throw Error("Benchmark receiver count " + effects.hitReceivers.size);
  const meshes = [];
  for (const instance of effects.instances.values()) {
    if (instance.hitReceiver === undefined) continue;
    const actor = instance.actor;
    for (const [index, batch] of actor.batches) {
      if (batch.mesh.children.length) throw Error("Benchmark must include secondary draws");
      meshes.push({mesh:batch.mesh, original:actor.track.materials[index], test:batch.mesh.material, bind:batch.mesh.onBeforeRender});
    }
  }
  const occlusion = effects.library.hitOcclusion, capture = occlusion.capture;
  const samples = {original: [], exempt: []}, calls = {};
  function policy(enabled) {
    occlusion.capture = enabled ? capture : () => {};
    for (const {mesh,original,test,bind} of meshes) {
      mesh.material = enabled ? test : original;
      mesh.onBeforeRender = enabled ? bind : () => {};
    }
  }
  try {
    for (const enabled of [false,true,true,false,true,false,false,true]) {
      policy(enabled);
      const key = enabled ? "exempt" : "original";
      for(let i=0;i<8;i++) draw(i);
      for(let i=0;i<20;i++) {
        const start = performance.now(); draw(i); samples[key].push(performance.now()-start);
      }
      const render = renderer.render;
      let passes = 0, draws = 0;
      renderer.render = function(...args) { render.apply(this,args); passes++; draws += this.info.render.calls; };
      try { draw(0); } finally { renderer.render = render; }
      calls[key] = {passes, draws};
    }
  } finally { policy(true); }
  const summarize = a => {
    a.sort((a,b)=>a-b);
    return {n:a.length, medianMs:a[Math.floor(a.length*.5)], p95Ms:a[Math.ceil(a.length*.95)-1]};
  };
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const size = renderer.getDrawingBufferSize(new Vector2());
  return { count, width:size.x, height:size.y, gpu:info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
    original:{...summarize(samples.original),...calls.original}, exempt:{...summarize(samples.exempt),...calls.exempt} };
}
