import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AU_KM, systemBodies, displayRadius, orbitPoint, asteroidBeltPositions } from './system-model.js';

const TYPE_NAMES = {
  terrestrial: 'Terrestrial', super_earth: 'Super-Earth', sub_neptune: 'Sub-Neptune',
  neptune: 'Ice giant', gas_giant: 'Gas giant', icy: 'Icy moon', rocky: 'Rocky moon',
};

const SOL_TEXTURES = {
  Mercury: '2k_mercury.jpg', Venus: '2k_venus_atmosphere.jpg', Earth: '2k_earth_daymap.jpg',
  Mars: '2k_mars.jpg', Jupiter: '2k_jupiter.jpg', Saturn: '2k_saturn.jpg',
  Uranus: '2k_uranus.jpg', Neptune: '2k_neptune.jpg',
};

const OBJECT_MODELS = {
  'Voyager 1': { kind: 'spacecraft', file: 'voyager.glb', label: 'Voyager' },
  'Voyager 2': { kind: 'spacecraft', file: 'voyager.glb', label: 'Voyager' },
  Ceres: { kind: 'dwarf planet', file: 'ceres.glb', label: 'Ceres' },
  Vesta: { kind: 'asteroid', file: 'vesta.glb', label: 'Vesta' },
  Eros: { kind: 'asteroid', file: 'eros.glb', label: 'Eros' },
};

function objectModel(body) {
  if (body.kind !== 'object' || !Object.hasOwn(OBJECT_MODELS, body.data.name)) return null;
  const model = OBJECT_MODELS[body.data.name];
  return model.kind === body.type ? model : null;
}

function disposeModel(model) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  model.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : object.material ? [object.material] : []) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) {
    if (texture.source.data?.close) texture.source.data.close();
    texture.dispose();
  }
}

function appearance(body, system) {
  if (body.kind === 'star') {
    const t = system.star.teff;
    return { colour: t > 10000 ? '#a8c8ff' : t > 6500 ? '#e4edff' : t > 5000 ? '#fff0c4'
      : t > 3500 ? '#ffb568' : '#ff744c', surface: 3 };
  }
  if (system.name === 'Sol') {
    const known = {
      Earth: ['#367fb0', 0], Mars: ['#bf633d', 0], Venus: ['#dbc089', 1],
      Mercury: ['#9e948b', 0], Jupiter: ['#d9b48b', 1], Saturn: ['#e2cd9c', 1],
      Uranus: ['#8ccfd7', 2], Neptune: ['#407ada', 2], Moon: ['#a8a49e', 0],
      Io: ['#d4bd56', 0], Europa: ['#c9d5de', 0], Enceladus: ['#e5edf2', 0], Titan: ['#c58e3a', 1],
    };
    if (known[body.name]) return { colour: known[body.name][0], surface: known[body.name][1] };
  }
  return {
    colour: ({ terrestrial: '#b99470', super_earth: '#ba9f86', sub_neptune: '#74aebd',
      neptune: '#689ee1', gas_giant: '#ddaf79', icy: '#bbdce9', rocky: '#a29b94' })[body.type] ?? '#b8aaa0',
    surface: ['gas_giant', 'sub_neptune'].includes(body.type) ? 1 : body.type === 'neptune' ? 2 : 0,
  };
}

function material(body, system) {
  const style = appearance(body, system);
  const isMoon = body.kind === 'moon';
  return new THREE.ShaderMaterial({
    uniforms: { colour: { value: new THREE.Color(style.colour) }, surface: { value: isMoon ? 0 : style.surface },
      surfaceVariation: { value: isMoon ? 0 : 0.45 },
      earth: { value: system.name === 'Sol' && body.name === 'Earth' ? 1 : 0 },
      map: { value: null }, hasMap: { value: false },
      lightDirection: { value: new THREE.Vector3(...body.position).negate().normalize() } },
    vertexShader: `
      varying vec3 vNormal; varying vec2 vUv;
      void main() {
        vUv = uv;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 colour; uniform float surface; uniform float surfaceVariation; uniform float earth;
      uniform vec3 lightDirection;
      uniform sampler2D map; uniform bool hasMap;
      varying vec3 vNormal; varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
                   mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
      }
      void main() {
        float n=noise(vUv*18.0)+0.5*noise(vUv*43.0)+0.25*noise(vUv*90.0);
        vec3 c=colour*(1.0+surfaceVariation*(n-0.875));
        if(surface>0.5 && surface<2.5) {
          float bands=sin(vUv.y*90.0+noise(vUv*14.0)*3.0);
          c=colour*(0.78+0.2*bands+0.15*n);
          if(surface>1.5) c=colour*(0.9+0.06*bands);
        }
        if(earth>0.5) {
          c=mix(colour,vec3(0.24,0.42,0.19),smoothstep(0.88,1.04,n));
          c=mix(c,vec3(0.9),smoothstep(1.3,1.6,n));
          c=mix(c,vec3(0.87,0.93,0.98),smoothstep(0.38,0.49,abs(vUv.y-0.5)));
        }
        if(hasMap) c=texture2D(map,vUv).rgb;
        float light=0.22+0.78*max(0.0,dot(normalize(vNormal),lightDirection));
        if(surface>2.5) light=1.0;
        gl_FragColor=vec4(c*light,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export function createSystemExplorer({ root, onClose, onInformation }) {
  const canvasHost = root.querySelector('.system-space');
  const labelHost = root.querySelector('.system-body-labels');
  const list = root.querySelector('#system-body-list');
  const status = root.querySelector('#system-explorer-status');
  const details = root.querySelector('#system-body-details');
  const viewDistance = root.querySelector('#system-view-distance');
  const scale = root.querySelector('#system-scale');
  const fitVoyagers = root.querySelector('#fit-voyagers');
  let renderer, camera, controls, scene, bodies = [], meshes = [], labels = [], system;
  let textures = [], sceneVersion = 0;
  const models = new Map(), modelLoads = new Set();
  let reportModelError = () => {};
  let selected = 0, focused = -1, frame = null, active = false, pointerDown;
  const raycaster = new THREE.Raycaster();
  const sphere = new THREE.SphereGeometry(1, 96, 64);
  const symbol = new THREE.OctahedronGeometry(1);
  const cameraDirection = new THREE.Vector3(1, 0.85, 1).normalize();

  function clearScene() {
    sceneVersion++;
    for (const model of models.values()) {
      scene.remove(model);
      disposeModel(model);
    }
    models.clear();
    modelLoads.clear();
    if (scene) scene.traverse(object => {
      if (object.geometry && object.geometry !== sphere && object.geometry !== symbol) object.geometry.dispose();
      if (object.material) object.material.dispose();
    });
    for (const texture of textures) texture.dispose();
    textures = [];
    scene = null;
    meshes = []; labels = []; bodies = [];
    list.replaceChildren(); labelHost.replaceChildren();
  }

  function loadObjectModel(info) {
    if (modelLoads.has(info.file)) return;
    modelLoads.add(info.file);
    const version = sceneVersion;
    const url = new URL(`./models/${info.file}`, import.meta.url).href;
    const fail = error => {
      if (version !== sceneVersion) return;
      console.error(`Could not load ${info.label} model: ${url}`, error);
      reportModelError(info.label);
    };
    new GLTFLoader().load(url, gltf => {
      if (version !== sceneVersion) {
        disposeModel(gltf.scene);
        return;
      }
      const bounds = new THREE.Box3().setFromObject(gltf.scene);
      const size = bounds.getSize(new THREE.Vector3());
      const extent = Math.max(size.x, size.y, size.z);
      if (!Number.isFinite(extent) || extent <= 0) {
        disposeModel(gltf.scene);
        fail(new Error(`Invalid ${info.label} model dimensions`));
        return;
      }
      gltf.scene.position.sub(bounds.getCenter(new THREE.Vector3()));
      const normalized = new THREE.Group();
      normalized.add(gltf.scene);
      normalized.scale.setScalar(1 / extent);
      const model = new THREE.Group();
      model.add(normalized);
      model.visible = false;
      models.set(info.file, model);
      scene.add(model);
    }, undefined, fail);
  }

  function resize() {
    if (!active || !renderer) return;
    const { width, height } = canvasHost.getBoundingClientRect();
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function select(index) {
    selected = index;
    const body = bodies[index];
    if (body.kind === 'object') {
      const distance = Math.hypot(...body.position);
      const source = body.type === 'spacecraft' ? 'Approximate Voyager trajectory' : 'JPL Horizons trajectory';
      details.textContent = `${body.name} - ${body.type}. ${distance.toFixed(2)} AU from the Sun. `
        + `${source} at ${system.solarExtras.timestamp}. `
        + (objectModel(body) ? 'NASA model size and orientation are illustrative.' : 'Marker is not to scale.');
      for (const [i, button] of [...list.children].entries()) button.setAttribute('aria-pressed', String(i === index));
      return;
    }
    const type = body.kind === 'star' ? body.type : TYPE_NAMES[body.type] ?? body.type;
    const provenance = body.kind === 'star' ? system.star.source
      : body.kind === 'moon' ? system.name === 'Sol' ? 'Solar System observation; illustrative position'
      : bodies[body.parent].data.moons_simulated
        || !system.confirmed ? 'Simulated moon' : 'Dataset moon'
      : body.ephemeris ? `JPL DE440s ${body.ephemeris.reference} position`
      : system.flags & 64 ? 'Manually edited dataset'
      : system.confirmed ? 'Observed planet' : 'Simulated planet';
    const radius = body.radius * AU_KM;
    details.textContent = `${body.name} - ${type}. Radius ${radius.toLocaleString(undefined,
      { maximumFractionDigits: 1 })} km${body.data.radius_estimated ? ' (est.)' : ''}. ${provenance}.`
      + (body.kind === 'planet' && body.data.minor_moons
        ? ` ${body.data.minor_moons} additional moons counted but not individually modelled.` : '');
    for (const [i, button] of [...list.children].entries()) button.setAttribute('aria-pressed', String(i === index));
  }

  function focus(index) {
    select(index);
    focused = index;
    const body = bodies[index];
    const children = bodies.filter(b => b.parent === index);
    const extent = body.kind === 'planet' && children.length
      ? Math.max(...children.map(b => b.orbit + b.radius)) : body.radius * 3;
    const distance = body.kind === 'object' ? Math.max(0.03, Math.hypot(...body.position) * 0.004)
      : Math.max(extent * 3, body.radius * 8);
    controls.target.fromArray(body.position);
    camera.position.copy(controls.target).addScaledVector(cameraDirection, distance);
    const model = objectModel(body);
    if (model) loadObjectModel(model);
    controls.minDistance = body.kind === 'object' ? 0.0001 : body.radius * 1.15;
    camera.near = Math.max(1e-12, Math.min(distance * 0.005,
      Math.max(distance - body.radius, 1e-12) * 0.1));
    camera.far = distance * 200;
    camera.updateProjectionMatrix();
    controls.update();
  }

  function fit(extraExtent = 0) {
    focused = -1;
    const physicalBodies = bodies.filter(b => b.kind !== 'object');
    const extent = Math.max(extraExtent, bodies[0].radius * 10, ...physicalBodies.map(b => {
      const parentOrbit = b.kind === 'moon'
        ? bodies[b.parent].orbit * (1 + bodies[b.parent].eccentricity) : 0;
      return parentOrbit + b.orbit * (1 + b.eccentricity) + b.radius;
    }));
    const halfField = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
    const distance = extent / Math.sin(halfField) * 1.15;
    controls.target.set(0, 0, 0);
    camera.position.copy(cameraDirection).multiplyScalar(distance);
    controls.minDistance = Math.min(...physicalBodies.map(b => b.radius)) * 1.15;
    controls.maxDistance = Math.max(distance * 10, 1);
    camera.far = controls.maxDistance * 2;
    camera.near = Math.max(1e-12, Math.min(...physicalBodies.map(b => b.radius)) * 0.01);
    camera.updateProjectionMatrix();
    controls.update();
  }

  function pick(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(meshes, false)[0];
    const info = focused >= 0 ? objectModel(bodies[focused]) : null;
    const model = info ? models.get(info.file) : null;
    if (model?.visible) {
      const modelHit = raycaster.intersectObject(model, true)[0];
      if (modelHit && (!hit || modelHit.distance < hit.distance)) return focused;
    }
    if (hit) return meshes.indexOf(hit.object);
    return -1;
  }

  function tick() {
    if (!active || !system) return;
    frame = requestAnimationFrame(tick);
    controls.update();
    camera.updateMatrixWorld();
    const height = canvasHost.clientHeight;
    const focusedBody = focused >= 0 ? bodies[focused] : null;
    if (focusedBody) {
      const distance = camera.position.distanceTo(controls.target);
      const clearance = Math.max(distance - focusedBody.radius, 1e-12);
      const near = Math.max(1e-12, Math.min(distance * 0.005, clearance * 0.1));
      const far = Math.max(distance * 200, near * 1000);
      if (Math.abs(camera.near - near) > near * 0.05 || Math.abs(camera.far - far) > far * 0.05) {
        camera.near = near;
        camera.far = far;
        camera.updateProjectionMatrix();
      }
    }
    const info = focusedBody ? objectModel(focusedBody) : null;
    const focusedModel = info ? models.get(info.file) : null;
    for (const model of models.values()) model.visible = model === focusedModel;
    if (focusedModel) {
      focusedModel.position.fromArray(focusedBody.position);
      focusedModel.scale.setScalar(Math.max(0.03, Math.hypot(...focusedBody.position) * 0.004) * 0.5);
    }
    for (const [index, body] of bodies.entries()) {
      const mesh = meshes[index];
      mesh.visible = !(focusedModel && index === focused);
      const radius = displayRadius(body, bodies, camera.position.distanceTo(mesh.position),
        camera.fov, height, scale.value === 'true');
      mesh.scale.setScalar(radius);
      const projected = mesh.position.clone().project(camera);
      const visible = projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) < 0.98
        && Math.abs(projected.y) < 0.95 && (body.kind !== 'moon'
          || focused === index || focused === body.parent
          || camera.position.distanceTo(mesh.position) < body.orbit * 80);
      const label = labels[index];
      label.hidden = !visible;
      label.style.left = `${(projected.x + 1) / 2 * canvasHost.clientWidth}px`;
      label.style.top = `${(1 - projected.y) / 2 * height}px`;
      label.classList.toggle('selected', index === selected);
    }
    renderer.render(scene, camera);
    const distance = camera.position.distanceTo(controls.target);
    const distanceText = distance < 0.01
      ? `${(distance * AU_KM).toLocaleString(undefined, { maximumFractionDigits: 0 })} km`
      : `${distance.toFixed(3)} AU`;
    viewDistance.textContent = `${focused >= 0 ? `Centred on ${bodies[focused].name}` : 'Whole system / free view'}`
      + ` - camera distance ${distanceText}.`;
  }

  function initialize() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    canvasHost.prepend(renderer.domElement);
    camera = new THREE.PerspectiveCamera(50, 1, 1e-10, 1000);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.screenSpacePanning = true;
    renderer.domElement.addEventListener('pointerdown', e => { pointerDown = { x: e.clientX, y: e.clientY }; });
    renderer.domElement.addEventListener('pointerup', e => {
      const down = pointerDown;
      pointerDown = null;
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const index = pick(e);
      if (index >= 0) select(index);
    });
    renderer.domElement.addEventListener('pointercancel', () => { pointerDown = null; });
    renderer.domElement.addEventListener('dblclick', e => {
      const index = pick(e);
      if (index >= 0) focus(index);
    });
  }

  function close() {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    clearScene();
    system = null;
    root.hidden = true;
    onClose();
  }

  root.querySelector('#close-system-explorer').addEventListener('click', close);
  root.querySelector('#focus-system-body').addEventListener('click', () => { if (system) focus(selected); });
  root.querySelector('#fit-system').addEventListener('click', () => { if (system) fit(); });
  fitVoyagers.addEventListener('click', () => {
    if (system) fit(Math.max(...bodies.filter(b => b.kind === 'object' && b.type === 'spacecraft')
      .map(b => Math.hypot(...b.position))));
  });
  root.querySelector('#system-information').addEventListener('click', () => { if (system) onInformation(); });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === 'Tab') {
      const buttons = [...root.querySelectorAll('button:not(:disabled), select:not(:disabled)')]
        .filter(element => !element.hidden && element.getClientRects().length);
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener('resize', resize);

  return {
    get active() { return active; },
    snapshot() {
      if (!system) throw new Error('Wait for the system to finish loading before sharing');
      return { name: system.name, body: bodies[selected].name,
        focus: focused >= 0 ? bodies[focused].name : null,
        ...(focused >= 0 ? { focusPosition: [...bodies[focused].position] } : {}),
        scale: scale.value, position: camera.position.toArray(), target: controls.target.toArray() };
    },
    restore(state) {
      const selectedIndex = bodies.findIndex(b => b.name === state.body);
      const focusIndex = state.focus === null ? -1 : bodies.findIndex(b => b.name === state.focus);
      if (selectedIndex < 0 || (state.focus !== null && focusIndex < 0)) {
        throw new Error('The shared planet or moon is not available in this system');
      }
      if (focusIndex >= 0) focus(focusIndex);
      select(selectedIndex);
      focused = focusIndex;
      scale.value = state.scale;
      camera.position.fromArray(state.position);
      controls.target.fromArray(state.target);
      if (focusIndex >= 0 && state.focusPosition) {
        const offset = new THREE.Vector3().fromArray(bodies[focusIndex].position)
          .sub(new THREE.Vector3().fromArray(state.focusPosition));
        camera.position.add(offset);
        controls.target.add(offset);
      }
      controls.maxDistance = Math.max(controls.maxDistance, camera.position.distanceTo(controls.target) * 2);
      camera.far = Math.max(camera.far, controls.maxDistance * 2);
      camera.updateProjectionMatrix();
      controls.update();
    },
    close,
    loading(name) {
      cancelAnimationFrame(frame);
      clearScene();
      system = null;
      fitVoyagers.hidden = true;
      active = true;
      root.hidden = false;
      root.querySelector('#system-explorer-title').textContent = `Explore ${name}`;
      status.textContent = 'Loading system...';
      details.textContent = '';
      viewDistance.textContent = '';
      for (const id of ['focus-system-body', 'fit-system', 'system-information', 'system-scale']) {
        root.querySelector(`#${id}`).disabled = true;
      }
      root.querySelector('#close-system-explorer').focus();
    },
    error(message) { status.textContent = `Could not explore system: ${message}`; },
    show(data) {
      bodies = systemBodies(data);
      initialize();
      system = data;
      scene = new THREE.Scene();
      scene.background = new THREE.Color('#030611');
      scale.value = 'enlarged';
      const version = sceneVersion;
      const loader = new THREE.TextureLoader();
      const failedTextures = [];
      const failedModels = [];
      const updateStatus = () => {
        status.textContent = statusText
          + (failedTextures.length ? ` Could not load textures: ${failedTextures.join(', ')}; `
            + 'using representative surfaces instead.' : '')
          + (failedModels.length ? ` Could not load models: ${failedModels.join(', ')}; using markers instead.` : '');
      };
      reportModelError = name => { failedModels.push(name); updateStatus(); };
      const loadTexture = (filename, apply) => {
        const url = new URL(`./textures/solar-system/${filename}`, import.meta.url).href;
        const texture = loader.load(url, loaded => {
          if (version === sceneVersion) apply(loaded);
        }, undefined, () => {
          if (version !== sceneVersion) return;
          console.error(`Could not load Solar System texture: ${url}`);
          failedTextures.push(filename);
          updateStatus();
        });
        texture.colorSpace = THREE.SRGBColorSpace;
        textures.push(texture);
      };
      const positions = system.ephemeris
        ? `Sol positions at ${system.ephemeris.timestamp}: JPL DE440s planet centres for Mercury, Venus and Earth; `
          + 'Mars through Neptune use system barycentres. Planet orbits are sampled ephemeris paths. '
          + (bodies.some(body => body.kind === 'planet' && !body.ephemeris)
            ? 'Other or manually edited planets use illustrative positions and orbits. ' : '')
        : system.ephemerisError ? `Solar ephemeris unavailable: ${system.ephemerisError}. `
          + 'Using illustrative positions and common-plane orbits. '
          : 'Static illustrative orbital phases and common orbital plane, not an ephemeris. ';
      const statusText = `${system.flags & 64 ? 'Manually edited dataset' : system.confirmed
        ? system.name === 'Sol' ? 'Observed Solar System' : 'Confirmed planets' : `Simulated system (seed ${system.seed})`}. `
        + positions
        + (system.name === 'Sol' ? 'Planet maps: Solar System Scope (CC BY 4.0). '
          : 'Surface patterns are representative, not measured images. ')
        + 'Moon positions and surfaces are illustrative; exoplanet moons are simulated. '
        + (system.name === 'Sol' ? 'The asteroid belt is illustrative. '
          + (system.solarExtras ? `Named object positions at ${system.solarExtras.timestamp}; markers are not to scale.`
            + (system.solarExtras.unavailable.length
              ? ` No trajectory coverage for: ${system.solarExtras.unavailable.join(', ')}.` : '')
            : system.solarExtrasError ? `Named object ephemerides unavailable: ${system.solarExtrasError}.` : '') : '');
      if (system.name === 'Sol') {
        scene.add(new THREE.AmbientLight(0xffffff, 1.5));
        const light = new THREE.DirectionalLight(0xffffff, 2);
        light.position.set(1, 2, 3);
        scene.add(light);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(asteroidBeltPositions(), 3));
        scene.add(new THREE.Points(geometry, new THREE.PointsMaterial({
          color: '#b3a58f', size: 2, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false,
        })));
      }
      fitVoyagers.hidden = !bodies.some(body => body.kind === 'object' && body.type === 'spacecraft');
      for (const [index, body] of bodies.entries()) {
        const mesh = body.kind === 'object'
          ? new THREE.Mesh(symbol, new THREE.MeshBasicMaterial({
            color: body.type === 'spacecraft' ? '#ffd477' : body.type === 'comet' ? '#80def0' : '#cdb99c',
          }))
          : new THREE.Mesh(sphere, material(body, system));
        if (system.name === 'Sol' && body.kind === 'planet' && Object.hasOwn(SOL_TEXTURES, body.name)) {
          loadTexture(SOL_TEXTURES[body.name], texture => {
            mesh.material.uniforms.map.value = texture;
            mesh.material.uniforms.hasMap.value = true;
          });
        }
        mesh.position.fromArray(body.position);
        mesh.scale.setScalar(body.radius);
        meshes.push(mesh);
        scene.add(mesh);
        if (body.orbit) {
          const points = body.ephemeris
            ? body.ephemeris.orbit.map(point => new THREE.Vector3(...point))
            : Array.from({ length: 193 }, (_, k) =>
              new THREE.Vector3(...orbitPoint(body.orbit, body.eccentricity, k / 192 * Math.PI * 2)));
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
            new THREE.LineBasicMaterial({ color: body.kind === 'moon' ? '#56637d' : '#2b3e65' }));
          line.position.fromArray(bodies[body.parent].position);
          scene.add(line);
        }
        if (system.name === 'Sol' && body.name === 'Saturn') {
          const geometry = new THREE.RingGeometry(1.4, 2.3, 80);
          const uv = geometry.attributes.uv;
          for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, i <= geometry.parameters.thetaSegments ? 0 : 1, 0.5);
          }
          const ring = new THREE.Mesh(geometry,
            new THREE.MeshBasicMaterial({ color: '#b6a88a', side: THREE.DoubleSide, transparent: true, opacity: 0.6 }));
          loadTexture('2k_saturn_ring_alpha.png', texture => {
            ring.material.map = texture;
            ring.material.color.set('#ffffff');
            ring.material.opacity = 1;
            ring.material.needsUpdate = true;
          });
          ring.rotation.x = Math.PI / 2.7;
          mesh.add(ring);
        }
        const button = document.createElement('button');
        button.textContent = `${body.kind === 'moon' ? '\u21b3 ' : ''}${body.name}`;
        button.title = 'Click to select; double-click to centre';
        button.addEventListener('click', () => select(index));
        button.addEventListener('dblclick', () => focus(index));
        list.append(button);
        const label = document.createElement('button');
        label.textContent = body.name;
        label.addEventListener('click', () => select(index));
        label.addEventListener('dblclick', () => focus(index));
        labelHost.append(label);
        labels.push(label);
      }
      updateStatus();
      for (const id of ['focus-system-body', 'fit-system', 'system-information', 'system-scale']) {
        root.querySelector(`#${id}`).disabled = false;
      }
      resize();
      select(0);
      fit();
      tick();
    },
  };
}
