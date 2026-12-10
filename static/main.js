import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { emptyFilter, evaluateFilter, countConditions, parseFilter, serializeFilter } from './filters.js';
import { createFilterBuilder } from './filter-builder.js';
import { clearPrefs, flushPrefs, loadPrefs, savePrefs, storageAvailable } from './prefs.js';
import { createSubspace } from './subspace.js';
import { disturbanceAt, SUBSPACE_RADIUS_PC } from './subspace-field.js';
import { createMilkyWay } from './milky-way.js';
import { createShapeEditor } from './shape-editor.js';
import { createSystemExplorer } from './system-explorer.js';
import { sharedViewFromHash, sharedViewUrl } from './share-view.js';
import { validateMotion, applyMotionPositions, motionDescription, MOTION_LIMIT_YEARS } from './stellar-motion.js';
import { createConstellations } from './constellations.js';

// ---------- Tunables ----------
const PICK_RADIUS_PX = 12;      // how close (in pixels) a click must be to a star
const CLICK_MOVE_TOLERANCE = 5; // pixels of movement before a press counts as a drag
const FOCUS_DURATION_MS = 700;
const FOCUS_DISTANCE_PC = 3;
const MAX_LABELS = 60;
const LABEL_CANDIDATES = 400;   // brightest on-screen stars considered for labels
const NAMED_BONUS_MAG = 3;      // proper names get labelled ahead of catalogue ids
const LOCAL_BONUS_MAG = 12;     // max bonus for stars at the rotation centre
const LIST_NEAREST = 25;
const LIST_MAX_MATCHES = 100;
const HOME_DISTANCE_PC = 12;
const DEFAULT_ABS_MAG = 5;
const CATALOGUE_ID = /^(Gl|GJ|HD|HIP|HR|HYG|Gaia DR3)\s/;
const KIND_NEUTRON = 1;
const KIND_BLACK_HOLE = 2;
const KIND_NEBULA = 3;
const KIND_GALAXY = 4;
// Neutron stars and black holes are optically invisible, so draw them at a fixed minimum size
const KIND_SIZE_PX = [0, 20, 24, 12, 14];
const SPECIAL_BONUS_MAG = 10;   // label priority bonus for neutron stars / black holes
const KIND_CLASS = ['', 'neutron', 'blackhole', 'nebula', 'galaxy'];
// Extragalactic objects: label bonus (they are faint from Sol but famous) and size/priority for clusters without abs_mag
const GALAXY_BONUS_MAG = 6;
const GALAXY_DEFAULT_ABS_MAG = -22;
// Nebula types (index stored in specClass for nebulae; order matters to the puff shader)
const NEB_TYPES = [
  { key: 'emission', label: 'Emission', colour: '#ff5a7a', title: 'Emission nebulae (H II regions)' },
  { key: 'reflection', label: 'Reflection', colour: '#6fa8ff', title: 'Reflection nebulae' },
  { key: 'planetary', label: 'Planetary', colour: '#4fe0c8', title: 'Planetary nebulae' },
  { key: 'snr', label: 'SNR', colour: '#ffa35c', title: 'Supernova remnants' },
  { key: 'dark', label: 'Dark', colour: '#9c7a5a', title: 'Dark nebulae and molecular clouds' },
];
const NEB_PLANETARY = 2;
const NEB_SNR = 3;
const NEB_DARK = 4;
const NEB_MORPHOLOGIES = { round: 0, elliptical: 1, bipolar: 2, irregular: 3, asymmetric: 3, 'quasi-stellar': 0 };
// Label priority of nebulae, as an equivalent absolute magnitude (curated famous nebulae first)
const NEB_LABEL_MAG = { curated: -7, 'Zucker+ 2020': -5, 'Konietzka+ 2024': -7 };
const NEB_LABEL_MAG_DEFAULT = 1;
const NEB_SUBPUFFS = 3;         // extra noise puffs around single-puff nebulae for a less regular shape
const NEB_SNR_WISPS = 6;        // loose filament wisps scattered around each supernova remnant
// Sovereignty colour mode: members are drawn at least this big and get a label bonus; others are greyed out
const SOV_MEMBER_MIN_PX = 10;
const SOV_BONUS_MAG = 6;
const UNCLAIMED_COLOUR = '#4a5060';
// Per-star sovereignty state (shader attribute `sovState`)
const SOV_NORMAL = 0, SOV_HIDDEN = 1, SOV_MEMBER = 2;
// Planets colour mode (data from /api/systems-summary; flag bits match systems.py)
const PF_GIANT = 1, PF_HZ = 2, PF_HABITABLE = 4, PF_CONSERVATIVE = 8, PF_HAB_MOON = 16, PF_CONFIRMED = 32, PF_MANUAL = 64;
const PLANET_CATS = [
  { label: 'No planets', colour: '#4a5060', title: 'No planets found or simulated' },
  { label: 'Planets', colour: '#5b7cfa', title: 'Has planets, none in the habitable zone' },
  { label: 'Planet in habitable zone', colour: '#ffb02e',
    title: 'A planet orbits in the habitable zone, but it is a giant / sub-Neptune or the star is not a stable main-sequence star' },
  { label: 'Potentially habitable', colour: '#3ddc84',
    title: 'A rocky planet (0.25 M⊕+, ≤ 1.6 R⊕) or a large moon in the habitable zone of a main-sequence star' },
];
const PLANET_HABITABLE = 3;
// Main spectral classes for the class filter; index 7 = other (white dwarfs, carbon, Wolf-Rayet, unknown)
const SPEC_CLASSES = ['O', 'B', 'A', 'F', 'G', 'K', 'M', 'Other'];
const SPEC_OTHER = 7;
const SPEC_COLOURS = ['#9bb0ff', '#aabfff', '#d6e0ff', '#f8f7ff', '#fff1d8', '#ffc98a', '#ff9d5c', '#8a90a0'];
// Leading luminosity prefixes (d = dwarf, sd = subdwarf, g = giant, c = supergiant) before the class letter;
// a lowercase class alone (e.g. "m", "k-m") is a colour-based classification
function mainSpectralClass(sp) {
  const m = /^(?:sd|esd|d|g|c|k)?([OBAFGKM])/.exec(sp) || /^([obafgkm])(?![a-z])/.exec(sp);
  return m ? 'OBAFGKM'.indexOf(m[1].toUpperCase()) : SPEC_OTHER;
}

let loadedRadiusPc = 1000;
let loadedSource = 'both';
const loadDistanceSelect = document.getElementById('load-distance');
const loadSourceSelect = document.getElementById('load-source');
const applyLoadDistance = document.getElementById('apply-load-distance');
const viewFromSearch = document.getElementById('view-from-search');
const viewFromResults = document.getElementById('view-from-results');
const viewFromOptions = document.getElementById('view-from-options');
const viewTowardSearch = document.getElementById('view-toward-search');
const viewTowardResults = document.getElementById('view-toward-results');
const viewFromPreset = document.getElementById('view-from-preset');
const viewFromMagnitude = document.getElementById('view-from-magnitude');
const viewFromMagnitudeValue = document.getElementById('view-from-magnitude-value');
const viewFromCount = document.getElementById('view-from-count');
function updateCatalogueButton() {
  applyLoadDistance.disabled = Number(loadDistanceSelect.value) === loadedRadiusPc
    && loadSourceSelect.value === loadedSource;
}
loadDistanceSelect.addEventListener('change', updateCatalogueButton);
loadSourceSelect.addEventListener('change', updateCatalogueButton);
applyLoadDistance.addEventListener('click', () => {
  savePrefs(savedState, 0);
  flushPrefs();
  window.location.reload();
});
const OVERLAYS = [
  { kind: KIND_NEUTRON, url: '/api/neutron-stars', label: 'neutron stars' },
  { kind: KIND_BLACK_HOLE, url: '/api/black-holes', label: 'black holes' },
  { kind: KIND_NEBULA, url: '/api/nebulae', label: 'nebulae', key: 'nebulae' },
  { kind: KIND_GALAXY, url: '/api/galaxies', label: 'galaxies', key: 'galaxies' },
];

// J2000 equatorial -> galactic rotation (Hipparcos, ESA SP-1200 vol. 1 §1.5.3). Galactic frame is right-handed:
// +X towards the Galactic Centre (l = 0, b = 0), +Y towards l = 90° (direction of rotation), +Z towards the NGP.
const EQ_TO_GAL = new THREE.Matrix3().set(
  -0.0548755604, -0.8734370902, -0.4838350155,
  0.4941094279, -0.4448296300, 0.7469822445,
  -0.8676661490, -0.1980763734, 0.4559837762,
);
const GAL_TO_EQ = EQ_TO_GAL.clone().transpose();
const FRAMES = {
  galactic: {
    axes: ['Galactic Centre (l 0°)', 'l 90° (rotation)', 'North Galactic Pole'],
    grid: 'galactic plane',
  },
  equatorial: {
    axes: ['RA 0h (vernal equinox)', 'RA 6h', 'North Celestial Pole'],
    grid: 'celestial equator',
  },
};

// Point size / opacity as a function of apparent magnitude seen from the camera.
// Kept identical in GLSL and JS so picking matches what is drawn.
const SIZE = { a: 14.0, b: 1.6, min: 2.5, max: 30.0, nearDist: 3.0, nearBoost: 5.0, minAlpha: 0.4 };

function appMagAt(absMag, dist) {
  return absMag + 5 * Math.log10(Math.max(dist, 1e-3) / 10);
}
function pointSizePx(appMag, dist, k = 0, minPx = 0) {
  const base = Math.min(SIZE.max, Math.max(SIZE.min, SIZE.a - SIZE.b * appMag));
  const near = SIZE.min + SIZE.nearBoost * Math.min(1, SIZE.nearDist / dist);
  return Math.max(base, near, KIND_SIZE_PX[k], minPx);
}

// ---------- Renderer / camera / controls ----------
const container = document.getElementById('canvas-container');
const labelLayer = document.getElementById('labels');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const milkyWay = createMilkyWay(renderer, scene);
const milkyWayToggle = document.getElementById('toggle-milky-way');
const subspace = createSubspace(renderer, scene);
const displayToGalactic = new THREE.Matrix4();
const equatorialToGalactic = new THREE.Matrix4().setFromMatrix3(EQ_TO_GAL);
const subspaceToggle = document.getElementById('toggle-subspace');
const subspaceSeed = document.getElementById('subspace-seed');
const subspaceOpacity = document.getElementById('subspace-opacity');
const subspaceError = document.getElementById('subspace-error');
const subspaceDialog = document.getElementById('subspace-dialog');
const subspaceTitle = document.getElementById('subspace-title');
const openSubspace = document.getElementById('open-subspace');
let subspaceDrag = null;

function positionSubspace(left, top) {
  const rect = subspaceDialog.getBoundingClientRect();
  subspaceDialog.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  subspaceDialog.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
}

openSubspace.addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  if (!subspaceDialog.open) subspaceDialog.show();
  openSubspace.setAttribute('aria-expanded', 'true');
  const rect = subspaceDialog.getBoundingClientRect();
  positionSubspace(rect.left, rect.top);
  subspaceToggle.focus();
});
document.getElementById('close-subspace').addEventListener('click', () => subspaceDialog.close());
subspaceDialog.addEventListener('close', () => {
  openSubspace.setAttribute('aria-expanded', 'false');
  document.querySelector('#view-menu summary').focus();
});
subspaceTitle.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const rect = subspaceDialog.getBoundingClientRect();
  subspaceDrag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
  subspaceTitle.setPointerCapture(event.pointerId);
  subspaceTitle.classList.add('dragging');
  event.preventDefault();
});
subspaceTitle.addEventListener('pointermove', (event) => {
  if (subspaceDrag?.id === event.pointerId) positionSubspace(event.clientX - subspaceDrag.x, event.clientY - subspaceDrag.y);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  subspaceTitle.addEventListener(type, () => {
    if (!subspaceDrag) return;
    const { id } = subspaceDrag;
    subspaceDrag = null;
    subspaceTitle.classList.remove('dragging');
    if (subspaceTitle.hasPointerCapture(id)) subspaceTitle.releasePointerCapture(id);
  });
}
window.addEventListener('resize', () => {
  if (!subspaceDialog.open) return;
  const rect = subspaceDialog.getBoundingClientRect();
  positionSubspace(rect.left, rect.top);
});

function syncSubspaceControls() {
  const settings = subspace.settings;
  subspaceToggle.checked = settings.enabled;
  subspaceSeed.value = String(settings.seed);
  subspaceOpacity.value = String(settings.opacity);
  document.getElementById('subspace-opacity-value').value = `${Math.round(settings.opacity * 100)}%`;
  document.getElementById('subspace-controls').hidden = !settings.enabled;
  subspaceError.textContent = '';
}

function applySubspaceControls() {
  if (!subspaceSeed.value || !subspaceSeed.checkValidity()) {
    subspaceError.textContent = 'Enter a whole-number seed between 0 and 4294967295.';
    subspaceSeed.reportValidity();
    return;
  }
  subspace.configure({ ...subspace.settings, enabled: subspaceToggle.checked,
    seed: Number(subspaceSeed.value), opacity: Number(subspaceOpacity.value) });
  syncSubspaceControls();
  persist();
}

subspaceToggle.addEventListener('change', () => {
  subspace.configure({ ...subspace.settings, enabled: subspaceToggle.checked });
  syncSubspaceControls();
  persist();
});
subspaceSeed.addEventListener('change', applySubspaceControls);
subspaceOpacity.addEventListener('input', applySubspaceControls);
document.getElementById('regenerate-subspace').addEventListener('click', () => {
  const random = new Uint32Array(1);
  do { crypto.getRandomValues(random); } while (random[0] === subspace.settings.seed);
  subspaceSeed.value = String(random[0]);
  applySubspaceControls();
});
subspace.configure(subspace.settings);
// Far plane covers the most distant extragalactic objects (hundreds of Mpc). Nothing is depth-tested
// against anything that writes depth, so the huge far/near ratio costs nothing.
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.001, 1e10);
camera.up.set(0, 0, 1); // Z-up: towards the north pole of the current frame

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.zoomSpeed = 1.5;
controls.minDistance = 0.02;
controls.maxDistance = 1e10;
controls.listenToKeyEvents(window); // arrow keys pan

// ---------- Star data (struct-of-arrays for speed) ----------
let N = 0;
let milkyWayIndex = -1;
let galaxyScale = false;
let lastStarCentre = -1;
let catalogueDatasetId = null;
let motionData = null;
let motionEnabled = false;
let motionYears = 0;
let motionBase = null;
let motionKnownAttr = null;
let motionLoading = null;
const motionDialog = document.getElementById('motion-dialog');
const motionToggle = document.getElementById('toggle-motion');
const motionPartial = document.getElementById('motion-partial');
const motionSlider = document.getElementById('motion-years');
const motionOffset = document.getElementById('motion-offset');
const motionError = document.getElementById('motion-error');
const motionOpen = document.getElementById('open-motion');
let galaxyBounds;
let starfieldReady = false;
let records = [];          // original JSON objects
let systemStarCount = 0;   // prefix with planetary-system rows; Gaia-only rows follow it
let pos;                   // Float32Array(3N), in the current display frame (see `frame`)
let positionAttr = null;
let frame = 'galactic';    // JSON data is equatorial J2000; it is rotated into this frame on load
let absMag;                // Float32Array(N)
let namesLower = [];
let isNamed;               // Uint8Array(N): 1 = proper name, 0 = catalogue id
let kind;                  // Uint8Array(N): 0 = star, 1 = neutron star, 2 = black hole, 3 = nebula, 4 = galaxy
let firstSpecial = 0;      // overlays are appended after all loaded stars
const kindVisible = [true, true, true, true, false];
let specClass;             // Uint8Array(N): index into SPEC_CLASSES (stars) or NEB_TYPES (nebulae)
const classVisible = SPEC_CLASSES.map(() => true);
const nebTypeVisible = NEB_TYPES.map(() => true);
let setClassVisibility = () => {};   // assigned once the chips are built
let setNebTypeVisibility = () => {};
let labelWidth;             // Float32Array(N), 0 = not measured yet
let solIndex = -1;
let allBounds = new THREE.Sphere();

// Per-frame scratch buffers
let scrX, scrY, scrKey, scrBin;

let selected = -1;
let centre = -1;
let viewFromIndex = -1;
let viewFromVisible = null;
let viewFromApparentMagnitude = null;
let viewFromState = null;
let observerMask;
let observerAttr;
let viewDrag = null;

const starPos = (i, target = new THREE.Vector3()) => target.set(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
const constellations = createConstellations({
  scene,
  getState: () => ({ viewFrom: viewFromIndex, selected, sol: solIndex, starCount: firstSpecial,
    frame, galaxyScale, epoch: `${motionEnabled}:${motionYears}:${motionPartial.checked}`,
    toDisplay: direction => {
      const vector = new THREE.Vector3(...direction);
      if (frame === 'galactic') vector.applyMatrix3(EQ_TO_GAL);
      return vector.toArray();
    } }),
  getPosition: i => [records[i].x, records[i].y, records[i].z],
  isVisible: i => !isHidden(i),
  viewFrom: i => setViewFromStar(i),
  aim: direction => {
    const vector = new THREE.Vector3(...direction);
    if (frame === 'galactic') vector.applyMatrix3(EQ_TO_GAL);
    controls.target.copy(camera.position).add(vector);
    camera.lookAt(controls.target);
    document.getElementById('view-from-direction').textContent = 'Looking toward the constellation pattern.';
    labelsDirty = true;
  },
});
const shapeEditor = createShapeEditor({
  scene, camera, labelLayer, eqToGal: EQ_TO_GAL, galToEq: GAL_TO_EQ,
  getObjects: () => records, getSelected: () => selected >= 0 ? records[selected] : null,
  onChange: () => persist(),
});
// Distance filter: only show objects within filterRadius pc of the anchor star (0 = off).
// Extragalactic objects are a backdrop and are never hidden by it.
let filterRadius = 0;
let filterAnchor = -1;
const filterCentre = new THREE.Vector3();
function outsideFilter(i) {
  if (filterRadius <= 0 || kind[i] === KIND_GALAXY) return false;
  const dx = pos[3 * i] - filterCentre.x, dy = pos[3 * i + 1] - filterCentre.y, dz = pos[3 * i + 2] - filterCentre.z;
  return dx * dx + dy * dy + dz * dz > filterRadius * filterRadius;
}
// Sovereignties (data/sovereignties.json): membership is by star name, resolved once on load
let sovereignties = [];
let sovOf;                 // Int16Array(N): sovereignty index, -1 = unclaimed
let sovCount = [];         // members found per sovereignty
let sovVisible = [];
let sovState;              // Float32Array(N): SOV_NORMAL / SOV_HIDDEN / SOV_MEMBER
let colourMode = 'spectral';
let showUnclaimed = true;
let naturalColours, sovColours, colourAttr, sovStateAttr;
// Planetary systems summary (stars only; neutron stars / black holes have planetCat -1)
let planetCount = null;    // Uint16Array(N)
let planetFlags = null;    // Uint8Array(N)
let planetCat = null;      // Int8Array(N): index into PLANET_CATS
let planetColours = null;
const planetVisible = PLANET_CATS.map(() => true);
let confirmedOnly = false;
let advancedFilter = emptyFilter();
let filterGalaxies = false;
let advancedMask = null, advancedMaskAttr = null;
const specialObjects = [{ name: 'Radcliffe Wave', kind: KIND_NEBULA, index: -1, visible: true }];
let filterBuilder = null;
// Saved settings that need planetary data wait here until the active dataset loads
let pendingFilterText = null;
let pendingColourMode = null;

function filterData() {
  return { records, kind, specClass, sovOf, sovereignties, planetCat, planetFlags };
}

function setAdvancedMask(mask) {
  advancedMask.set(mask);
  for (const object of specialObjects) {
    if (object.index >= 0 && !object.visible) advancedMask[object.index] = 0;
  }
  advancedMaskAttr.needsUpdate = true;
}

function refreshAdvancedMask() {
  setAdvancedMask(evaluateFilter(advancedFilter, filterData(), filterGalaxies));
}

function applyAdvancedFilter(tree, includeGalaxies) {
  const mask = evaluateFilter(tree, filterData(), includeGalaxies);
  advancedFilter = structuredClone(tree);
  filterGalaxies = includeGalaxies;
  pendingFilterText = null;
  setAdvancedMask(mask);
  visibilityChanged();
}

const isHidden = (i) => !kindVisible[kind[i]] || (kind[i] === 0 && !classVisible[specClass[i]])
  || (galaxyScale && kind[i] !== KIND_GALAXY)
  || (i === milkyWayIndex && (!galaxyScale || !milkyWayToggle.checked))
  || (kind[i] === KIND_NEBULA && !nebTypeVisible[specClass[i]])
  || sovState[i] === SOV_HIDDEN || !advancedMask[i] || outsideFilter(i)
  || (viewFromIndex >= 0 && !viewFromVisible[i]);
// Neutron stars and black holes: always labelled when on screen
const isCompactSpecial = (i) => kind[i] === KIND_NEUTRON || kind[i] === KIND_BLACK_HOLE;
const starSizePx = (i, dist) =>
  pointSizePx(appMagAt(absMag[i], dist), dist, kind[i], sovState[i] === SOV_MEMBER ? SOV_MEMBER_MIN_PX : 0);
function displayColour(i) {
  if (motionEnabled && kind[i] === 0 && !motionData.measurements[i]?.[3]) return '#87909e';
  if (colourMode === 'planets' && planetCat && planetCat[i] >= 0) return PLANET_CATS[planetCat[i]].colour;
  if (colourMode !== 'sovereignty') return records[i].colour;
  return sovOf[i] >= 0 ? sovereignties[sovOf[i]].colour : UNCLAIMED_COLOUR;
}

function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

// ---------- Star point cloud ----------
const starMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uPixelRatio: { value: renderer.getPixelRatio() },
    uShowStar: { value: 1.0 },
    uShowNeutron: { value: 1.0 },
    uShowBlackHole: { value: 1.0 },
    uShowNebula: { value: 1.0 },
    uShowGalaxy: { value: 0.0 },
    uViewFromEnabled: { value: 0.0 },
    uMotionEnabled: { value: 0.0 },
    uLimitingMagnitude: { value: 6.5 },
    uNebTypeVisible: { value: NEB_TYPES.map(() => 1.0) },
    uFilterCentre: { value: filterCentre },
    uFilterRadius: { value: 0.0 },
    uClassVisible: { value: SPEC_CLASSES.map(() => 1.0) },
  },
  vertexShader: /* glsl */`
    attribute vec3 starColor;
    attribute float absMag;
    attribute float kind;
    attribute float sovState;
    attribute float specClass;
    attribute float filterVisible;
    attribute float observerStar;
    attribute float homeGalaxy;
    attribute float motionKnown;
    uniform float uMotionEnabled;
    uniform float uShowHomeGalaxy;
    uniform float uGalaxyScale;
    uniform float uClassVisible[${SPEC_CLASSES.length}];
    uniform float uPixelRatio;
    uniform float uShowStar;
    uniform float uShowNeutron;
    uniform float uShowBlackHole;
    uniform float uShowNebula;
    uniform float uShowGalaxy;
    uniform float uViewFromEnabled;
    uniform float uLimitingMagnitude;
    uniform float uNebTypeVisible[${NEB_TYPES.length}];
    uniform vec3 uFilterCentre;
    uniform float uFilterRadius;
    varying vec3 vColor;
    varying float vAlpha;
    varying float vKind;
    varying float vIncomplete;
    void main() {
      vKind = kind;
      vIncomplete = uMotionEnabled > 0.5 && kind < 0.5 && motionKnown < 0.5 ? 1.0 : 0.0;
      bool isNebula = kind > 2.5 && kind < 3.5;
      bool isGalaxy = kind > 3.5;
      if ((uGalaxyScale > 0.5 && !isGalaxy) || (homeGalaxy > 0.5 && uShowHomeGalaxy < 0.5) || filterVisible < 0.5 || (kind < 0.5 && uShowStar < 0.5) || (kind > 0.5 && kind < 1.5 && uShowNeutron < 0.5)
          || (kind > 1.5 && kind < 2.5 && uShowBlackHole < 0.5) || (isNebula && uShowNebula < 0.5)
          || (isGalaxy && uShowGalaxy < 0.5)
          || (uViewFromEnabled > 0.5 && (kind > 0.5 || observerStar > 0.5))
          || (sovState > 0.5 && sovState < 1.5)
          || (kind < 0.5 && uClassVisible[int(specClass + 0.5)] < 0.5)
          || (isNebula && uNebTypeVisible[int(specClass + 0.5)] < 0.5)
          || (!isGalaxy && uFilterRadius > 0.0 && distance(position, uFilterCentre) > uFilterRadius)) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // outside clip space
        return;
      }
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      float d = max(length(mv.xyz), 1e-3);
      float appMag = absMag + 5.0 * log(d / 10.0) / log(10.0);
      if (uViewFromEnabled > 0.5 && appMag > uLimitingMagnitude) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      float base = clamp(${SIZE.a.toFixed(3)} - ${SIZE.b.toFixed(3)} * appMag, ${SIZE.min.toFixed(3)}, ${SIZE.max.toFixed(3)});
      float nearF = min(1.0, ${SIZE.nearDist.toFixed(3)} / d);
      float size = max(base, ${SIZE.min.toFixed(3)} + ${SIZE.nearBoost.toFixed(3)} * nearF);
      vAlpha = max(clamp(1.0 - (appMag - 5.0) / 12.0, ${SIZE.minAlpha.toFixed(3)}, 1.0), nearF);
      if (kind > 0.5) {
        size = max(size, ${KIND_SIZE_PX.map((px, k) => (k ? `kind > ${k - 0.5} && kind < ${k + 0.5} ? ${px.toFixed(3)} : ` : '')).join('')}0.0);
        vAlpha = 1.0;
      }
      if (sovState > 1.5) {
        size = max(size, ${SOV_MEMBER_MIN_PX.toFixed(3)});
        vAlpha = max(vAlpha, 0.9);
      }
      vColor = starColor;
      if (uMotionEnabled > 0.5 && kind < 0.5 && motionKnown < 0.5) vColor = vec3(0.53, 0.56, 0.62);
      gl_PointSize = size * uPixelRatio;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    varying vec3 vColor;
    varying float vAlpha;
    varying float vKind;
    varying float vIncomplete;
    void main() {
      vec2 c = (gl_PointCoord - 0.5) * 2.0;
      float r = length(c);
      if (r > 1.0) discard;
      if (vIncomplete > 0.5) {
        float ring = 1.0 - smoothstep(0.08, 0.24, abs(r - 0.7));
        gl_FragColor = vec4(vColor, ring * vAlpha);
        return;
      }
      if (vKind > 3.5) {
        // Galaxy marker: tilted elliptical glow with a bright nucleus and a faint disc rim
        vec2 q = mat2(0.866, 0.5, -0.5, 0.866) * c;
        float e = length(vec2(q.x, q.y * 2.4));
        float disc = pow(max(0.0, 1.0 - e), 1.2);
        float rim = smoothstep(0.12, 0.0, abs(e - 0.92)) * 0.5;
        float nucleus = smoothstep(0.25, 0.0, r);
        gl_FragColor = vec4(mix(vColor, vec3(1.0), nucleus * 0.6) * 1.2, min(1.0, disc * 0.85 + rim + nucleus));
        return;
      }
      if (vKind > 2.5) {
        // Nebula marker: dashed ring around a faint centre dot
        float ang = atan(c.y, c.x);
        float ring = smoothstep(0.16, 0.04, abs(r - 0.72)) * step(0.0, sin(ang * 6.0));
        float centreDot = smoothstep(0.22, 0.0, r);
        gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.25) * 1.2, min(1.0, ring * 0.9 + centreDot * 0.7));
        return;
      }
      if (vKind > 1.5) {
        // Black hole: empty shadow, bright photon ring and a tilted accretion disc
        float shadow = smoothstep(0.30, 0.36, r);
        float photon = smoothstep(0.1, 0.0, abs(r - 0.4));
        float e = length(vec2(c.x, c.y * 3.2));
        float disc = smoothstep(0.22, 0.0, abs(e - 0.78)) * (1.0 - smoothstep(0.85, 1.0, r));
        float a = min(1.0, (photon + disc * 0.9) * shadow);
        gl_FragColor = vec4(mix(vColor, vec3(1.0, 0.95, 0.8), photon * 0.5) * 1.2, a);
        return;
      }
      if (vKind > 0.5) {
        // Neutron star: bright core, thin ring and a four-pointed "pulsar beam" cross
        float coreN = smoothstep(0.35, 0.0, r);
        float ring = smoothstep(0.16, 0.04, abs(r - 0.7));
        float beams = smoothstep(0.14, 0.0, min(abs(c.x), abs(c.y))) * pow(1.0 - r, 0.7);
        float a = min(1.0, coreN + ring + beams);
        gl_FragColor = vec4(mix(vColor, vec3(1.0), coreN * 0.5) * 1.3, a);
        return;
      }
      float core = smoothstep(0.6, 0.0, r);
      float glow = pow(1.0 - r, 1.5) * 0.8;
      vec3 col = mix(vColor, vec3(1.0), core * 0.4);
      gl_FragColor = vec4(col, min(1.0, core + glow) * vAlpha);
    }`,
  transparent: true,
  depthWrite: false,
  depthTest: false,
  blending: THREE.AdditiveBlending,
});

function buildPoints() {
  starMaterial.uniforms.uShowHomeGalaxy = { value: 0 };
  starMaterial.uniforms.uGalaxyScale = { value: 0 };
  naturalColours = new Float32Array(3 * N);
  sovColours = new Float32Array(3 * N);
  const sovRgb = sovereignties.map((s) => hexToRgb(s.colour));
  const unclaimedRgb = hexToRgb(UNCLAIMED_COLOUR);
  for (let i = 0; i < N; i++) {
    naturalColours.set(hexToRgb(records[i].colour), 3 * i);
    sovColours.set(sovOf[i] >= 0 ? sovRgb[sovOf[i]] : unclaimedRgb, 3 * i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  colourAttr = new THREE.BufferAttribute(naturalColours.slice(), 3);
  geo.setAttribute('starColor', colourAttr);
  geo.setAttribute('absMag', new THREE.BufferAttribute(absMag, 1));
  geo.setAttribute('kind', new THREE.BufferAttribute(new Float32Array(kind), 1));
  sovStateAttr = new THREE.BufferAttribute(sovState, 1);
  geo.setAttribute('sovState', sovStateAttr);
  geo.setAttribute('specClass', new THREE.BufferAttribute(new Float32Array(specClass), 1));
  advancedMaskAttr = new THREE.BufferAttribute(advancedMask, 1);
  geo.setAttribute('filterVisible', advancedMaskAttr);
  observerMask = new Float32Array(N);
  observerAttr = new THREE.BufferAttribute(observerMask, 1);
  geo.setAttribute('observerStar', observerAttr);
  const homeGalaxy = new Float32Array(N);
  homeGalaxy[milkyWayIndex] = 1;
  geo.setAttribute('homeGalaxy', new THREE.BufferAttribute(homeGalaxy, 1));
  motionKnownAttr = new THREE.BufferAttribute(new Float32Array(N).fill(1), 1);
  geo.setAttribute('motionKnown', motionKnownAttr);
  geo.computeBoundingSphere();
  const points = new THREE.Points(geo, starMaterial);
  points.frustumCulled = false;
  scene.add(points);
  positionAttr = geo.attributes.position;
}

// ---------- Nebula clouds (instanced camera-facing noise billboards, sized in parsecs) ----------
// Puff centres stay in equatorial J2000; the group is rotated into the display frame.
const nebulaGroup = new THREE.Group();
nebulaGroup.matrixAutoUpdate = false;
scene.add(nebulaGroup);
const nebulaMeshes = [];   // { mesh, owners: Int32Array (record index per instance), visible attribute }

const NEBULA_VERTEX = /* glsl */`
  attribute vec3 iCentre;
  attribute float iRadius;
  attribute vec3 iColor;
  attribute float iType;
  attribute float iSeed;
  attribute float iMorphology;
  attribute float iVisible;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vType;
  varying float vSeed;
  varying float vMorphology;
  varying float vFade;
  void main() {
    if (iVisible < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec4 mv = modelViewMatrix * vec4(iCentre, 1.0);
    // Fade out as the camera flies into the cloud so it doesn't fill the screen
    vFade = smoothstep(0.35, 1.6, length(mv.xyz) / iRadius);
    mv.xy += position.xy * iRadius;
    vUv = position.xy;
    vColor = iColor;
    vType = iType;
    vSeed = iSeed;
    vMorphology = iMorphology;
    gl_Position = projectionMatrix * mv;
  }`;
const NEBULA_FRAGMENT = /* glsl */`
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vType;
  varying float vSeed;
  varying float vMorphology;
  varying float vFade;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    // Rotate each octave so the value-noise lattice doesn't show as axis-aligned blocks
    const mat2 rot = mat2(1.6, 1.2, -1.2, 1.6);
    float v = 0.0, a = 0.5;
    for (int k = 0; k < 5; k++) { v += a * noise(p); p = rot * p + 17.0; a *= 0.5; }
    return v;
  }
  void main() {
    float r = length(vUv);
    if (r > 1.0 || vFade <= 0.0) discard;
    vec2 q = vUv * 3.0 + vec2(vSeed * 41.0, vSeed * 23.0);
    vec2 p = q + 1.5 * vec2(fbm(q + 3.1), fbm(q + 7.7));
    float n = fbm(p);
    vec3 col = vColor;
    float a;
    if (vType > 3.5) {          // dark nebula / molecular cloud
      a = pow(1.0 - r, 1.3) * smoothstep(0.3, 0.75, n) * 0.55;
    } else if (vType > 2.5) {   // supernova remnant: broken, warped shell of thin wispy filaments
      // Domain-warp the radius so the shell isn't circular, and let it wander in thickness
      vec2 w = vUv + 0.45 * (vec2(fbm(q * 0.5 + 1.3), fbm(q * 0.5 + 9.2)) - 0.5);
      float rw = length(w);
      // Angular coverage: only some arcs of the shell are lit (like the Veil / Vela segments)
      vec2 dir = w / max(rw, 1e-3);
      float arcs = smoothstep(0.32, 0.68, fbm(dir * 1.7 + vSeed * 13.0));
      float band = 0.16 + 0.12 * n;
      float shell = exp(-pow((rw - 0.66) / band, 2.0)) * arcs;
      // Thin ridged filaments at two scales
      float f1 = pow(1.0 - abs(fbm(p * 2.2) - 0.5) * 2.0, 9.0);
      float f2 = pow(1.0 - abs(fbm(p * 4.3 + 5.0) - 0.5) * 2.0, 12.0);
      float fil = f1 + 0.6 * f2;
      float haze = 0.06 * smoothstep(0.35, 0.8, n);
      float edge = smoothstep(1.0, 0.6, r);
      float wisp = vType > 3.0 ? 0.0 : 1.0;   // sub-puffs (3.3) carry only loose filaments, no shell
      a = (wisp * shell * (0.06 + 0.9 * fil) + (1.0 - wisp) * 0.35 * fil * smoothstep(0.45, 0.75, n) + haze) * edge * 0.9;
      col = mix(col, vec3(0.55, 0.75, 1.0), smoothstep(0.3, 0.8, f2) * 0.45);
    } else if (vType > 1.5) {   // planetary nebula: nested ionised shells and bipolar lobes
      float variation = hash(vec2(vSeed * 173.0, 8.3));
      float morphology = vMorphology < 0.0 ? floor(variation * 4.0) : vMorphology;
      float bipolar = 1.0 - step(0.5, abs(morphology - 2.0));
      float irregular = step(2.5, morphology);
      float angle = hash(vec2(vSeed * 97.0, 4.7)) * 6.2831853;
      vec2 local = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * vUv;
      float width = morphology < 0.5 ? 0.94 : mix(0.68 + 0.12 * variation, 0.64, bipolar);
      vec2 w = vec2(local.x / width, local.y);
      // Warp the outline, not just its brightness; irregular objects have stronger asymmetry.
      w += (0.10 + 0.18 * irregular) * (vec2(fbm(q + 1.3), fbm(q + 9.2)) - 0.5);
      float rw = length(w);
      vec2 dir = w / max(rw, 1e-3);
      float rimNoise = fbm(dir * 3.5 + vSeed * 31.0);
      float rim = mix(0.57, 0.48, bipolar) * (1.0 + bipolar * 0.55 * (2.0 * dir.y * dir.y - 1.0));
      rim *= 1.0 + (0.10 + 0.22 * irregular) * (rimNoise - 0.5);
      float thickness = 0.045 + 0.045 * n;
      float shell = exp(-pow((rw - rim) / thickness, 2.0));
      float inner = exp(-pow((rw - rim * 0.72) / (thickness * 0.65), 2.0));
      float halo = exp(-pow((rw - rim * 1.28) / 0.12, 2.0));
      float filaments = pow(clamp(1.0 - abs(fbm(p * 3.1) - 0.5) * 2.0, 0.0, 1.0), 7.0);
      float knots = smoothstep(0.48, 0.72, fbm(dir * 11.0 + vSeed * 47.0));
      float coverage = mix(0.45, 1.0, smoothstep(0.25, 0.65, rimNoise));
      float interior = 0.07 * (1.0 - smoothstep(rim * 0.4, rim, rw));
      float edge = 1.0 - smoothstep(0.86, 1.0, r);
      a = (shell * coverage * (0.28 + 0.65 * filaments + 0.5 * knots)
        + 0.22 * inner * (0.4 + n) + 0.09 * halo * n + interior) * edge;
      // O III-rich inner gas stays blue-green; the outer shell shifts towards H-alpha / N II.
      float outer = smoothstep(rim * 0.78, rim * 1.12, rw);
      col = mix(mix(col, vec3(0.35, 0.65, 1.0), 0.3), vec3(1.0, 0.28, 0.38), outer * 0.8);
    } else {                    // emission / reflection: billowy cloud
      a = pow(1.0 - r, 1.6) * (0.25 + 1.1 * n * n);
    }
    gl_FragColor = vec4(col, clamp(a * vFade * uIntensity, 0.0, 1.0));
  }`;

function makeNebulaMesh(instances, dark) {
  const n = instances.length;
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const centre = new Float32Array(3 * n), radius = new Float32Array(n), colour = new Float32Array(3 * n);
  const type = new Float32Array(n), seed = new Float32Array(n), visible = new Float32Array(n).fill(1);
  const morphology = new Float32Array(n);
  const owners = new Int32Array(n);
  instances.forEach((p, k) => {
    centre.set(p.c, 3 * k);
    radius[k] = p.r;
    colour.set(hexToRgb(records[p.owner].colour), 3 * k);
    type[k] = p.type ?? specClass[p.owner];
    seed[k] = p.seed;
    if (specClass[p.owner] === NEB_PLANETARY) {
      // Stable per-object detail without changing the other nebulae's shared random sequence.
      let hash = 2166136261;
      for (const char of records[p.owner].name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
      seed[k] = (hash >>> 0) / 4294967296;
    }
    const shape = records[p.owner].type?.match(/\(([^)]+)\)/)?.[1];
    morphology[k] = NEB_MORPHOLOGIES[shape] ?? -1;
    owners[k] = p.owner;
  });
  geo.setAttribute('iCentre', new THREE.InstancedBufferAttribute(centre, 3));
  geo.setAttribute('iRadius', new THREE.InstancedBufferAttribute(radius, 1));
  geo.setAttribute('iColor', new THREE.InstancedBufferAttribute(colour, 3));
  geo.setAttribute('iType', new THREE.InstancedBufferAttribute(type, 1));
  geo.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seed, 1));
  geo.setAttribute('iMorphology', new THREE.InstancedBufferAttribute(morphology, 1));
  const visibleAttr = new THREE.InstancedBufferAttribute(visible, 1);
  geo.setAttribute('iVisible', visibleAttr);
  geo.instanceCount = n;
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { uIntensity: { value: dark ? 0.6 : 0.5 } },
    vertexShader: NEBULA_VERTEX,
    fragmentShader: NEBULA_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: dark ? THREE.NormalBlending : THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  // Dark clouds first (they dim the background haze), then glowing nebulae, then stars on top
  mesh.renderOrder = dark ? -2 : -1;
  nebulaGroup.add(mesh);
  nebulaMeshes.push({ mesh, owners, visibleAttr });
}

function buildNebulae() {
  const bright = [], dark = [];
  let seed = 0.123;
  const rand = () => (seed = (seed * 9301 + 49297) % 233280 / 233280); // deterministic, so clouds look the same each load
  let seed2 = 0.789;
  const rand2 = () => (seed2 = (seed2 * 9301 + 49297) % 233280 / 233280);
  for (let i = firstSpecial; i < N; i++) {
    if (kind[i] !== KIND_NEBULA) continue;
    const d = records[i];
    const out = specClass[i] === NEB_DARK ? dark : bright;
    if (Array.isArray(d.puffs) && d.puffs.length) {
      for (const [x, y, z, r] of d.puffs) out.push({ owner: i, c: [x, y, z], r, seed: rand() });
      continue;
    }
    out.push({ owner: i, c: [d.x, d.y, d.z], r: d.radius_pc, seed: rand() });
    if (specClass[i] === NEB_PLANETARY) continue; // shell and lobes share one billboard
    // Supernova remnants get extra loose filament wisps (type 3.3: no shell) scattered around the rim
    const snr = specClass[i] === NEB_SNR;
    if (snr) {
      for (let s = 0; s < NEB_SNR_WISPS; s++) {
        const u = rand2() * 2 - 1, phi = rand2() * Math.PI * 2, q = Math.sqrt(1 - u * u);
        const off = d.radius_pc * (0.4 + 0.35 * rand2());
        out.push({
          owner: i, c: [d.x + off * q * Math.cos(phi), d.y + off * q * Math.sin(phi), d.z + off * u],
          r: d.radius_pc * (0.45 + 0.3 * rand2()), seed: rand2(), type: NEB_SNR + 0.3,
        });
      }
      for (let s = 0; s < 5 * NEB_SUBPUFFS; s++) rand(); // keep the shared sequence (other nebulae's look) unchanged
      continue;
    }
    for (let s = 0; s < NEB_SUBPUFFS; s++) {
      const u = rand() * 2 - 1, phi = rand() * Math.PI * 2, off = d.radius_pc * 0.45, q = Math.sqrt(1 - u * u);
      out.push({
        owner: i, c: [d.x + off * q * Math.cos(phi), d.y + off * q * Math.sin(phi), d.z + off * u],
        r: d.radius_pc * 0.6, seed: rand(),
      });
    }
  }
  if (dark.length) makeNebulaMesh(dark, true);
  if (bright.length) makeNebulaMesh(bright, false);
  applyNebulaFrame();
}

function applyNebulaFrame() {
  nebulaGroup.matrix.setFromMatrix3(frame === 'galactic' ? EQ_TO_GAL : new THREE.Matrix3());
  nebulaGroup.matrixWorldNeedsUpdate = true;
}

// Clouds follow their marker's visibility (kind / type toggles, distance filter, colour-mode hiding)
function updateNebulaVisibility() {
  for (const { owners, visibleAttr } of nebulaMeshes) {
    const v = visibleAttr.array;
    for (let k = 0; k < owners.length; k++) v[k] = isHidden(owners[k]) ? 0 : 1;
    visibleAttr.needsUpdate = true;
  }
}

// ---------- Selection ring, drop lines ----------
function makeRingTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = 'rgba(140,180,255,0.95)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
  ctx.stroke();
  return new THREE.CanvasTexture(c);
}
const ringTexture = makeRingTexture();

const selectionRing = new THREE.Sprite(new THREE.SpriteMaterial({
  map: ringTexture, depthTest: false, transparent: true, sizeAttenuation: false,
}));
selectionRing.scale.set(0.045, 0.045, 1);
selectionRing.visible = false;
selectionRing.renderOrder = 10;
scene.add(selectionRing);

const helpers = new THREE.Group();
scene.add(helpers);

class DropLine {
  constructor(colour) {
    this.line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.7, depthWrite: false }),
    );
    this.foot = new THREE.Sprite(new THREE.SpriteMaterial({
      map: ringTexture, color: colour, transparent: true, depthWrite: false, sizeAttenuation: false,
    }));
    this.foot.scale.set(0.015, 0.015, 1);
    helpers.add(this.line, this.foot);
    this.set(-1);
  }

  set(i) {
    const visible = i >= 0;
    this.line.visible = this.foot.visible = visible;
    if (!visible) return;
    const p = starPos(i);
    const attr = this.line.geometry.attributes.position;
    attr.setXYZ(0, p.x, p.y, p.z);
    attr.setXYZ(1, p.x, p.y, 0);
    attr.needsUpdate = true;
    this.line.geometry.computeBoundingSphere();
    this.foot.position.set(p.x, p.y, 0);
  }
}
const selectedDrop = new DropLine(0x8fb4ff);
const centreDrop = new DropLine(0xffd27a);

// ---------- Adaptive grid on the fundamental (z = 0) plane of the current frame ----------
const GRID_DIVISIONS = 20;
let grid = null;
let gridSpacing = 0;
const orientationCanvas = document.getElementById('orientation-canvas');
const orientationContext = orientationCanvas.getContext('2d');
const orientationLegend = document.getElementById('orientation-legend');
const orientationColours = ['#ff8080', '#80ff80', '#80a0ff'];
const orientationDirections = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
const orientationProjected = orientationDirections.map(() => new THREE.Vector3());
const orientationInverse = new THREE.Quaternion();
const lastOrientation = new THREE.Quaternion();
let orientationPixelRatio = 0;

function updateAxisLabels() {
  document.getElementById('orientation-frame').textContent = `${frame === 'galactic' ? 'Galactic' : 'Equatorial'} axes`;
  orientationLegend.replaceChildren(...FRAMES[frame].axes.map((name, k) => {
    const row = document.createElement('div');
    const axis = document.createElement('b');
    axis.style.color = orientationColours[k];
    axis.textContent = `+${'XYZ'[k]} `;
    row.append(axis, name);
    return row;
  }));
  orientationCanvas.setAttribute('aria-label', `${frame} orientation: ${FRAMES[frame].axes.map((name, k) => `+${'XYZ'[k]} ${name}`).join(', ')}`);
}
updateAxisLabels();

function updateOrientation() {
  const pixelRatio = window.devicePixelRatio;
  if (orientationPixelRatio === pixelRatio && lastOrientation.equals(camera.quaternion)) return;
  orientationPixelRatio = pixelRatio;
  lastOrientation.copy(camera.quaternion);
  const size = 104;
  if (orientationCanvas.width !== Math.round(size * pixelRatio)) {
    orientationCanvas.width = orientationCanvas.height = Math.round(size * pixelRatio);
  }
  const ctx = orientationContext;
  ctx.setTransform(orientationCanvas.width / size, 0, 0, orientationCanvas.height / size, 0, 0);
  ctx.clearRect(0, 0, size, size);
  orientationInverse.copy(camera.quaternion).invert();
  orientationDirections.forEach((direction, k) => orientationProjected[k].copy(direction).applyQuaternion(orientationInverse));
  // Draw distant axes first. Camera-space +Z points towards the viewer.
  const order = [0, 1, 2].sort((a, b) => orientationProjected[a].z - orientationProjected[b].z);
  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const k of order) {
    const direction = orientationProjected[k];
    const x = 52 + direction.x * 32, y = 52 - direction.y * 32;
    ctx.globalAlpha = direction.z < 0 ? 0.6 : 1;
    ctx.strokeStyle = ctx.fillStyle = orientationColours[k];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(52, 52);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText('XYZ'[k], 52 + direction.x * 43, 52 - direction.y * 43);
  }
  ctx.globalAlpha = 1;
}

function updateGrid() {
  const dist = camera.position.distanceTo(controls.target);
  const spacing = Math.pow(10, Math.floor(Math.log10(Math.max(dist, 0.01) / 2)));
  if (spacing !== gridSpacing) {
    gridSpacing = spacing;
    if (grid) {
      helpers.remove(grid);
      grid.geometry.dispose();
      grid.material.dispose();
    }
    grid = new THREE.GridHelper(spacing * GRID_DIVISIONS, GRID_DIVISIONS, 0x3a4c88, 0x1c2544);
    grid.rotation.x = Math.PI / 2;
    grid.material.transparent = true;
    grid.material.opacity = 0.6;
    grid.material.depthWrite = false;
    helpers.add(grid);
    document.getElementById('scale-info').textContent = `Grid: ${FRAMES[frame].grid}, spacing ${formatPc(spacing)}`;
  }
  grid.position.set(
    Math.round(controls.target.x / spacing) * spacing,
    Math.round(controls.target.y / spacing) * spacing,
    0,
  );
}

function formatPc(v) {
  return v >= 1 ? `${v.toLocaleString()} pc` : `${v} pc`;
}

// ---------- Screen-space projection (shared by picking and labels) ----------
const viewProj = new THREE.Matrix4();

function prepareProjection() {
  camera.updateMatrixWorld();
  viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  return viewProj.elements;
}

// ---------- Picking ----------
function pickStar(clientX, clientY) {
  if (!N) return -1;
  const m = prepareProjection();
  const rect = renderer.domElement.getBoundingClientRect();
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  const reach = PICK_RADIUS_PX + SIZE.max / 2;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < N; i++) {
    if (isHidden(i)) continue;
    const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 0) continue;
    const sx = rect.left + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * hw;
    const dx = sx - clientX;
    if (dx > reach || dx < -reach) continue;
    const sy = rect.top + (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * hh;
    const dy = sy - clientY;
    if (dy > reach || dy < -reach) continue;
    const dPx = Math.hypot(dx, dy);
    const dist = Math.hypot(x - cx, y - cy, z - cz);
    const size = starSizePx(i, dist);
    if (dPx > Math.max(PICK_RADIUS_PX, size / 2 + 4)) continue;
    // Distance from the drawn disc's edge, so big/bright stars win when overlapping
    const score = dPx - size / 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

// ---------- Labels (pooled DOM elements, decluttered) ----------
const labelPool = [];
const measureCtx = document.createElement('canvas').getContext('2d');
measureCtx.font = '12px "Segoe UI", system-ui, sans-serif';
let labelsDirty = true;
const lastCamera = new Float32Array(32);

function getLabelWidth(i) {
  if (!labelWidth[i]) labelWidth[i] = measureCtx.measureText(records[i].name).width + 8;
  return labelWidth[i];
}

function cameraChanged() {
  camera.updateMatrixWorld();
  const a = camera.matrixWorld.elements;
  const b = camera.projectionMatrix.elements;
  let changed = false;
  for (let k = 0; k < 16; k++) {
    if (lastCamera[k] !== a[k] || lastCamera[16 + k] !== b[k]) changed = true;
    lastCamera[k] = a[k];
    lastCamera[16 + k] = b[k];
  }
  return changed;
}

const BIN_MIN = -30, BIN_SIZE = 0.25, BIN_COUNT = 280;
const binCounts = new Uint32Array(BIN_COUNT);

function updateLabels() {
  if (!N || labelLayer.hidden) return;
  if (!cameraChanged() && !labelsDirty) return;
  labelsDirty = false;

  const m = prepareProjection();
  const w = window.innerWidth, h = window.innerHeight;
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  const tx = controls.target.x, ty = controls.target.y, tz = controls.target.z;
  // Stars close to the rotation centre (relative to the zoom level) get a label bonus,
  // so the local neighbourhood is named rather than only luminous distant giants.
  const localRadius = Math.max(camera.position.distanceTo(controls.target), 1e-3);
  binCounts.fill(0);

  // Pass 1: project everything, bucket on-screen stars by (apparent magnitude - name bonus)
  for (let i = 0; i < N; i++) {
    scrBin[i] = -1;
    if (isHidden(i)) continue;
    const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0) continue;
    const nx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw;
    const ny = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
    if (nx < -1.05 || nx > 1.05 || ny < -1.05 || ny > 1.05) continue;
    const dist = Math.hypot(x - cx, y - cy, z - cz);
    const local = Math.max(0, 1 - Math.hypot(x - tx, y - ty, z - tz) / localRadius);
    const key = appMagAt(absMag[i], dist) - (isNamed[i] ? NAMED_BONUS_MAG : 0) - LOCAL_BONUS_MAG * local
      - (isCompactSpecial(i) ? SPECIAL_BONUS_MAG : kind[i] === KIND_GALAXY ? GALAXY_BONUS_MAG : 0)
      - (sovState[i] === SOV_MEMBER ? SOV_BONUS_MAG : 0);
    const bin = Math.min(BIN_COUNT - 1, Math.max(0, Math.floor((key - BIN_MIN) / BIN_SIZE)));
    scrX[i] = (nx + 1) / 2 * w;
    scrY[i] = (1 - ny) / 2 * h;
    scrKey[i] = dist; // reused below for point size
    scrBin[i] = bin;
    binCounts[bin]++;
  }

  let cutoff = 0;
  for (let total = 0; cutoff < BIN_COUNT; cutoff++) {
    total += binCounts[cutoff];
    if (total >= LABEL_CANDIDATES) break;
  }

  // Pass 2: collect the brightest candidates, then place labels greedily without overlap
  const candidates = [];
  for (let i = 0; i < N; i++) if (scrBin[i] >= 0 && scrBin[i] <= cutoff) candidates.push(i);
  const priority = (i) => (i === selected ? -2000 : i === centre ? -1000
    : isCompactSpecial(i) ? -500 : scrBin[i]);
  for (const forced of [selected, centre]) {
    if (forced >= 0 && scrBin[forced] >= 0 && scrBin[forced] > cutoff) candidates.push(forced);
  }
  for (let i = firstSpecial; i < N; i++) {
    if (scrBin[i] > cutoff && i !== selected && i !== centre && isCompactSpecial(i)) candidates.push(i);
  }
  candidates.sort((p, q) => priority(p) - priority(q));

  const placed = [];
  let used = 0;
  for (const i of candidates) {
    if (used >= MAX_LABELS) break;
    const dist = scrKey[i];
    const size = starSizePx(i, dist);
    const lw = getLabelWidth(i);
    const box = { l: scrX[i] - lw / 2, r: scrX[i] + lw / 2, t: scrY[i] - size / 2 - 18, b: scrY[i] - size / 2 - 2 };
    const forced = i === selected || i === centre;
    if (!forced && placed.some((p) => box.l < p.r && box.r > p.l && box.t < p.b && box.b > p.t)) continue;
    placed.push(box);

    let el = labelPool[used];
    if (!el) {
      el = document.createElement('div');
      el.className = 'star-label';
      labelLayer.appendChild(el);
      labelPool.push(el);
    }
    if (el.textContent !== records[i].name) el.textContent = records[i].name;
    el.style.transform = `translate(${box.l.toFixed(1)}px, ${box.t.toFixed(1)}px)`;
    el.classList.toggle('catalogue', !isNamed[i]);
    el.classList.toggle('neutron', kind[i] === KIND_NEUTRON);
    el.classList.toggle('blackhole', kind[i] === KIND_BLACK_HOLE);
    el.classList.toggle('nebula', kind[i] === KIND_NEBULA);
    el.classList.toggle('galaxy', kind[i] === KIND_GALAXY);
    el.hidden = false;
    used++;
  }
  for (let k = used; k < labelPool.length; k++) labelPool[k].hidden = true;
}

// ---------- Sidebar list (nearest to centre, or search results) ----------
const listEl = document.getElementById('star-list');
const listTitle = document.getElementById('list-title');
const searchEl = document.getElementById('star-search');
const starPanel = document.getElementById('star-panel');
const starPanelTitle = document.getElementById('star-panel-title');
const starListButton = document.getElementById('open-star-list');
const starListButtonLabel = starListButton.querySelector('span');
let starPanelDrag = null;

function updateScaleControls() {
  const subject = galaxyScale ? 'galaxies' : 'stars';
  const title = galaxyScale ? 'Galaxy list' : 'Star list';
  starPanelTitle.textContent = title;
  starListButtonLabel.textContent = title;
  starListButton.title = `Show or hide the ${galaxyScale ? 'galaxy' : 'star'} search and list`;
  starListButton.setAttribute('aria-label', starListButton.title);
  document.getElementById('close-star-panel').setAttribute('aria-label', `Close ${title.toLowerCase()}`);
  searchEl.placeholder = `Search ${subject}...`;
  searchEl.setAttribute('aria-label', `Search ${subject}`);
  document.getElementById('view-from-selected').hidden = galaxyScale || selected < 0 || kind[selected] !== 0;
}

function setStarPanelOpen(open, focus = true) {
  starPanel.classList.toggle('hidden', !open);
  starListButton.setAttribute('aria-pressed', String(open));
  persist();
  if (!open) {
    stopStarPanelDrag();
    return;
  }
  keepStarPanelInView();
  renderList();
  if (focus) searchEl.focus();
}
function positionStarPanel(left, top) {
  const rect = starPanel.getBoundingClientRect();
  starPanel.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  starPanel.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
}
function keepStarPanelInView() {
  if (starPanel.classList.contains('hidden') || !starPanel.style.left) return;
  const rect = starPanel.getBoundingClientRect();
  positionStarPanel(rect.left, rect.top);
}
function stopStarPanelDrag() {
  if (!starPanelDrag) return;
  const { pointerId } = starPanelDrag;
  starPanelDrag = null;
  starPanelTitle.classList.remove('dragging');
  if (starPanelTitle.hasPointerCapture(pointerId)) starPanelTitle.releasePointerCapture(pointerId);
  persist();
}
starListButton.addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  setStarPanelOpen(starPanel.classList.contains('hidden'));
});
document.getElementById('close-star-panel').addEventListener('click', () => setStarPanelOpen(false));
starPanelTitle.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || starPanelDrag) return;
  const rect = starPanel.getBoundingClientRect();
  starPanelDrag = { pointerId: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top };
  starPanelTitle.setPointerCapture(e.pointerId);
  starPanelTitle.classList.add('dragging');
  e.preventDefault();
});
starPanelTitle.addEventListener('pointermove', (e) => {
  if (!starPanelDrag || e.pointerId !== starPanelDrag.pointerId) return;
  positionStarPanel(e.clientX - starPanelDrag.x, e.clientY - starPanelDrag.y);
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  starPanelTitle.addEventListener(event, stopStarPanelDrag);
}
window.addEventListener('resize', keepStarPanelInView);

function brightnessFromSol(i) {
  const d = viewFromIndex >= 0
    ? starPos(i).distanceTo(starPos(viewFromIndex))
    : Math.hypot(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
  return appMagAt(absMag[i], d);
}

function nearestTo(p, count) {
  const best = []; // [dist2, index], sorted ascending
  for (let i = 0; i < N; i++) {
    if (isHidden(i)) continue;
    const dx = pos[3 * i] - p.x, dy = pos[3 * i + 1] - p.y, dz = pos[3 * i + 2] - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (best.length === count && d2 >= best[count - 1][0]) continue;
    let k = best.length;
    while (k > 0 && best[k - 1][0] > d2) k--;
    best.splice(k, 0, [d2, i]);
    if (best.length > count) best.pop();
  }
  return best.map((b) => b[1]);
}

function renderList() {
  if (!N || starPanel.classList.contains('hidden')) return;
  const q = searchEl.value.trim().toLowerCase();
  let indices;
  if (!q) {
    indices = nearestTo(controls.target, LIST_NEAREST);
    listTitle.textContent = centre >= 0 ? `Nearest to ${records[centre].name}` : 'Nearest to view centre';
  } else {
    const matches = [];
    for (let i = 0; i < N; i++) if (!isHidden(i) && namesLower[i].includes(q)) matches.push(i);
    // Names starting with the query first, then brightest as seen from Sol
    matches.sort((a, b) => (namesLower[b].startsWith(q) - namesLower[a].startsWith(q))
      || (brightnessFromSol(a) - brightnessFromSol(b)));
    indices = matches.slice(0, LIST_MAX_MATCHES);
    listTitle.textContent = matches.length > LIST_MAX_MATCHES
      ? `First ${LIST_MAX_MATCHES} of ${matches.length.toLocaleString()} matches`
      : `${matches.length} match${matches.length === 1 ? '' : 'es'}`;
  }

  listEl.replaceChildren(...indices.map((i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    if (kind[i]) li.classList.add(KIND_CLASS[kind[i]]);
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = sw.style.color = displayColour(i);
    if (motionEnabled && kind[i] === 0 && !motionData.measurements[i]?.[3]) {
      sw.classList.add('motion-incomplete');
      li.title = motionData.measurements[i] ? 'Incomplete motion: radial velocity unknown' : 'Stellar motion unavailable';
    }
    if (kind[i] === KIND_BLACK_HOLE && colourMode !== 'spectral') sw.style.borderColor = displayColour(i);
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.textContent = records[i].name;
    const dist = document.createElement('span');
    dist.className = 'dist';
    dist.textContent = formatListDistance(Math.hypot(pos[3 * i] - controls.target.x,
      pos[3 * i + 1] - controls.target.y, pos[3 * i + 2] - controls.target.z));
    li.append(sw, nm, dist);
    li.addEventListener('click', () => selectStar(i));
    li.addEventListener('dblclick', () => focusStar(i));
    return li;
  }));
  highlightList();
}

function highlightList() {
  for (const li of listEl.children) {
    const i = Number(li.dataset.index);
    li.classList.toggle('selected', i === selected);
    li.classList.toggle('centre', i === centre);
  }
}

let listTimer = null;
function scheduleListRefresh() {
  if (searchEl.value.trim()) return; // search results don't depend on the view
  clearTimeout(listTimer);
  listTimer = setTimeout(renderList, 250);
}

// ---------- Selection / details ----------
const fmt = (n) => `${n.toFixed(3)} pc`;
// Like fmt, but switches to kpc / Mpc for extragalactic distances
function fmtLarge(n) {
  const a = Math.abs(n);
  if (a < 1e5) return fmt(n);
  return a < 1e6 ? `${(n / 1e3).toFixed(2)} kpc` : `${(n / 1e6).toFixed(3)} Mpc`;
}
// Sidebar list distances (pc, kpc above 100 kpc, Mpc above 1 Mpc)
function formatListDistance(d) {
  return d < 1e5 ? d.toFixed(2) : d < 1e6 ? `${(d / 1e3).toFixed(0)} kpc` : `${(d / 1e6).toFixed(1)} Mpc`;
}

function formatGalaxySize(d) {
  if (typeof d.size_arcmin !== 'number' || typeof d.distance_pc !== 'number') return null;
  const kpc = d.distance_pc * Math.tan(THREE.MathUtils.degToRad(d.size_arcmin / 60)) / 1e3;
  const ang = d.size_arcmin >= 60 ? `${+(d.size_arcmin / 60).toFixed(1)}°` : `${d.size_arcmin}′`;
  return `≈ ${kpc >= 10 ? kpc.toFixed(0) : kpc.toFixed(1)} kpc across (${ang} on the sky)`;
}

function formatMass(m) {
  if (typeof m !== 'number') return null;
  const text = m >= 1e6 ? `${+(m / 1e6).toFixed(2)} million` : m.toLocaleString();
  return `${text} M☉`;
}

function formatNebulaSize(d) {
  if (typeof d.radius_pc !== 'number') return null;
  const r = d.radius_pc;
  const text = r >= 10 ? r.toFixed(0) : r >= 1 ? r.toFixed(1) : r.toFixed(2);
  return d.puffs ? `≈ ${text} pc extent (${d.puffs.length} sightline${d.puffs.length > 1 ? 's' : ''})`
    : `${text} pc radius`;
}

function formatDistanceRef(d) {
  if (!d.distance_ref) return null;
  const range = Array.isArray(d.distance_range_pc) ? ` (${d.distance_range_pc[0]}–${d.distance_range_pc[1]} pc)` : '';
  return `${d.distance_ref}${range}`;
}

function updateGalaxyCatalogues(d) {
  const catalogues = document.getElementById('d-catalogues');
  catalogues.replaceChildren();
  for (const [i, catalogue] of (d.catalogues ?? []).entries()) {
    if (i) catalogues.append(document.createTextNode('; '));
    const link = document.createElement('a');
    link.textContent = catalogue.name;
    link.href = catalogue.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    catalogues.append(link);
  }
  document.getElementById('row-catalogues').hidden = !catalogues.childNodes.length;
  const observations = d.hi_observations ?? [];
  for (const [id, value] of [
    ['survey-velocity', observations.map(o =>
      `${o.id}: ${o.radial_velocity_kms} ± ${o.radial_velocity_error_kms} km/s (heliocentric)`).join('; ')],
    ['survey-mass', observations.map(o =>
      `${o.id}: ${(10 ** o.log_hi_mass_msun).toExponential(2)} M☉ (neutral hydrogen only)`).join('; ')],
    ['survey-distance', observations.map(o =>
      `${o.id}: ${fmtLarge(o.distance_pc)} — ${o.distance_ref}`).join('; ')],
    ['crossmatch', observations.map(o => `${o.id}: ${o.crossmatch}`).join('; ')],
    ['counterparts', observations.flatMap(o => o.counterparts.map(c => `${o.id}: ${c}`)).join('; ')],
  ]) {
    document.getElementById(`d-${id}`).textContent = value;
    document.getElementById(`row-${id}`).hidden = !value;
  }
}

function updateFilter(force = false) {
  if (!N) return;
  // Galaxies never anchor the filter (they are exempt from it, and a sphere round one would hide every star)
  const anchorSel = selected >= 0 && kind[selected] !== KIND_GALAXY ? selected : -1;
  const anchor = filterRadius > 0 ? (anchorSel >= 0 ? anchorSel : centre >= 0 ? centre : solIndex) : -1;
  const radiusChanged = starMaterial.uniforms.uFilterRadius.value !== filterRadius;
  if (anchor === filterAnchor && !radiusChanged && !force) return;
  filterAnchor = anchor;
  starMaterial.uniforms.uFilterRadius.value = filterRadius;
  if (anchor >= 0) starPos(anchor, filterCentre);
  else filterCentre.set(0, 0, 0);
  updateNebulaVisibility();
  const status = document.getElementById('distance-status');
  if (filterRadius > 0) {
    let count = 0;
    for (let i = 0; i < N; i++) if (!isHidden(i)) count++;
    status.textContent = `${count.toLocaleString()} shown within ${filterRadius} pc of ${anchor >= 0 ? records[anchor].name : 'Sol'}`;
  } else {
    status.textContent = '';
  }
  const conditions = countConditions(advancedFilter);
  let visible = 0;
  if (conditions) for (let i = 0; i < N; i++) if (!isHidden(i)) visible++;
  document.getElementById('advanced-filter-status').textContent = conditions
    ? `${conditions} advanced condition${conditions === 1 ? '' : 's'} · ${visible.toLocaleString()} objects visible`
    : 'Advanced filters off';
  labelsDirty = true;
  renderList();
}

function selectStar(i) {
  selected = i;
  updateFilter();
  refreshViewFromResults();
  labelsDirty = true;
  selectionRing.visible = i >= 0;
  selectedDrop.set(i);
  highlightList();
  stellarPropertiesRequest++;
  if (i < 0) {
    updateCentreDistance();
    document.getElementById('details').classList.add('hidden');
    return;
  }
  starPos(i, selectionRing.position);
  const li = listEl.querySelector(`li[data-index="${i}"]`);
  if (li) li.scrollIntoView({ block: 'nearest' });

  const d = records[i];
  updateGalaxyCatalogues(d);
  const p = starPos(i);
  document.getElementById('d-name').textContent = d.name;
  document.getElementById('d-class').textContent = d.spectral_class
    + (d.spectral_class_estimated === true ? ' (est.)' : '');
  document.getElementById('d-colour').textContent = d.colour;
  const sw = document.getElementById('d-swatch');
  sw.style.background = sw.style.color = d.colour;
  document.getElementById('d-absmag').textContent = d.abs_mag ?? '—';
  const sov = sovOf[i] >= 0 ? sovereignties[sovOf[i]] : null;
  document.getElementById('row-sovereignty').hidden = !sov;
  if (sov) {
    document.getElementById('d-sovereignty').textContent = sov.name;
    const ss = document.getElementById('d-sov-swatch');
    ss.style.background = ss.style.color = sov.colour;
  }
  for (const [id, value] of [['type', d.type], ['constellation', d.constellation], ['mass', formatMass(d.mass_msun)],
    ['notes', d.notes], ['ids', d.ids], ['size', formatNebulaSize(d) ?? formatGalaxySize(d)],
    ['distref', formatDistanceRef(d)]]) {
    document.getElementById(`d-${id}`).textContent = value ?? '';
    document.getElementById(`row-${id}`).hidden = !value;
  }
  const isNebula = kind[i] === KIND_NEBULA;
  const isGalaxy = kind[i] === KIND_GALAXY;
  document.getElementById('focus-selected').hidden = false;
  updateScaleControls();
  document.getElementById('h-class').textContent = isNebula ? 'Class' : isGalaxy ? 'Morphology' : 'Spectral class';
  document.getElementById('row-absmag').hidden = isNebula || (isGalaxy && typeof d.abs_mag !== 'number');
  document.getElementById('h-absmag').textContent = isGalaxy ? 'Absolute magnitude (V, approx.)' : 'Absolute magnitude';
  updatePlanetRow(i);
  updateMotionDetails();
  updateStellarProperties(i);
  const tag = frame === 'galactic' ? 'gal' : 'eq';
  for (const [k, v] of [['x', p.x], ['y', p.y], ['z', p.z]]) {
    document.getElementById(`d-${k}`).textContent = fmtLarge(v);
    document.getElementById(`h-${k}`).textContent = `${k.toUpperCase()} (${tag})`;
  }
  const g = frame === 'galactic' ? p.clone() : p.clone().applyMatrix3(EQ_TO_GAL);
  const r = g.length();
  document.getElementById('d-galactic').textContent = r > 0
    ? `${((THREE.MathUtils.radToDeg(Math.atan2(g.y, g.x)) + 360) % 360).toFixed(3)}°, `
      + `${THREE.MathUtils.radToDeg(Math.asin(g.z / r)).toFixed(3)}°`
    : '—';
  const sol = p.length();
  document.getElementById('d-dist').textContent = sol < 1e5
    ? `${fmt(sol)} (${(sol * 3.26156).toFixed(2)} ly)`
    : formatDistance(sol);
  updateCentreDistance();
  document.getElementById('details').classList.toggle('hidden', viewFromIndex >= 0 && selected < 0);
}

let stellarPropertiesRequest = 0;

async function updateStellarProperties(i) {
  const request = stellarPropertiesRequest;
  const isStar = kind[i] === 0;
  document.getElementById('row-luminosity').hidden = !isStar;
  document.getElementById('row-stellar-source').hidden = !isStar;
  if (!isStar) return;
  document.getElementById('row-mass').hidden = false;
  const mass = document.getElementById('d-mass');
  const luminosity = document.getElementById('d-luminosity');
  const source = document.getElementById('d-stellar-source');
  mass.textContent = luminosity.textContent = 'Loading...';
  source.textContent = '';
  try {
    const properties = await datasetJson(`/api/star-properties/${encodeURIComponent(records[i].name)}`);
    if (request !== stellarPropertiesRequest) return;
    if (activeDataset && properties.dataset_id !== activeDataset.id) {
      throw new Error('Stellar properties do not match the active dataset. Reload the page.');
    }
    for (const key of ['mass', 'lum']) {
      if (properties[key] !== null && (!Number.isFinite(properties[key]) || properties[key] <= 0)) {
        throw new Error('Invalid stellar properties in the active dataset.');
      }
    }
    const suffix = properties.estimated ? ' (est.)' : '';
    mass.textContent = properties.mass === null ? 'Unavailable' : `${sig(properties.mass)} M☉${suffix}`;
    luminosity.textContent = properties.lum === null ? 'Unavailable' : `${sig(properties.lum)} L☉${suffix}`;
    source.textContent = properties.source || 'No stellar parameters available';
  } catch (err) {
    if (request !== stellarPropertiesRequest) return;
    console.error('Stellar properties loading failed:', err);
    mass.textContent = luminosity.textContent = 'Unavailable';
    source.textContent = `Could not load stellar properties: ${err.message}`;
  }
}

function updateCentreDistance() {
  const readout = document.getElementById('selection-distance');
  if (selected < 0) {
    readout.textContent = '';
    return;
  }
  const centreName = centre >= 0 ? records[centre].name : 'view centre';
  const anchor = centre >= 0 ? starPos(centre) : controls.target;
  const distance = starPos(selected).distanceTo(anchor);
  document.getElementById('d-centre').textContent =
    `${fmtLarge(distance)} (${centreName})`;
  readout.textContent = `${records[selected].name} to ${centreName}: ${formatDistance(distance)}`;
}

function updateCentreInfo() {
  const t = controls.target;
  document.getElementById('centre-info').textContent = viewFromIndex >= 0
    ? `Viewing from: ${records[viewFromIndex].name}`
    : centre >= 0 ? `Rotating around: ${records[centre].name}`
    : `Rotating around: (${t.x.toFixed(2)}, ${t.y.toFixed(2)}, ${t.z.toFixed(2)}) pc`;
  centreDrop.set(centre);
  updateCentreDistance();
  labelsDirty = true;
  highlightList();
  updateFilter();
}

// ---------- Smooth camera moves ----------
let animation = null;
let changingViewPlane = false;

function animateTo(newTarget, newCamPos, onDone, instant = false) {
  animation = {
    start: performance.now() - (instant ? FOCUS_DURATION_MS : 0),
    fromTarget: controls.target.clone(),
    fromCam: camera.position.clone(),
    toTarget: newTarget.clone(),
    toCam: newCamPos.clone(),
    onDone,
  };
}

function stepAnimation(now) {
  if (!animation) return;
  const t = Math.min(1, (now - animation.start) / FOCUS_DURATION_MS);
  const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
  controls.target.lerpVectors(animation.fromTarget, animation.toTarget, e);
  camera.position.lerpVectors(animation.fromCam, animation.toCam, e);
  if (t >= 1) {
    const done = animation.onDone;
    animation = null;
    if (done) done();
  }
}

function afterMove() {
  updateCentreInfo();
  updateCentreDistance();
  scheduleListRefresh();
  persist();
}

function focusStar(i) {
  if (viewFromIndex >= 0) {
    if (kind[i] === 0) setViewFromStar(i);
    else selectStar(i);
    return;
  }
  // Keep the viewing direction, but arrive at a consistent distance from the star.
  const offset = camera.position.clone().sub(controls.target);
  if (offset.lengthSq() === 0) offset.set(0, 0, 1).applyQuaternion(camera.quaternion);
  const galaxyRadius = records[i].size_arcmin && records[i].distance_pc
    ? records[i].distance_pc * Math.tan(THREE.MathUtils.degToRad(records[i].size_arcmin / 60)) / 2
    : 15000;
  offset.setLength(kind[i] === KIND_GALAXY ? Math.max(20000, galaxyRadius * 3) : FOCUS_DISTANCE_PC);
  const p = starPos(i);
  centre = i;
  selectStar(i);
  animateTo(p, p.clone().add(offset), afterMove);
  updateCentreInfo();
}

function updateViewFromVisibility() {
  if (viewFromIndex < 0) return;
  const limit = Number(viewFromMagnitude.value);
  starMaterial.uniforms.uLimitingMagnitude.value = limit;
  viewFromMagnitudeValue.value = limit.toFixed(1);
  let visible = 0;
  for (let i = 0; i < N; i++) {
    const shown = kind[i] === 0 && i !== viewFromIndex
      && viewFromApparentMagnitude[i] <= limit;
    viewFromVisible[i] = shown ? 1 : 0;
    if (shown) visible++;
  }
  viewFromCount.textContent = `${visible.toLocaleString()} catalogue stars meet this limit`;
  updateFilter(true);
  refreshViewFromResults();
}

function refreshViewFromResults() {
  const viewingFromStar = viewFromIndex >= 0;
  renderViewFromResults(viewFromSearch, viewFromResults, viewingFromStar);
  renderViewFromResults(viewTowardSearch, viewTowardResults, viewingFromStar);
}

function renderViewFromResults(input, list, eligibleOnly) {
  const query = input.value.trim().toLowerCase();
  if (query.length < 2) {
    list.replaceChildren();
    return;
  }
  const best = [];
  for (let i = 0; i < N; i++) {
    if (kind[i] !== 0 || isHidden(i) || !namesLower[i].includes(query)) continue;
    const startsWith = namesLower[i].startsWith(query);
    const magnitude = eligibleOnly ? viewFromApparentMagnitude[i] : brightnessFromSol(i);
    const candidate = { index: i, startsWith, magnitude };
    let at = best.findIndex((entry) => Number(startsWith) > Number(entry.startsWith)
      || (startsWith === entry.startsWith && magnitude < entry.magnitude));
    if (at < 0) at = best.length;
    if (at < 12) {
      best.splice(at, 0, candidate);
      if (best.length > 12) best.pop();
    }
  }
  list.replaceChildren(...best.map(({ index, magnitude }) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${records[index].name} · mag ${magnitude.toFixed(2)}`;
    button.title = records[index].name;
    button.addEventListener('click', () => {
      if (list === viewFromResults) setViewFromStar(index);
      else aimViewFromAt(index);
    });
    item.append(button);
    return item;
  }));
}

function aimViewFromAt(i) {
  if (viewFromIndex < 0 || kind[i] !== 0 || isHidden(i)) return;
  const target = starPos(i);
  if (target.distanceToSquared(camera.position) === 0) return;
  camera.lookAt(target);
  controls.target.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()));
  document.getElementById('view-from-direction').textContent = `Looking toward ${records[i].name}`;
  updateCameraInfo();
  labelsDirty = true;
}

function setViewFromStar(i) {
  if (kind[i] !== 0) return;
  const enteringView = viewFromIndex < 0;
  if (enteringView) {
    viewFromState = {
      camera: camera.position.clone(),
      target: controls.target.clone(),
      fov: camera.fov,
      centre,
      controlsEnabled: controls.enabled,
      constellationsOpen: constellations.isOpen,
    };
  }
  animation = null;
  viewFromVisible = new Uint8Array(N);
  viewFromIndex = i;
  selectStar(i);
  const direction = camera.getWorldDirection(new THREE.Vector3());
  camera.position.copy(starPos(i));
  camera.lookAt(camera.position.clone().add(direction));
  controls.target.copy(camera.position).add(direction);
  controls.enabled = false;
  observerMask.fill(0);
  observerMask[i] = 1;
  observerAttr.needsUpdate = true;
  viewFromApparentMagnitude = new Float32Array(N);
  const observer = starPos(i);
  for (let j = 0; j < N; j++) {
    if (kind[j] !== 0 || j === i) continue;
    const dx = pos[3 * j] - observer.x, dy = pos[3 * j + 1] - observer.y, dz = pos[3 * j + 2] - observer.z;
    viewFromApparentMagnitude[j] = appMagAt(absMag[j], Math.hypot(dx, dy, dz));
  }
  starMaterial.uniforms.uViewFromEnabled.value = 1.0;
  document.getElementById('view-from-name').textContent = records[i].name;
  viewFromSearch.value = records[i].name;
  viewFromOptions.hidden = false;
  document.getElementById('standard-controls').hidden = true;
  document.getElementById('view-from-panel').hidden = false;
  document.body.classList.add('view-from-active');
  if (enteringView && compactLayout.matches) setControlsOpen(true);
  viewTowardSearch.value = '';
  document.getElementById('view-from-direction').textContent = 'Looking in the current direction.';
  document.getElementById('orientation-widget').style.display = 'none';
  document.getElementById('frame-select').disabled = true;
  helpers.visible = false;
  centre = i;
  updateViewFromVisibility();
  selectionRing.visible = false;
  updateCentreInfo();
  updateCameraInfo();
  if (enteringView) constellations.open(false);
  labelsDirty = true;
}

function exitViewFrom() {
  if (viewFromIndex < 0) return;
  viewFromIndex = -1;
  viewFromVisible = null;
  viewFromApparentMagnitude = null;
  starMaterial.uniforms.uViewFromEnabled.value = 0.0;
  observerMask.fill(0);
  observerAttr.needsUpdate = true;
  controls.enabled = viewFromState.controlsEnabled;
  camera.position.copy(viewFromState.camera);
  controls.target.copy(viewFromState.target);
  camera.fov = viewFromState.fov;
  camera.updateProjectionMatrix();
  centre = viewFromState.centre;
  const constellationsWereOpen = viewFromState.constellationsOpen;
  viewFromState = null;
  viewFromOptions.hidden = true;
  document.getElementById('standard-controls').hidden = false;
  document.getElementById('view-from-panel').hidden = true;
  document.body.classList.remove('view-from-active');
  if (!constellationsWereOpen) constellations.close();
  document.getElementById('view-from-name').textContent = '';
  viewTowardSearch.value = '';
  viewTowardResults.replaceChildren();
  document.getElementById('view-from-direction').textContent = 'Looking in the current direction.';
  document.getElementById('details').classList.toggle('hidden', selected < 0);
  document.getElementById('orientation-widget').style.display = '';
  document.getElementById('frame-select').disabled = false;
  helpers.visible = document.getElementById('toggle-grid').checked;
  selectionRing.visible = selected >= 0;
  updateFilter(true);
  refreshViewFromResults();
  updateCentreInfo();
  updateCameraInfo();
  labelsDirty = true;
}

viewFromPreset.addEventListener('change', () => {
  if (viewFromPreset.value !== 'custom') viewFromMagnitude.value = viewFromPreset.value;
  if (viewFromIndex >= 0) updateViewFromVisibility();
});
viewFromMagnitude.addEventListener('input', () => {
  viewFromPreset.value = 'custom';
  if (viewFromIndex >= 0) updateViewFromVisibility();
});
document.getElementById('close-view-from').addEventListener('click', exitViewFrom);
let viewFromSearchTimer = null;
for (const [input, list] of [[viewFromSearch, viewFromResults], [viewTowardSearch, viewTowardResults]]) {
  input.addEventListener('input', () => {
    clearTimeout(viewFromSearchTimer);
    viewFromSearchTimer = setTimeout(() => {
      renderViewFromResults(input, list, viewFromIndex >= 0);
    }, 120);
  });
}

const VIEW_DIR = new THREE.Vector3(1, -1.4, 0.9).normalize();

function viewSphere(centrePoint, radius, instant = false) {
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1;
  animateTo(centrePoint, centrePoint.clone().addScaledVector(VIEW_DIR, dist), afterMove, instant);
}

function resetView(instant = false) {
  centre = solIndex;
  const home = solIndex >= 0 ? starPos(solIndex) : new THREE.Vector3();
  viewSphere(home, HOME_DISTANCE_PC * Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) / 1.1, instant);
}

function showAll() {
  centre = -1;
  const bounds = galaxyScale && kindVisible[KIND_GALAXY] ? galaxyBounds : allBounds;
  viewSphere(bounds.center, Math.max(bounds.radius, 1));
}

const returnMilkyWayButton = document.getElementById('return-milky-way');
returnMilkyWayButton.addEventListener('click', () => {
  exitViewFrom();
  for (const id of ['toggle-milky-way', 'toggle-stars']) {
    const toggle = document.getElementById(id);
    if (!toggle.checked) {
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
    }
  }
  selectStar(-1);
  centre = milkyWayIndex;
  const target = starPos(milkyWayIndex);
  const direction = new THREE.Vector3(0, -0.55, 1).normalize();
  if (frame !== 'galactic') direction.applyMatrix3(GAL_TO_EQ);
  const halfField = Math.atan(Math.tan(Math.asin(15000 / 35000)) * 1.1 / Math.min(1, camera.aspect));
  camera.fov = Math.max(camera.fov, THREE.MathUtils.radToDeg(halfField) * 2);
  camera.updateProjectionMatrix();
  animateTo(target, target.clone().addScaledVector(direction, 35000), afterMove);
});

const PLANE_DIRECTIONS = {
  XY: new THREE.Vector3(0, 0, 1),
  XZ: new THREE.Vector3(0, -1, 0),
  YZ: new THREE.Vector3(1, 0, 0),
};
document.querySelectorAll('[data-view-plane]').forEach((button) => {
  button.addEventListener('click', () => {
    const target = controls.target.clone();
    const distance = camera.position.distanceTo(target);
    animation = null;
    changingViewPlane = true;
    const damping = controls.enableDamping;
    // Consume residual orbit/pan motion before setting the axis-aligned view.
    controls.enableDamping = false;
    controls.update();
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(PLANE_DIRECTIONS[button.dataset.viewPlane], distance);
    controls.update();
    controls.enableDamping = damping;
    changingViewPlane = false;
    labelsDirty = true;
    afterMove();
  });
});

// ---------- Pointer / keyboard ----------
let downPos = null;
const activePointers = new Set();
renderer.domElement.addEventListener('pointerdown', (e) => {
  activePointers.add(e.pointerId);
  downPos = activePointers.size === 1 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  viewDrag = viewFromIndex >= 0 && activePointers.size === 1 && e.button === 0
    ? { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY } : null;
});
renderer.domElement.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId);
  downPos = null;
  viewDrag = null;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  activePointers.delete(e.pointerId);
  if (viewDrag?.id === e.pointerId) viewDrag = null;
  if (!downPos || downPos.id !== e.pointerId || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > CLICK_MOVE_TOLERANCE) return; // it was a drag, not a click
  selectStar(pickStar(e.clientX, e.clientY));
});
renderer.domElement.addEventListener('dblclick', (e) => {
  const i = pickStar(e.clientX, e.clientY);
  if (i >= 0) focusStar(i);
});

let hoverEvent = null;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (viewDrag?.id === e.pointerId) {
    const dx = e.clientX - viewDrag.x, dy = e.clientY - viewDrag.y;
    if (Math.hypot(e.clientX - viewDrag.startX, e.clientY - viewDrag.startY) > CLICK_MOVE_TOLERANCE) {
      downPos = null;
    }
    viewDrag.x = e.clientX;
    viewDrag.y = e.clientY;
    camera.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -dx * 0.004));
    camera.rotateX(-dy * 0.004);
    controls.target.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()));
    updateCameraInfo();
    labelsDirty = true;
    return;
  }
  if (downPos && Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > CLICK_MOVE_TOLERANCE) downPos = null;
  if (e.buttons || e.pointerType === 'touch') return;
  if (!hoverEvent) {
    requestAnimationFrame(() => {
      renderer.domElement.style.cursor = pickStar(hoverEvent.clientX, hoverEvent.clientY) >= 0 ? 'pointer' : 'grab';
      hoverEvent = null;
    });
  }
  hoverEvent = e;
});
renderer.domElement.addEventListener('wheel', (e) => {
  if (viewFromIndex < 0) return;
  e.preventDefault();
  camera.fov = THREE.MathUtils.clamp(camera.fov * (e.deltaY > 0 ? 1.08 : 1 / 1.08), 20, 100);
  camera.updateProjectionMatrix();
  labelsDirty = true;
}, { passive: false });

controls.addEventListener('change', () => {
  if (animation || changingViewPlane) return;
  // User panning moves the pivot off the star
  if (centre >= 0 && controls.target.distanceTo(starPos(centre)) > 1e-4) {
    centre = -1;
    updateCentreInfo();
  }
  updateCentreDistance();
});
controls.addEventListener('end', () => {
  scheduleListRefresh();
  persist(1000); // let damping settle before saving the camera
});

document.getElementById('reset-view').addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  exitViewFrom();
  resetView();
});
document.getElementById('show-all').addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  exitViewFrom();
  showAll();
});
const topMenus = [...document.querySelectorAll('#top-menu details')];
const compactLayout = window.matchMedia('(max-width: 1024px)');
const sidebar = document.getElementById('sidebar');
const controlsButton = document.getElementById('toggle-controls');
function setControlsOpen(open) {
  sidebar.classList.toggle('controls-open', open);
  controlsButton.setAttribute('aria-expanded', String(open));
  sidebar.inert = compactLayout.matches && !open;
}
controlsButton.addEventListener('click', () => setControlsOpen(!sidebar.classList.contains('controls-open')));
document.getElementById('close-controls').addEventListener('click', () => {
  setControlsOpen(false);
  controlsButton.focus();
});
compactLayout.addEventListener('change', () => setControlsOpen(false));
setControlsOpen(false);
document.getElementById('focus-selected').addEventListener('click', () => {
  if (selected >= 0) focusStar(selected);
});
document.getElementById('view-from-selected').addEventListener('click', () => {
  if (selected >= 0 && kind[selected] === 0) setViewFromStar(selected);
});
document.addEventListener('pointerdown', (event) => {
  for (const menu of topMenus) if (!menu.contains(event.target)) menu.open = false;
  if (compactLayout.matches && !sidebar.contains(event.target) && !controlsButton.contains(event.target)) setControlsOpen(false);
});
for (const menu of topMenus) {
  menu.addEventListener('toggle', () => {
    if (menu.open) for (const other of topMenus) if (other !== menu) other.open = false;
  });
}

// ---------- About ----------
const aboutDialog = document.getElementById('about-dialog');
const aboutTitle = document.getElementById('about-title');
const aboutContent = aboutDialog.querySelector('.about-content');
for (const link of aboutDialog.querySelectorAll('.about-nav a')) {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const section = aboutDialog.querySelector(link.hash);
    aboutContent.scrollTop += section.getBoundingClientRect().top - aboutContent.getBoundingClientRect().top - 16;
  });
}
let aboutDrag = null;
function positionAbout(left, top) {
  const rect = aboutDialog.getBoundingClientRect();
  aboutDialog.style.margin = '0';
  aboutDialog.style.right = aboutDialog.style.bottom = 'auto';
  aboutDialog.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  aboutDialog.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
}
document.getElementById('open-about').addEventListener('click', () => {
  for (const menu of topMenus) menu.open = false;
  if (!aboutDialog.open) aboutDialog.show();
  const rect = aboutDialog.getBoundingClientRect();
  positionAbout(rect.left, rect.top);
  aboutContent.focus({ preventScroll: true });
});
document.getElementById('close-about').addEventListener('click', () => aboutDialog.close());
aboutDialog.addEventListener('close', () => document.querySelector('#help-menu summary').focus());
aboutTitle.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  const rect = aboutDialog.getBoundingClientRect();
  aboutDrag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
  aboutTitle.setPointerCapture(event.pointerId);
  aboutTitle.classList.add('dragging');
  event.preventDefault();
});
aboutTitle.addEventListener('pointermove', (event) => {
  if (aboutDrag?.id === event.pointerId) positionAbout(event.clientX - aboutDrag.x, event.clientY - aboutDrag.y);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  aboutTitle.addEventListener(type, () => {
    if (!aboutDrag) return;
    const { id } = aboutDrag;
    aboutDrag = null;
    aboutTitle.classList.remove('dragging');
    if (aboutTitle.hasPointerCapture(id)) aboutTitle.releasePointerCapture(id);
  });
}
aboutTitle.addEventListener('dblclick', () => aboutDialog.removeAttribute('style'));
window.addEventListener('resize', () => {
  if (!aboutDialog.open) return;
  const rect = aboutDialog.getBoundingClientRect();
  positionAbout(rect.left, rect.top);
});

// ---------- User guide ----------
const guideDialog = document.getElementById('guide-dialog');
const guideContent = guideDialog.querySelector('.guide-content');
const guideLinks = [...guideDialog.querySelectorAll('.guide-nav a')];
const guideHero = guideDialog.querySelector('.guide-hero');
let guideGeometry = null; // saved { left, top, width?, height? }, applied when the guide first opens
let guideDrag = null;

function positionGuide(left, top) {
  const rect = guideDialog.getBoundingClientRect();
  guideDialog.style.margin = '0';
  guideDialog.style.right = guideDialog.style.bottom = 'auto';
  guideDialog.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  guideDialog.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
}
function keepGuideInView() {
  if (!guideDialog.open) return;
  const rect = guideDialog.getBoundingClientRect();
  positionGuide(rect.left, rect.top);
}
function guideState() {
  const s = guideDialog.style;
  if (!s.left) return guideGeometry;
  const g = { left: parseFloat(s.left), top: parseFloat(s.top) };
  if (s.width && s.height) Object.assign(g, { width: parseFloat(s.width), height: parseFloat(s.height) });
  return g;
}
function openGuide() {
  for (const menu of topMenus) menu.open = false;
  if (!guideDialog.open) {
    guideDialog.show();
    if (guideGeometry && !guideDialog.style.left) {
      const { left, top, width, height } = guideGeometry;
      if (width && height) {
        guideDialog.style.width = `${Math.min(width, window.innerWidth)}px`;
        guideDialog.style.height = `${Math.min(height, window.innerHeight)}px`;
      }
      positionGuide(left, top);
    } else {
      keepGuideInView();
    }
  }
  guideContent.focus({ preventScroll: true });
}
function stopGuideDrag() {
  if (!guideDrag) return;
  const { pointerId } = guideDrag;
  guideDrag = null;
  guideHero.classList.remove('dragging');
  if (guideHero.hasPointerCapture(pointerId)) guideHero.releasePointerCapture(pointerId);
  persist();
}
guideHero.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || guideDrag || e.target.closest('button')) return;
  const rect = guideDialog.getBoundingClientRect();
  guideDrag = { pointerId: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top };
  guideHero.setPointerCapture(e.pointerId);
  guideHero.classList.add('dragging');
  e.preventDefault();
});
guideHero.addEventListener('pointermove', (e) => {
  if (guideDrag && e.pointerId === guideDrag.pointerId) positionGuide(e.clientX - guideDrag.x, e.clientY - guideDrag.y);
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) guideHero.addEventListener(event, stopGuideDrag);
guideHero.addEventListener('dblclick', (e) => { // reset size and centre
  if (e.target.closest('button')) return;
  guideDialog.removeAttribute('style');
  guideGeometry = null;
  persist();
});
window.addEventListener('resize', keepGuideInView);
new ResizeObserver(() => {
  if (guideDialog.open && guideDialog.style.width) persist(); // user resized via the corner grip
}).observe(guideDialog);
function highlightGuideSection() {
  const top = guideContent.getBoundingClientRect().top + 24;
  let current = guideLinks[0];
  for (const link of guideLinks) {
    const section = guideDialog.querySelector(link.hash);
    if (section.getBoundingClientRect().top <= top) current = link;
  }
  if (guideContent.scrollTop + guideContent.clientHeight >= guideContent.scrollHeight - 2) current = guideLinks.at(-1);
  for (const link of guideLinks) link.classList.toggle('active', link === current);
}
document.getElementById('open-guide').addEventListener('click', openGuide);
document.getElementById('guide-close').addEventListener('click', () => guideDialog.close());
guideDialog.addEventListener('close', () => {
  stopGuideDrag();
  if (guideDialog.contains(document.activeElement) || document.activeElement === document.body) {
    document.querySelector('#help-menu summary').focus();
  }
});
for (const link of guideLinks) {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    const section = guideDialog.querySelector(link.hash);
    const top = section.getBoundingClientRect().top - guideContent.getBoundingClientRect().top + guideContent.scrollTop;
    guideContent.scrollTo({ top: top - 8, behavior: 'smooth' }); // scrollIntoView would also scroll the panel itself
  });
}
// overflow: hidden (needed for the resize grip) still allows programmatic scrolling; keep the panel pinned
guideDialog.addEventListener('scroll', () => { guideDialog.scrollTop = 0; guideDialog.scrollLeft = 0; });
guideContent.addEventListener('scroll', highlightGuideSection, { passive: true });
guideDialog.addEventListener('toggle', highlightGuideSection);
window.addEventListener('keydown', (e) => {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (systemExplorer.active) return;
  if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  e.preventDefault();
  openGuide();
});
document.getElementById('close-details').addEventListener('click', () => selectStar(-1));
document.getElementById('toggle-grid').addEventListener('change', (e) => {
  helpers.visible = viewFromIndex < 0 && e.target.checked;
  persist();
});
document.getElementById('toggle-labels').addEventListener('change', (e) => {
  labelLayer.hidden = !e.target.checked;
  labelsDirty = true;
  persist();
});
function bindKindToggle(id, k, uniform) {
  document.getElementById(id).addEventListener('change', (e) => {
    kindVisible[k] = e.target.checked;
    starMaterial.uniforms[uniform].value = e.target.checked ? 1.0 : 0.0;
    visibilityChanged();
  });
}
bindKindToggle('toggle-stars', 0, 'uShowStar');
bindKindToggle('toggle-neutron', KIND_NEUTRON, 'uShowNeutron');
bindKindToggle('toggle-blackhole', KIND_BLACK_HOLE, 'uShowBlackHole');
bindKindToggle('toggle-nebula', KIND_NEBULA, 'uShowNebula');
milkyWayToggle.addEventListener('change', () => persist());
bindKindToggle('toggle-galaxy', KIND_GALAXY, 'uShowGalaxy');
document.getElementById('frame-select').addEventListener('change', (e) => setFrame(e.target.value));

function buildClassFilter() {
  const counts = SPEC_CLASSES.map(() => 0);
  for (let i = 0; i < firstSpecial; i++) counts[specClass[i]]++;
  const row = document.getElementById('class-filter');
  const chips = SPEC_CLASSES.map((name, c) => {
    const b = document.createElement('button');
    b.className = 'class-chip on';
    b.textContent = name;
    b.style.setProperty('--chip', SPEC_COLOURS[c]);
    b.title = `${counts[c].toLocaleString()} ${name === 'Other' ? 'other stars (white dwarfs, carbon, Wolf-Rayet, unclassified)' : `${name}-type stars`}`
      + '\nClick to show/hide · double-click to show only this class';
    b.addEventListener('click', () => setClassVisibility(classVisible.map((v, k) => (k === c ? !v : v))));
    b.addEventListener('dblclick', () => setClassVisibility(classVisible.map((_, k) => k === c)));
    return b;
  });
  const all = document.createElement('button');
  all.className = 'class-chip all';
  all.textContent = 'All';
  all.title = 'Show every spectral class';
  all.addEventListener('click', () => setClassVisibility(classVisible.map(() => true)));
  row.replaceChildren(...chips, all);

  setClassVisibility = (vis) => {
    vis.forEach((v, k) => {
      classVisible[k] = v;
      starMaterial.uniforms.uClassVisible.value[k] = v ? 1.0 : 0.0;
      chips[k].classList.toggle('on', v);
    });
    visibilityChanged();
  };
}

function buildNebulaFilter() {
  const counts = NEB_TYPES.map(() => 0);
  for (let i = firstSpecial; i < N; i++) if (kind[i] === KIND_NEBULA) counts[specClass[i]]++;
  const chips = NEB_TYPES.map((t, c) => {
    const b = document.createElement('button');
    b.className = 'class-chip on';
    b.textContent = t.label;
    b.style.setProperty('--chip', t.colour);
    b.title = `${t.title} (${counts[c]})\nClick to show/hide · double-click to show only this type`;
    b.addEventListener('click', () => setNebTypeVisibility(nebTypeVisible.map((v, k) => (k === c ? !v : v))));
    b.addEventListener('dblclick', () => setNebTypeVisibility(nebTypeVisible.map((_, k) => k === c)));
    return b;
  });
  document.getElementById('nebula-filter').replaceChildren(...chips);

  setNebTypeVisibility = (vis) => {
    vis.forEach((v, k) => {
      nebTypeVisible[k] = v;
      starMaterial.uniforms.uNebTypeVisible.value[k] = v ? 1.0 : 0.0;
      chips[k].classList.toggle('on', v);
    });
    visibilityChanged();
  };
}

// Shared refresh after any show/hide filter changes
function visibilityChanged() {
  if (selected >= 0 && selected !== viewFromIndex && isHidden(selected)) selectStar(-1);
  updateFilter(true);
  labelsDirty = true;
  renderList();
  refreshViewFromResults();
  persist();
}

const specialDialog = document.getElementById('special-objects-dialog');
const specialTitle = document.getElementById('special-objects-title');
const specialOpen = document.getElementById('open-special-objects');
const specialStatus = document.getElementById('special-objects-status');
let specialDrag = null;

function positionSpecialDialog(left, top) {
  const rect = specialDialog.getBoundingClientRect();
  specialDialog.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  specialDialog.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
}

specialOpen.addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  if (!specialDialog.open) specialDialog.show();
  specialOpen.setAttribute('aria-expanded', 'true');
  const rect = specialDialog.getBoundingClientRect();
  positionSpecialDialog(rect.left, rect.top);
  specialDialog.querySelector('input:not(:disabled), button:not(#close-special-objects):not(:disabled)')?.focus();
});
document.getElementById('close-special-objects').addEventListener('click', () => specialDialog.close());
specialDialog.addEventListener('close', () => {
  specialOpen.setAttribute('aria-expanded', 'false');
  document.querySelector('#view-menu summary').focus();
});
specialTitle.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary || specialDrag) return;
  const rect = specialDialog.getBoundingClientRect();
  specialDrag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
  specialTitle.setPointerCapture(event.pointerId);
  specialTitle.classList.add('dragging');
  event.preventDefault();
});
specialTitle.addEventListener('pointermove', (event) => {
  if (specialDrag?.id === event.pointerId) positionSpecialDialog(event.clientX - specialDrag.x, event.clientY - specialDrag.y);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  specialTitle.addEventListener(type, () => {
    if (!specialDrag) return;
    const { id } = specialDrag;
    specialDrag = null;
    specialTitle.classList.remove('dragging');
    if (specialTitle.hasPointerCapture(id)) specialTitle.releasePointerCapture(id);
  });
}
window.addEventListener('resize', () => {
  if (!specialDialog.open) return;
  const rect = specialDialog.getBoundingClientRect();
  positionSpecialDialog(rect.left, rect.top);
});

function buildSpecialObjects() {
  const rows = specialObjects.map((object) => {
    const row = document.createElement('div');
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = object.visible;
    checkbox.disabled = object.index < 0;
    label.append(checkbox, document.createTextNode(` ${object.name}${object.index < 0 ? ' (unavailable)' : ''}`));
    checkbox.addEventListener('change', () => {
      object.visible = checkbox.checked;
      refreshAdvancedMask();
      visibilityChanged();
      specialStatus.textContent = '';
    });
    const explore = document.createElement('button');
    explore.type = 'button';
    explore.textContent = 'Explore';
    explore.setAttribute('aria-label', `Explore ${object.name}`);
    explore.disabled = object.index < 0;
    explore.addEventListener('click', () => {
      if (!object.visible) {
        checkbox.checked = true;
        checkbox.dispatchEvent(new Event('change'));
      }
      const i = object.index;
      if (!kindVisible[kind[i]] || !nebTypeVisible[specClass[i]] || !advancedMask[i]
        || sovState[i] === SOV_HIDDEN || outsideFilter(i)) {
        specialStatus.textContent = `${object.name} is hidden by a display or object filter. Adjust the filters to explore it.`;
        return;
      }
      specialStatus.textContent = '';
      exitViewFrom();
      const offset = camera.position.clone().sub(controls.target);
      if (offset.lengthSq() === 0) offset.set(0, 0, 1).applyQuaternion(camera.quaternion);
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const limitingHalfFov = Math.atan(Math.tan(halfFov) * Math.min(1, camera.aspect));
      offset.setLength(Math.max(FOCUS_DISTANCE_PC, records[i].radius_pc / Math.sin(limitingHalfFov) * 1.1));
      const target = starPos(i);
      if (galaxyScale) centre = solIndex;
      animateTo(target, target.clone().add(offset), () => {
        centre = i;
        if (!isHidden(i)) selectStar(i);
        afterMove();
      });
    });
    row.append(label, explore);
    return row;
  });
  document.getElementById('special-objects-list').replaceChildren(...rows);
}
document.getElementById('colour-mode').addEventListener('change', (e) => {
  colourMode = e.target.value;
  pendingColourMode = null;
  applyColourState();
});
document.getElementById('toggle-unclaimed').addEventListener('change', (e) => {
  showUnclaimed = e.target.checked;
  applyColourState();
});
document.getElementById('toggle-confirmed').addEventListener('change', (e) => {
  confirmedOnly = e.target.checked;
  applyColourState();
});

// Recompute per-star colour / visibility after the colour mode or a legend toggle changes
function applyColourState() {
  if (!N) return;
  const sovMode = colourMode === 'sovereignty';
  const planetMode = colourMode === 'planets' && planetCat !== null;
  for (let i = 0; i < N; i++) {
    if (planetMode) {
      const c = planetCat[i];
      sovState[i] = c < 0 ? SOV_NORMAL
        : (!planetVisible[c] || (confirmedOnly && !(planetFlags[i] & PF_CONFIRMED))) ? SOV_HIDDEN
          : c === PLANET_HABITABLE ? SOV_MEMBER : SOV_NORMAL;
      continue;
    }
    const s = sovOf[i];
    sovState[i] = !sovMode ? SOV_NORMAL
      : s < 0 ? (showUnclaimed ? SOV_NORMAL : SOV_HIDDEN)
        : (sovVisible[s] ? SOV_MEMBER : SOV_HIDDEN);
  }
  sovStateAttr.needsUpdate = true;
  colourAttr.array.set(sovMode ? sovColours : planetMode ? planetColours : naturalColours);
  colourAttr.needsUpdate = true;
  document.getElementById('sovereignty-legend').hidden = !sovMode;
  document.getElementById('planet-legend').hidden = !planetMode;
  if (selected >= 0 && isHidden(selected)) selectStar(-1);
  updateFilter(true);
  labelsDirty = true;
  renderList();
  persist();
}

function renderSovereigntyLegend() {
  const list = document.getElementById('sovereignty-list');
  list.replaceChildren(...sovereignties.map((s, k) => {
    const li = document.createElement('li');
    li.title = `${s.notes ? `${s.notes}\n` : ''}Click to fit the view to this sovereignty`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = sovVisible[k];
    cb.title = 'Show / hide this sovereignty';
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      sovVisible[k] = cb.checked;
      li.classList.toggle('off', !cb.checked);
      applyColourState();
    });
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = sw.style.color = s.colour;
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.textContent = s.name;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = sovCount[k];
    li.append(cb, sw, nm, count);
    li.addEventListener('click', () => fitSovereignty(k));
    return li;
  }));
}

function fitSovereignty(k) {
  const members = [];
  for (let i = 0; i < N; i++) if (sovOf[i] === k) members.push(i);
  if (!members.length) return;
  if (members.length === 1) { focusStar(members[0]); return; }
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  for (const i of members) box.expandByPoint(starPos(i, p));
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  centre = -1;
  viewSphere(sphere.center, Math.max(sphere.radius, 0.5));
}
let distanceTimer = null;
document.getElementById('distance-filter').addEventListener('input', (e) => {
  clearTimeout(distanceTimer);
  distanceTimer = setTimeout(() => {
    const r = parseFloat(e.target.value);
    filterRadius = Number.isFinite(r) && r > 0 ? r : 0;
    updateFilter();
    refreshViewFromResults();
    persist();
  }, 200);
});
let searchTimer = null;
searchEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderList, 120);
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (systemExplorer.active) {
    if (!systemPanel.classList.contains('hidden')) hideSystem();
    else systemExplorer.close();
    return;
  }
  const shapeDialog = document.getElementById('shape-dialog');
  if (shapeDialog.open && shapeDialog.contains(document.activeElement)) { e.preventDefault(); shapeDialog.close(); return; }
  if (aboutDialog.open && aboutDialog.contains(document.activeElement)) { e.preventDefault(); aboutDialog.close(); return; }
  if (guideDialog.open && guideDialog.contains(document.activeElement)) { e.preventDefault(); guideDialog.close(); return; }
  const filterDialog = document.getElementById('filter-dialog');
  if (filterDialog.open) { filterDialog.close(); return; }
  const specialDialog = document.getElementById('special-objects-dialog');
  if (specialDialog.open) { e.preventDefault(); specialDialog.close(); return; }
  if (subspaceDialog.open) { e.preventDefault(); subspaceDialog.close(); return; }
  if (motionDialog.open) { e.preventDefault(); motionDialog.close(); return; }
  const constellationDialog = document.getElementById('constellation-dialog');
  if (constellationDialog.open) { e.preventDefault(); constellationDialog.close(); return; }
  if (shapeDialog.open) { e.preventDefault(); shapeDialog.close(); return; }
  const openMenu = topMenus.find((menu) => menu.open);
  if (openMenu) { openMenu.open = false; return; }
  if (compactLayout.matches && sidebar.classList.contains('controls-open')) {
    setControlsOpen(false);
    controlsButton.focus();
    return;
  }
  if (!starPanel.classList.contains('hidden') && starPanel.contains(document.activeElement)) {
    if (document.activeElement === searchEl && searchEl.value) { // first Escape clears the search
      e.preventDefault();
      searchEl.value = '';
      renderList();
      return;
    }
    setStarPanelOpen(false);
    document.querySelector('#view-menu summary').focus();
    return;
  }
  if (guideDialog.open) { guideDialog.close(); return; }
  if (aboutDialog.open) { e.preventDefault(); aboutDialog.close(); return; }
  selectStar(-1);
  hideSystem();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelsDirty = true;
});

// ---------- Load data & start ----------
async function init() {
  updateLoading('Preparing catalogue...', 'Server processing.');
  document.getElementById('centre-info').textContent = 'Loading stars…';
  const prefs = sharedView ? sharedView.settings : loadPrefs();
  const savedRadius = Number(prefs.loadRadiusPc);
  const loadRadiusPc = [1000, 2000, 5000].includes(savedRadius) ? savedRadius : 1000;
  const loadSource = ['both', 'hyg', 'gaia'].includes(prefs.loadSource)
    ? prefs.loadSource : 'hyg';
  document.getElementById('load-distance').value = String(loadRadiusPc);
  loadSourceSelect.value = loadSource;
  loadedRadiusPc = loadRadiusPc;
  loadedSource = loadSource;
  const catalogueQuery = new URLSearchParams({ max_distance_pc: String(loadRadiusPc), source: loadSource, compact: '1' });
  const [responses, sovResponse] = await Promise.all([
    Promise.all([fetch(`/api/stars?${catalogueQuery}`), ...OVERLAYS.map((o) => fetch(o.url))]),
    fetch('/api/sovereignties').catch((err) => ({ ok: false, status: err.message })),
  ]);
  const res = responses[0];
  if (!res.ok) {
    const error = (await res.json().catch(() => null))?.error;
    throw new Error(error ?? `Failed to load stars (${res.status})`);
  }
  const db = await readCatalogue(res);
  updateLoading('Loading object overlays...', 'Reading nebulae, galaxies and other objects.');
  await yieldLoading();
  catalogueFingerprint = db.catalogue_fingerprint;
  catalogueDatasetId = db.dataset_id;
  records = db.stars.slice();
  const actualLoadRadius = db.load_radius_pc ?? loadRadiusPc;
  document.getElementById('load-distance').value = String(actualLoadRadius);
  loadedRadiusPc = actualLoadRadius;
  document.getElementById('load-distance-help').textContent = db.gaia_nearby_available
    ? 'Selections are saved. Gaia includes matched HYG stars and quality-filtered additions.'
    : db.gaia_available
      ? 'This database has no nearby Gaia additions. Run the nearby Gaia import to add them.'
      : 'This database has no Gaia additions. Import the Gaia DR3 extension to load them.';
  systemStarCount = Number.isInteger(db.system_star_count) ? db.system_star_count : db.stars.length;
  if (systemStarCount < 0 || systemStarCount > db.stars.length) {
    throw new Error('Star catalogue has an invalid planetary-system boundary.');
  }
  const kinds = [];
  const counts = [];
  for (let k = 0; k < OVERLAYS.length; k++) {
    const r = responses[k + 1];
    const list = r.ok ? (await r.json())[OVERLAYS[k].key ?? 'stars'] : [];
    if (!r.ok) console.warn(`${OVERLAYS[k].label} unavailable (${r.status})`);
    for (const s of list) { records.push(s); kinds.push(OVERLAYS[k].kind); }
    counts.push(`${list.length} ${OVERLAYS[k].label}`);
  }

  const galacticCentre = records.find((r) => r.name === 'Sagittarius A*');
  if (galacticCentre) {
    milkyWay.setCentre(new THREE.Vector3(galacticCentre.x, galacticCentre.y, galacticCentre.z).applyMatrix3(EQ_TO_GAL));
  }
  const homeCentre = galacticCentre || new THREE.Vector3(8178, 0, 0).applyMatrix3(GAL_TO_EQ);
  milkyWayIndex = records.length;
  records.push({ name: 'Milky Way', x: homeCentre.x, y: homeCentre.y, z: homeCentre.z,
    colour: '#ffd9a0', spectral_class: 'Barred spiral', galaxy_type: 'spiral',
    type: 'Home galaxy', abs_mag: -20.9, notes: 'Our galaxy; symbol replaces the detailed disk at extragalactic scales.' });
  kinds.push(KIND_GALAXY);
  N = records.length;
  updateLoading('Processing stars...', `0 of ${N.toLocaleString()} catalogue objects`, 0, N);
  await yieldLoading();
  firstSpecial = db.stars.length;
  pos = new Float32Array(3 * N);
  absMag = new Float32Array(N);
  isNamed = new Uint8Array(N);
  kind = new Uint8Array(N);
  advancedMask = new Uint8Array(N).fill(1);
  specClass = new Uint8Array(N);
  labelWidth = new Float32Array(N);
  scrX = new Float32Array(N);
  scrY = new Float32Array(N);
  scrKey = new Float32Array(N);
  scrBin = new Int16Array(N);
  namesLower = new Array(N);
  const v = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const s = records[i];
    v.set(s.x, s.y, s.z).applyMatrix3(EQ_TO_GAL);
    pos[3 * i] = v.x;
    pos[3 * i + 1] = v.y;
    pos[3 * i + 2] = v.z;
    absMag[i] = typeof s.abs_mag === 'number' ? s.abs_mag : DEFAULT_ABS_MAG;
    isNamed[i] = CATALOGUE_ID.test(s.name) ? 0 : 1;
    kind[i] = i >= firstSpecial ? kinds[i - firstSpecial] : 0;
    specClass[i] = mainSpectralClass(s.spectral_class);
    if (kind[i] === KIND_NEBULA) {
      specClass[i] = Math.max(0, NEB_TYPES.findIndex((t) => t.key === s.nebula_type));
      absMag[i] = NEB_LABEL_MAG[s.source] ?? NEB_LABEL_MAG_DEFAULT;
    } else if (kind[i] === KIND_GALAXY) {
      specClass[i] = 0;
      if (typeof s.abs_mag !== 'number') absMag[i] = GALAXY_DEFAULT_ABS_MAG;
    }
    namesLower[i] = (kind[i] === KIND_GALAXY && s.ids ? `${s.name} ${s.ids}` : s.name).toLowerCase();
    if (solIndex < 0 && s.x === 0 && s.y === 0 && s.z === 0) solIndex = i;
    if ((i + 1) % 25000 === 0) {
      updateLoading('Processing stars...', `${(i + 1).toLocaleString()} of ${N.toLocaleString()} catalogue objects`, i + 1, N);
      await yieldLoading();
    }
  }
  for (const object of specialObjects) {
    object.index = records.findIndex((record, i) => kind[i] === object.kind && record.name === object.name);
  }
  buildSpecialObjects();
  updateLoading('Processing stars...', `${N.toLocaleString()} of ${N.toLocaleString()} catalogue objects`, N, N);
  await yieldLoading();
  updateLoading('Loading catalogue groups...', 'Applying sovereignty data.');
  await loadSovereignties(sovResponse);
  updateLoading('Building starfield...', 'Preparing star graphics.');
  await yieldLoading();
  buildClassFilter();
  buildNebulaFilter();
  buildPoints();
  updateLoading('Building starfield...', 'Preparing nebula graphics.');
  await yieldLoading();
  buildNebulae();
  filterBuilder = createFilterBuilder({
    records, firstSpecial, solIndex, sovereignties, spectralClasses: SPEC_CLASSES,
    planetCategories: PLANET_CATS, onApply: applyAdvancedFilter,
  });
  computeBounds();
  updateLoading('Restoring view...', 'Applying saved camera and display settings.');
  await yieldLoading();
  const starCount = `${db.stars.length.toLocaleString()} stars`;
  const gaiaCount = db.gaia_star_count > 0 ? `${db.gaia_star_count.toLocaleString()} Gaia DR3 additions` : null;
  document.getElementById('star-count').textContent =
    [starCount, gaiaCount, ...counts].filter(Boolean).join(' · ');

  resetView(true);
  stepAnimation(performance.now());
  restorePrefs(sharedView ? { ...sharedView.settings, camera: sharedView.camera } : loadPrefs());
  if (sharedView) {
    camera.fov = sharedView.camera.fov;
    camera.updateProjectionMatrix();
    lastStarCentre = records.findIndex((r, i) => kind[i] === 0 && r.name === sharedView.lastStarCentre);
    updateGalaxyScale(true);
  }
  if (actualLoadRadius !== loadRadiusPc) {
    savePrefs(savedState, 0);
    flushPrefs();
  }
  renderList();
  refreshViewFromResults();
  starfieldReady = true;
  if (pendingFilterText || pendingColourMode) {
    updateLoading('Loading planetary systems...', 'Waiting for data needed by your saved view.');
  }
  document.getElementById('share-view').disabled = false;
  motionOpen.disabled = false;
  constellations.initialize(records, firstSpecial);
  if (sharedView) {
    await loadDataset();
    await restoreSharedLocation();
  } else loadDataset();
  // Saved state that needs the planets dataset keeps the overlay up until loadDataset settles
  if (!pendingFilterText && !pendingColourMode) finishLoading();
}

// ---------- Loading overlay ----------
const loadingOverlay = document.getElementById('loading-overlay');
const loadingStage = document.getElementById('loading-stage');
const loadingDetail = document.getElementById('loading-detail');
const loadingProgress = document.getElementById('loading-progress');
let loadingFinishing = false;

function updateLoading(stage, detail, value, total) {
  if (loadingFinishing || loadingOverlay.classList.contains('fade-out')) return;
  loadingStage.textContent = stage;
  loadingDetail.textContent = detail;
  if (Number.isFinite(total) && total > 0) {
    loadingProgress.max = total;
    loadingProgress.value = value;
  } else {
    loadingProgress.removeAttribute('value');
  }
}

function yieldLoading() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

async function readCatalogue(response) {
  // Fetch streams are decoded by the browser; compressed Content-Length is not their total.
  const encoding = response.headers.get('content-encoding');
  const length = Number(response.headers.get('content-length'));
  const total = !encoding || encoding === 'identity' ? length : 0;
  updateLoading('Downloading stars...', 'Receiving catalogue data.', 0, total);
  const chunks = [];
  let received = 0;
  let lastUpdate = 0;
  const reader = response.body?.getReader();
  let text;
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        if (performance.now() - lastUpdate >= 100) {
          const size = (received / (1024 * 1024)).toFixed(1);
          const detail = total > 0
            ? `${size} of ${(total / (1024 * 1024)).toFixed(1)} MiB (${Math.min(100, Math.floor(100 * received / total))}%)`
            : `${size} MiB received (decoded data; total size unknown)`;
          updateLoading('Downloading stars...', detail, received, total);
          lastUpdate = performance.now();
          await yieldLoading();
        }
      }
    } finally {
      reader.releaseLock();
    }
    updateLoading('Reading star catalogue...', 'Decoding catalogue JSON.');
    await yieldLoading();
    text = await new Blob(chunks).text();
    chunks.length = 0;
  } else {
    text = await response.text();
  }
  updateLoading('Reading star catalogue...', 'Decoding catalogue JSON.');
  await yieldLoading();
  return JSON.parse(text);
}

// Fades out the start-up overlay once the saved view has been fully applied; safe to call repeatedly
function finishLoading() {
  if (loadingFinishing || loadingOverlay.classList.contains('fade-out')) return;
  updateLoading('Rendering starfield...', 'Preparing the first frame of your view.');
  loadingFinishing = true;
}

// ---------- Opt-in measured stellar motion ----------
motionOpen.addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  if (!motionDialog.open) motionDialog.show();
  motionOpen.setAttribute('aria-expanded', 'true');
  motionToggle.focus();
});
document.getElementById('close-motion').addEventListener('click', () => motionDialog.close());
motionDialog.addEventListener('close', () => {
  motionOpen.setAttribute('aria-expanded', 'false');
  motionOpen.focus();
});

function loadedNamesCrc() {
  let crc = 0xffffffff;
  const encoder = new TextEncoder();
  for (let i = 0; i < firstSpecial; i++) {
    for (const byte of encoder.encode(`${i ? '\n' : ''}${records[i].name}`)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function loadMotion() {
  if (motionData) return;
  if (motionLoading) return motionLoading;
  motionLoading = (async () => {
    document.getElementById('motion-status').textContent = 'Downloading and checking measured velocities...';
    const query = new URLSearchParams({ max_distance_pc: String(loadedRadiusPc), source: loadedSource });
    const data = await datasetJson(`/api/stellar-motion?${query}`);
    motionData = validateMotion(data, firstSpecial, catalogueDatasetId, loadedNamesCrc());
    motionBase = new Float64Array(3 * firstSpecial);
    for (let i = 0; i < firstSpecial; i++) {
      const r = records[i];
      motionBase.set([r.x, r.y, r.z], 3 * i);
      motionKnownAttr.array[i] = motionData.measurements[i]?.[3] ? 1 : 0;
    }
    motionKnownAttr.needsUpdate = true;
    document.getElementById('motion-status').textContent =
      `${data.complete.toLocaleString()} complete 3D velocities; ${data.partial.toLocaleString()} tangential only; `
      + `${(firstSpecial - data.complete - data.partial).toLocaleString()} unavailable (loaded sample).`;
  })();
  try { await motionLoading; }
  finally { motionLoading = null; }
}

function updateMotionDetails() {
  const row = document.getElementById('row-motion');
  row.hidden = !motionEnabled || selected < 0 || kind[selected] !== 0;
  if (row.hidden) return;
  const measurement = motionData.measurements[selected];
  document.getElementById('d-motion').textContent = motionDescription(
    measurement, motionYears, motionPartial.checked, measurement ? motionData.sources[measurement[7]] : '');
}

function applyMotion(enabled, years = motionYears) {
  if (!Number.isFinite(years) || Math.abs(years) > MOTION_LIMIT_YEARS) {
    throw new Error('Choose an offset within 10,000 years of J2000.');
  }
  if (animation) stepAnimation(animation.start + FOCUS_DURATION_MS);
  const previous = centre >= 0 ? starPos(centre) : null;
  const returnCentre = viewFromState?.centre;
  const previousReturn = returnCentre >= 0 ? starPos(returnCentre) : null;
  motionEnabled = enabled;
  motionYears = years;
  motionToggle.checked = enabled;
  applyMotionPositions(records, motionBase, motionData.measurements, years, enabled, motionPartial.checked);
  const vector = new THREE.Vector3();
  for (let i = 0; i < firstSpecial; i++) {
    const r = records[i], j = 3 * i;
    vector.set(r.x, r.y, r.z);
    if (frame === 'galactic') vector.applyMatrix3(EQ_TO_GAL);
    vector.toArray(pos, j);
  }
  positionAttr.needsUpdate = true;
  starMaterial.uniforms.uMotionEnabled.value = enabled ? 1 : 0;
  if (previousReturn) {
    const delta = starPos(returnCentre).sub(previousReturn);
    viewFromState.camera.add(delta);
    viewFromState.target.add(delta);
  }
  if (viewFromIndex >= 0) {
    const priorSelection = selected;
    setViewFromStar(viewFromIndex);
    selectStar(priorSelection);
    if (selected === viewFromIndex) selectionRing.visible = false;
  } else if (previous) {
    const delta = starPos(centre).sub(previous);
    camera.position.add(delta);
    controls.target.add(delta);
    controls.update();
  }
  if (selected >= 0) starPos(selected, selectionRing.position);
  selectedDrop.set(selected);
  centreDrop.set(centre);
  computeBounds();
  refreshAdvancedMask();
  updateFilter(true);
  if (selected >= 0 && selected !== viewFromIndex && isHidden(selected)) selectStar(-1);
  refreshViewFromResults();
  updateCentreInfo();
  if (selected >= 0) {
    const p = starPos(selected);
    for (const [k, v] of [['x', p.x], ['y', p.y], ['z', p.z]]) document.getElementById(`d-${k}`).textContent = fmtLarge(v);
    document.getElementById('d-dist').textContent = formatDistance(p.length());
    const gal = frame === 'galactic' ? p : p.applyMatrix3(EQ_TO_GAL);
    document.getElementById('d-galactic').textContent = gal.length() > 0
      ? `${((THREE.MathUtils.radToDeg(Math.atan2(gal.y, gal.x)) + 360) % 360).toFixed(3)}°, ${THREE.MathUtils.radToDeg(Math.asin(gal.z / gal.length())).toFixed(3)}°`
      : '—';
  }
  updateMotionDetails();
  labelsDirty = true;
  document.getElementById('motion-controls').disabled = !enabled;
  motionSlider.value = motionOffset.value = String(years);
  document.getElementById('motion-epoch').value = `Epoch ${(2000 + years).toFixed(1)} (${years >= 0 ? '+' : ''}${years.toLocaleString()} yr from J2000)`;
  const banner = document.getElementById('motion-banner');
  banner.hidden = !enabled;
  banner.textContent = `Stellar motion: J2000 ${years >= 0 ? '+' : ''}${years.toLocaleString()} yr | ${motionPartial.checked ? 'Includes incomplete estimates' : 'Measured 3D velocities only'} | Hollow grey = incomplete data`;
}

async function enableMotion(enabled) {
  motionError.textContent = '';
  motionToggle.disabled = true;
  try {
    if (enabled) await loadMotion();
    if (motionData) applyMotion(enabled);
    return true;
  } catch (err) {
    console.error('Stellar motion failed:', err);
    motionToggle.checked = motionEnabled;
    document.getElementById('motion-status').textContent = 'Stellar motion unavailable.';
    motionError.textContent = err.message;
    return false;
  } finally { motionToggle.disabled = false; }
}
motionToggle.addEventListener('change', () => enableMotion(motionToggle.checked));
function applyMotionOffset() {
  if (!motionEnabled) return;
  const value = Number(motionOffset.value);
  if (!motionOffset.value || !motionOffset.checkValidity()) { motionOffset.reportValidity(); return; }
  motionError.textContent = '';
  applyMotion(true, value);
}
motionOffset.addEventListener('change', applyMotionOffset);
let motionFrame = null;
motionSlider.addEventListener('input', () => {
  motionOffset.value = motionSlider.value;
  if (motionFrame !== null) return;
  motionFrame = requestAnimationFrame(() => { motionFrame = null; applyMotionOffset(); });
});
motionPartial.addEventListener('change', () => applyMotion(motionEnabled));
document.getElementById('motion-reset').addEventListener('click', () => applyMotion(motionEnabled, 0));

// ---------- Saved settings (localStorage) ----------
let sharedView = null;
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(window.location.hash.slice(1)).has('view')) window.location.reload();
});
try {
  sharedView = sharedViewFromHash(window.location.hash);
} catch (err) {
  console.error('Could not read shared view:', err);
  showShareMessage(`Could not open shared view: ${err.message}`);
}

function showShareMessage(message, url = '') {
  const dialog = document.getElementById('share-dialog');
  document.getElementById('share-message').textContent = message;
  document.getElementById('share-url').value = url;
  document.getElementById('copy-share-url').disabled = !url;
  dialog.inert = false;
  if (!dialog.open) dialog.showModal();
}

function shareCurrentView() {
  try {
    const state = savedState();
    state.loadSource = loadedSource;
    state.loadRadiusPc = loadedRadiusPc;
    const mapCamera = viewFromState ? {
      position: viewFromState.camera.toArray(), target: viewFromState.target.toArray(),
      centre: viewFromState.centre >= 0 ? records[viewFromState.centre].name : null,
      fov: viewFromState.fov,
    } : { ...state.camera, fov: camera.fov };
    const view = {
      version: 1, settings: state, camera: mapCamera,
      selected: selected >= 0 ? records[selected].name : null,
      lastStarCentre: lastStarCentre >= 0 ? records[lastStarCentre].name : null,
    };
    if (motionEnabled) {
      view.camera = { position: camera.position.toArray(), target: controls.target.toArray(),
        centre: centre >= 0 ? records[centre].name : null, fov: camera.fov };
      if (viewFromState) view.camera = mapCamera;
      view.motion = { years: motionYears, partial: motionPartial.checked };
    }
    if (viewFromIndex >= 0) view.observer = {
      name: records[viewFromIndex].name, direction: camera.getWorldDirection(new THREE.Vector3()).toArray(),
      magnitude: Number(viewFromMagnitude.value), fov: camera.fov,
    };
    if (systemExplorer.active) {
      view.system = { ...systemExplorer.snapshot(), dataset: activeDataset.id };
    }
    const constellationState = constellations.snapshot();
    if (constellationState) view.constellations = constellationState;
    const url = sharedViewUrl(window.location.href, view);
    showShareMessage('Copy this link to reopen the view. Anyone with the link can read its location and filter settings.', url);
    document.getElementById('share-url').select();
  } catch (err) {
    console.error('Could not share view:', err);
    showShareMessage(`Could not share view: ${err.message}`);
  }
}
document.getElementById('share-view').addEventListener('click', shareCurrentView);
document.getElementById('share-system-view').addEventListener('click', shareCurrentView);
document.getElementById('close-share').addEventListener('click', () => document.getElementById('share-dialog').close());
document.getElementById('share-dialog').addEventListener('keydown', event => event.stopPropagation());
document.getElementById('copy-share-url').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById('share-url').value);
    document.getElementById('share-message').textContent = 'Link copied.';
  } catch (err) {
    console.warn('Clipboard copy unavailable:', err);
    document.getElementById('share-message').textContent = 'Clipboard unavailable. Select the link and copy it manually.';
    document.getElementById('share-url').select();
  }
});

async function restoreSharedLocation() {
  try {
    if (sharedView.motion) {
      motionPartial.checked = sharedView.motion.partial;
      motionYears = sharedView.motion.years;
      if (!await enableMotion(true)) throw new Error(motionError.textContent);
      camera.position.fromArray(sharedView.camera.position);
      controls.target.fromArray(sharedView.camera.target);
      controls.update();
      centre = records.findIndex(r => r.name === sharedView.camera.centre);
      if (centre >= 0 && starPos(centre).distanceTo(controls.target) > 1e-3) centre = -1;
      updateCentreInfo();
    }
    parseFilter(sharedView.settings.filter, filterLookups());
    const find = name => {
      const index = records.findIndex(r => r.name === name);
      if (index < 0) throw new Error(`Object not available in this catalogue: ${name}`);
      return index;
    };
    if (sharedView.camera.centre) find(sharedView.camera.centre);
    if (sharedView.lastStarCentre && kind[find(sharedView.lastStarCentre)] !== 0) {
      throw new Error('Shared previous star centre is not a star');
    }
    if (sharedView.observer) {
      const observer = sharedView.observer;
      const index = find(observer.name);
      if (kind[index] !== 0) throw new Error('Shared observer is not a star');
      viewFromMagnitude.value = String(observer.magnitude);
      viewFromPreset.value = 'custom';
      setViewFromStar(index);
      const direction = new THREE.Vector3(...observer.direction).normalize();
      controls.target.copy(camera.position).add(direction);
      camera.lookAt(controls.target);
      camera.fov = observer.fov;
      camera.updateProjectionMatrix();
    }
    selectStar(sharedView.selected ? find(sharedView.selected) : -1);
    if (viewFromIndex >= 0 && selected === viewFromIndex) selectionRing.visible = false;
    if (sharedView.system) {
      const system = sharedView.system;
      if (!activeDataset || datasetLoading) throw new Error('Planetary dataset is unavailable');
      if (system.dataset !== activeDataset.id) throw new Error('The shared planetary dataset is not active on this server');
      const index = find(system.name);
      if (index >= systemStarCount || !planetCount[index]) throw new Error('Shared system has no available planets');
      selectStar(index);
      await exploreSystem(index, system);
    }
    if (sharedView.constellations) constellations.restore(sharedView.constellations);
  } catch (err) {
    console.error('Could not restore shared location:', err);
    showShareMessage(`Shared view could not be fully opened: ${err.message}`);
  }
}

const SAVED_TOGGLES = ['toggle-grid', 'toggle-labels', 'toggle-stars', 'toggle-neutron', 'toggle-blackhole',
  'toggle-nebula', 'toggle-milky-way', 'toggle-galaxy', 'toggle-unclaimed', 'toggle-confirmed'];
let restoring = false;

function filterLookups() {
  return { records, starCount: firstSpecial, sovereignties, spectralClasses: SPEC_CLASSES, planetCategories: PLANET_CATS };
}

function savedState() {
  const panel = starPanel.style.left ? { left: parseFloat(starPanel.style.left), top: parseFloat(starPanel.style.top) } : null;
  const cameraState = { target: controls.target.toArray(), position: camera.position.toArray(),
    centre: centre >= 0 ? records[centre].name : null };
  // Ordinary preferences reopen at J2000; only an explicit shared link activates motion.
  if (motionEnabled && centre >= 0 && centre < firstSpecial) {
    const r = records[centre], j = 3 * centre;
    const delta = new THREE.Vector3(r.x - motionBase[j], r.y - motionBase[j + 1], r.z - motionBase[j + 2]);
    if (frame === 'galactic') delta.applyMatrix3(EQ_TO_GAL);
    cameraState.position = camera.position.clone().sub(delta).toArray();
    cameraState.target = controls.target.clone().sub(delta).toArray();
  }
  return {
    frame,
    colourMode: pendingColourMode ?? colourMode,
    toggles: Object.fromEntries(SAVED_TOGGLES.map((id) => [id, document.getElementById(id).checked])),
    spectralClasses: [...classVisible],
    nebulaTypes: [...nebTypeVisible],
    planetCategories: [...planetVisible],
    hiddenSovereignties: sovereignties.filter((_, k) => !sovVisible[k]).map((s) => s.name),
    hiddenSpecialObjects: specialObjects.filter((object) => !object.visible).map((object) => object.name),
    distance: document.getElementById('distance-filter').value,
    loadRadiusPc: Number(document.getElementById('load-distance').value),
    loadSource: loadSourceSelect.value,
    filter: pendingFilterText ?? serializeFilter(advancedFilter, filterGalaxies, filterLookups()),
    camera: cameraState,
    starPanel: { open: !starPanel.classList.contains('hidden'), ...panel },
    guide: guideState(),
    subspace: subspace.settings,
    shapes: shapeEditor.shapes,
  };
}

function persist(delay) {
  if (restoring || !N) return;
  savePrefs(savedState, delay);
}

const isBoolArray = (value, length) => Array.isArray(value) && value.length === length
  && value.every((v) => typeof v === 'boolean');
const isVector = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function applyPendingFilter() {
  if (!pendingFilterText) return;
  try {
    const { tree, includeGalaxies } = parseFilter(pendingFilterText, filterLookups());
    applyAdvancedFilter(tree, includeGalaxies);
    filterBuilder.setApplied(tree, includeGalaxies);
  } catch (err) {
    // Filters with planet conditions wait for dataset data; anything else is invalid and dropped
    if (planetCat) {
      console.warn('Saved filter could not be restored:', err.message);
      pendingFilterText = null;
      persist();
    }
  }
}

// Each part is validated separately so one stale or corrupt value can't block the rest
function restorePrefs(prefs) {
  restoring = true;
  try {
    if (prefs.shapes !== undefined) shapeEditor.restore(prefs.shapes);
    if (prefs.subspace) {
      try {
        subspace.configure(prefs.subspace);
        syncSubspaceControls();
      } catch (err) {
        console.warn('Saved subspace field could not be restored:', err.message);
        subspaceError.textContent = err.message;
      }
    }
    if (prefs.frame === 'equatorial') {
      document.getElementById('frame-select').value = 'equatorial';
      setFrame('equatorial');
    }
    for (const id of SAVED_TOGGLES) {
      const value = prefs.toggles?.[id];
      const box = document.getElementById(id);
      if (typeof value === 'boolean' && box.checked !== value) {
        box.checked = value;
        box.dispatchEvent(new Event('change'));
      }
    }
    if (isBoolArray(prefs.spectralClasses, classVisible.length)) setClassVisibility(prefs.spectralClasses);
    if (isBoolArray(prefs.nebulaTypes, nebTypeVisible.length)) setNebTypeVisibility(prefs.nebulaTypes);
    if (Array.isArray(prefs.hiddenSpecialObjects)) {
      const hidden = new Set(prefs.hiddenSpecialObjects);
      for (const object of specialObjects) object.visible = !hidden.has(object.name);
      refreshAdvancedMask();
      buildSpecialObjects();
    }
    if (isBoolArray(prefs.planetCategories, planetVisible.length)) planetVisible.splice(0, Infinity, ...prefs.planetCategories);
    if (Array.isArray(prefs.hiddenSovereignties)) {
      const hidden = new Set(prefs.hiddenSovereignties);
      sovereignties.forEach((s, k) => { sovVisible[k] = !hidden.has(s.name); });
      renderSovereigntyLegend();
    }
    const modeOption = [...document.getElementById('colour-mode').options].find((o) => o.value === prefs.colourMode);
    if (prefs.colourMode === 'planets') pendingColourMode = 'planets';
    else if (modeOption && !modeOption.disabled && !modeOption.hidden) {
      colourMode = prefs.colourMode;
      document.getElementById('colour-mode').value = colourMode;
    }
    applyColourState();
    const radius = parseFloat(prefs.distance);
    if (Number.isFinite(radius) && radius > 0) {
      document.getElementById('distance-filter').value = String(radius);
      filterRadius = radius;
    }
    if (typeof prefs.filter === 'string') {
      pendingFilterText = prefs.filter;
      applyPendingFilter();
    }
    const cam = prefs.camera;
    if (isVector(cam?.target) && isVector(cam?.position)
      && new THREE.Vector3(...cam.position).distanceTo(new THREE.Vector3(...cam.target)) > 1e-6) {
      controls.target.fromArray(cam.target);
      camera.position.fromArray(cam.position);
      controls.update();
      const index = typeof cam.centre === 'string' ? records.findIndex(r => r.name === cam.centre) : -1;
      centre = index >= 0 && starPos(index).distanceTo(controls.target) < 1e-3 ? index : -1;
      updateCentreInfo();
    }
    const panel = prefs.starPanel;
    if (panel?.open === true) {
      if (Number.isFinite(panel.left) && Number.isFinite(panel.top)) {
        starPanel.style.left = `${panel.left}px`;
        starPanel.style.top = `${panel.top}px`;
      }
      setStarPanelOpen(true, false);
    }
    const guide = prefs.guide;
    if (guide && Number.isFinite(guide.left) && Number.isFinite(guide.top)) {
      guideGeometry = { left: guide.left, top: guide.top };
      if (guide.width >= 360 && guide.height >= 260) Object.assign(guideGeometry, { width: guide.width, height: guide.height });
    }
    updateFilter(true);
  } catch (err) {
    console.warn('Saved settings could not be fully restored:', err);
  } finally {
    restoring = false;
  }
}

const clearButton = document.getElementById('clear-saved-data');
clearButton.disabled = !storageAvailable;
if (!storageAvailable) clearButton.title = 'Browser storage is unavailable, so settings are not being saved';
clearButton.addEventListener('click', () => {
  document.getElementById('view-menu').open = false;
  if (!window.confirm('Clear all saved StarExplorer settings (shapes, filters, view, panels and toggles) and reload with defaults?')) return;
  clearPrefs();
  window.location.reload();
});

// Resolve sovereignty membership with a single pass over the catalogue (only member names are hashed)
async function loadSovereignties(res) {
  sovOf = new Int16Array(N).fill(-1);
  sovState = new Float32Array(N);
  sovereignties = [];
  if (res.ok) {
    sovereignties = (await res.json()).sovereignties ?? [];
  } else {
    console.warn(`Sovereignties unavailable (${res.status})`);
  }
  const owner = new Map();
  sovereignties.forEach((s, k) => { for (const name of s.stars) owner.set(name, k); });
  sovCount = sovereignties.map(() => 0);
  sovVisible = sovereignties.map(() => true);
  const found = new Set();
  if (owner.size) {
    for (let i = 0; i < N; i++) {
      const k = owner.get(records[i].name);
      if (k !== undefined) { sovOf[i] = k; sovCount[k]++; found.add(records[i].name); }
    }
  }
  const missing = [...owner.keys()].filter((n) => !found.has(n));
  if (missing.length) console.warn(`Sovereignty members not found in the catalogue: ${missing.join(', ')}`);
  document.getElementById('colour-mode').querySelector('option[value="sovereignty"]').disabled = !sovereignties.length;
  renderSovereigntyLegend();
}

// ---------- Planetary systems ----------
const PLANET_TYPE_LABELS = {
  terrestrial: 'Terrestrial', super_earth: 'Super-Earth', sub_neptune: 'Sub-Neptune',
  neptune: 'Ice giant', gas_giant: 'Gas giant',
};
const PLANET_TYPE_COLOURS = {
  terrestrial: '#c9a27a', super_earth: '#d8b98d', sub_neptune: '#7fc4d9', neptune: '#5b8cff', gas_giant: '#e0a35a',
};
let systemIndex = -1;
let systemRequest = 0;
let datasetRequest = 0;
let activeDataset = null;
let catalogueFingerprint = null;
let datasetLoading = false;
const datasetStatus = document.getElementById('dataset-status');

function catalogueNamesCrc() {
  let crc = 0xffffffff;
  const bytes = new TextEncoder().encode(records.slice(0, systemStarCount).map((s) => s.name).join('\n'));
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function datasetJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    let message = `HTTP ${res.status}`;
    if (res.headers.get('content-type')?.includes('application/json')) {
      const body = JSON.parse(text);
      message = body.error ?? body.message ?? message;
    }
    throw new Error(message);
  }
  return res.json();
}

function setDatasetStatus(message, error = false) {
  datasetStatus.textContent = message;
  datasetStatus.classList.toggle('error', error);
}

async function loadDataset() {
  const request = ++datasetRequest;
  datasetLoading = true;
  systemRequest++;
  setDatasetStatus('Loading active dataset...');
  if (selected >= 0) updatePlanetRow(selected);
  try {
    const query = new URLSearchParams({ max_distance_pc: String(loadedRadiusPc), source: loadedSource });
    const summary = await datasetJson(`/api/systems-summary?${query}`);
    if (request !== datasetRequest) return;
    if (!summary.dataset_id || !summary.name || !catalogueFingerprint
      || summary.names_crc !== catalogueNamesCrc()
      || summary.catalogue_fingerprint !== catalogueFingerprint
      || summary.planets.length !== systemStarCount || summary.flags.length !== systemStarCount) {
      throw new Error('Active dataset does not match the loaded star catalogue. Reload the page.');
    }
    if (!summary.planets.every((n) => Number.isInteger(n) && n >= 0 && n <= 65535)
      || !summary.flags.every((f) => Number.isInteger(f) && f >= 0 && f <= 255)) {
      throw new Error('Dataset summary has invalid counts or flags');
    }
    planetCount = new Uint16Array(N);
    planetFlags = new Uint8Array(N);
    planetCat = new Int8Array(N).fill(-1);
    planetColours = naturalColours.slice();
    const rgb = PLANET_CATS.map((c) => hexToRgb(c.colour));
    for (let i = 0; i < systemStarCount; i++) {
      const n = summary.planets[i], f = summary.flags[i];
      planetCount[i] = n;
      planetFlags[i] = f;
      const c = f & (PF_HABITABLE | PF_HAB_MOON) ? PLANET_HABITABLE : f & PF_HZ ? 2 : n > 0 ? 1 : 0;
      planetCat[i] = c;
      planetColours.set(rgb[c], 3 * i);
    }
    activeDataset = { id: summary.dataset_id, name: summary.name };
    datasetLoading = false;
    setDatasetStatus(`Active dataset: ${summary.name}`);
    const option = document.getElementById('colour-mode').querySelector('option[value="planets"]');
    option.textContent = 'Planets';
    option.disabled = false;
    refreshAdvancedMask();
    renderPlanetLegend();
    if (pendingColourMode === 'planets') {
      colourMode = 'planets';
      document.getElementById('colour-mode').value = 'planets';
    }
    pendingColourMode = null;
    applyColourState();
    applyPendingFilter();
    finishLoading();
    if (selected >= 0) updatePlanetRow(selected);
    if (systemIndex >= 0) showSystem(systemIndex);
  } catch (err) {
    if (request !== datasetRequest) return;
    finishDatasetError(err);
  }
}

function finishDatasetError(err) {
  datasetLoading = false;
  finishLoading();
  console.error('Active dataset loading failed:', err);
  setDatasetStatus(`Could not load active dataset: ${err.message}. Check the backend database setting.`, true);
  if (!activeDataset) {
    const option = document.getElementById('colour-mode').querySelector('option[value="planets"]');
    option.textContent = 'Planets (unavailable)';
  }
  if (selected >= 0) updatePlanetRow(selected);
  if (systemIndex >= 0 && activeDataset) showSystem(systemIndex);
}

function renderPlanetLegend() {
  const counts = PLANET_CATS.map(() => 0);
  for (let i = 0; i < systemStarCount; i++) counts[planetCat[i]]++;
  document.getElementById('planet-list').replaceChildren(...PLANET_CATS.map((c, k) => {
    const li = document.createElement('li');
    li.title = c.title;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = planetVisible[k];
    cb.addEventListener('change', () => {
      planetVisible[k] = cb.checked;
      li.classList.toggle('off', !cb.checked);
      applyColourState();
    });
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = sw.style.color = c.colour;
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.textContent = c.label;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = counts[k].toLocaleString();
    const label = document.createElement('label');
    label.style.display = 'contents';
    label.append(cb, sw, nm);
    li.append(label, count);
    return li;
  }));
}

function updatePlanetRow(i) {
  const row = document.getElementById('row-planets');
  row.hidden = i < 0 || i >= systemStarCount || kind[i] !== 0;
  if (row.hidden) {
    if (systemIndex >= 0) hideSystem();
    return;
  }
  const text = document.getElementById('d-planets');
  const button = document.getElementById('view-system');
  const exploreButton = document.getElementById('explore-system');
  exploreButton.hidden = datasetLoading || !planetCount || planetCount[i] === 0;
  if (datasetLoading || !planetCount) {
    text.textContent = datasetLoading ? 'loading dataset...' : 'dataset unavailable';
    button.disabled = true;
    return;
  }
  button.disabled = false;
  const n = planetCount[i], f = planetFlags[i];
  const parts = [n === 0 ? 'none' : `${n} ${f & PF_MANUAL ? 'dataset' : f & PF_CONFIRMED ? 'confirmed' : 'simulated'} planet${n === 1 ? '' : 's'}`];
  if (f & PF_HABITABLE) parts.push('potentially habitable');
  else if (f & PF_HAB_MOON) parts.push('habitable moon');
  else if (f & PF_HZ) parts.push('in habitable zone');
  text.textContent = parts.join(' · ');
  text.style.color = planetCat[i] >= 2 ? PLANET_CATS[planetCat[i]].colour : '';
  if (systemIndex >= 0 && systemIndex !== i) showSystem(i);
}

document.getElementById('view-system').addEventListener('click', () => { if (selected >= 0) showSystem(selected); });
document.getElementById('close-system').addEventListener('click', hideSystem);

const systemPanel = document.getElementById('system-panel');
const systemTitle = document.getElementById('s-title');
let systemDrag = null;
let explorerRequest = 0;
let explorerIndex = -1;
let explorerInert = [];
const systemExplorer = createSystemExplorer({
  root: document.getElementById('system-explorer'),
  onClose() {
    explorerRequest++;
    explorerIndex = -1;
    hideSystem();
    document.body.classList.remove('exploring-system');
    for (const [element, inert] of explorerInert) element.inert = inert;
    explorerInert = [];
    controls.enabled = true;
    controls.listenToKeyEvents(window);
    document.getElementById('explore-system').focus();
  },
  onInformation() { if (explorerIndex >= 0) showSystem(explorerIndex); },
});
document.getElementById('explore-system').addEventListener('click', () => exploreSystem(selected));
async function exploreSystem(index, sharedSystem = null) {
  if (index < 0 || index >= systemStarCount || datasetLoading || !activeDataset) return;
  const request = ++explorerRequest;
  exitViewFrom();
  animation = null;
  hideSystem();
  explorerIndex = index;
  controls.enabled = false;
  controls.stopListenToKeyEvents();
  explorerInert = [...document.body.children]
    .filter(element => element.id !== 'system-explorer' && element.id !== 'system-panel'
      && element.id !== 'share-dialog'
      && element.tagName !== 'SCRIPT')
    .map(element => [element, element.inert]);
  for (const [element] of explorerInert) element.inert = true;
  document.body.classList.add('exploring-system');
  systemExplorer.loading(records[index].name);
  try {
    const system = await datasetJson(`/api/system/${encodeURIComponent(records[index].name)}`);
    if (request !== explorerRequest) return;
    if (system.dataset_id !== activeDataset.id) throw new Error('System does not match the active dataset');
    if (system.name === 'Sol') {
      try {
        system.ephemeris = await datasetJson('/api/solar-ephemeris');
      } catch (err) {
        console.error('Solar ephemeris unavailable:', err);
        system.ephemerisError = err.message;
      }
      if (request !== explorerRequest) return;
      try {
        system.solarExtras = await datasetJson('/api/solar-extras');
      } catch (err) {
        console.error('Solar object ephemerides unavailable:', err);
        system.solarExtrasError = err.message;
      }
      if (request !== explorerRequest) return;
    }
    systemExplorer.show(system);
    if (sharedSystem) systemExplorer.restore(sharedSystem);
  } catch (err) {
    if (request === explorerRequest) {
      console.error('Could not explore system:', err);
      systemExplorer.error(err.message);
    }
  }
}

function positionSystemPanel(left, top) {
  const rect = systemPanel.getBoundingClientRect();
  systemPanel.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`;
  systemPanel.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`;
  systemPanel.style.right = 'auto';
}

systemTitle.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || systemDrag) return;
  const rect = systemPanel.getBoundingClientRect();
  systemDrag = { pointerId: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top };
  systemTitle.setPointerCapture(e.pointerId);
  systemTitle.classList.add('dragging');
  e.preventDefault();
});
systemTitle.addEventListener('pointermove', (e) => {
  if (!systemDrag || e.pointerId !== systemDrag.pointerId) return;
  positionSystemPanel(e.clientX - systemDrag.x, e.clientY - systemDrag.y);
});
function stopSystemDrag() {
  if (!systemDrag) return;
  const { pointerId } = systemDrag;
  systemDrag = null;
  systemTitle.classList.remove('dragging');
  if (systemTitle.hasPointerCapture(pointerId)) systemTitle.releasePointerCapture(pointerId);
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  systemTitle.addEventListener(event, stopSystemDrag);
}
function keepSystemPanelInView() {
  if (systemPanel.classList.contains('hidden') || !systemPanel.style.left) return;
  const rect = systemPanel.getBoundingClientRect();
  positionSystemPanel(rect.left, rect.top);
}
window.addEventListener('resize', keepSystemPanelInView);
new ResizeObserver(keepSystemPanelInView).observe(systemPanel);

function hideSystem() {
  stopSystemDrag();
  systemIndex = -1;
  systemRequest++;
  document.getElementById('system-panel').classList.add('hidden');
}

const sig = (x, digits = 3) => (x === null || x === undefined ? '—'
  : Number(x).toLocaleString(undefined, { maximumSignificantDigits: digits }));
const formatPeriod = (d) => (d >= 1000 ? `${sig(d / 365.25)} yr` : d < 1 ? `${sig(d * 24)} h` : `${sig(d)} d`);
const svgEl = (tag, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

async function showSystem(i) {
  if (datasetLoading || !activeDataset) return;
  systemIndex = i;
  const request = ++systemRequest;
  const panel = document.getElementById('system-panel');
  document.getElementById('s-title').textContent = `${records[i].name} system`;
  document.getElementById('s-planets').replaceChildren();
  document.getElementById('s-diagram').replaceChildren();
  for (const id of ['s-badge', 's-star', 's-hz', 's-notes']) document.getElementById(id).textContent = '';
  document.getElementById('s-star').textContent = 'Loading…';
  panel.classList.remove('hidden');
  try {
    const system = await datasetJson(`/api/system/${encodeURIComponent(records[i].name)}`);
    if (system.dataset_id !== activeDataset.id) {
      throw new Error('System does not match the active dataset');
    }
    if (request === systemRequest) renderSystem(system);
  } catch (err) {
    if (request === systemRequest) document.getElementById('s-star').textContent = `Could not load system: ${err.message}`;
  }
}

function renderSystem(sys) {
  document.getElementById('s-title').textContent = `${sys.name} system`;
  const st = sys.star, hz = sys.habitable_zone;
  const badge = document.getElementById('s-badge');
  const badges = [sys.flags & PF_MANUAL
    ? ['simulated', 'Manually edited dataset']
    : sys.confirmed
    ? ['confirmed', sys.name === 'Sol' ? 'Real Solar System' : 'Confirmed planets · NASA Exoplanet Archive']
    : ['simulated', `Simulated system (seed ${sys.seed})`]];
  badges.push(['dataset', activeDataset.name]);
  if (sys.flags & (PF_HABITABLE | PF_HAB_MOON)) badges.push(['habitable', 'Potentially habitable']);
  badge.replaceChildren(...badges.map(([cls, text]) => {
    const b = document.createElement('span');
    b.className = `badge ${cls}`;
    b.textContent = text;
    return b;
  }));
  const starText = [`${st.category_label} (${st.spectral_class})`, `T ${sig(st.teff, 4)} K`, `L ${sig(st.lum)} L☉`,
    `M ${sig(st.mass)} M☉`, `R ${sig(st.radius)} R☉`];
  if (st.metallicity !== null && st.metallicity !== undefined) starText.push(`[Fe/H] ${st.metallicity.toFixed(2)} (simulated)`);
  const starEl = document.getElementById('s-star');
  starEl.textContent = starText.join(' · ');
  starEl.title = `Stellar parameters: ${st.source}`;
  document.getElementById('s-hz').textContent =
    `Habitable zone: ${sig(hz.conservative_au[0])}–${sig(hz.conservative_au[1])} AU conservative, `
    + `${sig(hz.optimistic_au[0])}–${sig(hz.optimistic_au[1])} AU optimistic · snow line ${sig(sys.snow_line_au)} AU`
    + (hz.extrapolated ? ' · (extrapolated: star outside 2600–7200 K)' : '');

  drawSystemDiagram(sys);
  renderPlanetTable(sys);

  const notes = [];
  if (!st.habitable_host) notes.push('Not a stable main-sequence star, so no planet is counted as habitable.');
  if (sys.hosts.length && (sys.hosts.length > 1 || sys.name !== 'Sol')) notes.push(`Archive host${sys.hosts.length > 1 ? 's' : ''}: ${sys.hosts.join(', ')}.`);
  if (sys.planets.some((p) => p.mass_kind === 'Msini')) notes.push('≥ : minimum mass (radial velocity, M sin i).');
  if (sys.planets.some((p) => p.mass_estimated || p.radius_estimated)) notes.push('~ : estimated from the mass–radius relation (Chen & Kipping 2017).');
  if (sys.confirmed && sys.planets.some((p) => p.moons_simulated)) notes.push('Exomoons are simulated (none confirmed yet).');
  if (sys.flags & PF_MANUAL) notes.push('This dataset includes manual changes; these are not confirmed observations.');
  else if (!sys.confirmed) notes.push('Planets and moons are a statistically plausible draw from measured occurrence rates, not observations.');
  document.getElementById('s-notes').textContent = notes.join(' ');
}

function drawSystemDiagram(sys) {
  const svg = document.getElementById('s-diagram');
  const W = 600, H = 110, PAD = 14, MID = 62;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const hz = sys.habitable_zone;
  let lo = hz.optimistic_au[0] * 0.7, hi = hz.optimistic_au[1] * 1.5;
  for (const p of sys.planets) {
    lo = Math.min(lo, p.a_au * (1 - p.e) * 0.8);
    hi = Math.max(hi, p.a_au * (1 + p.e) * 1.25);
  }
  lo = Math.max(lo, 1e-3);
  const l0 = Math.log10(lo), l1 = Math.log10(hi);
  const x = (a) => PAD + (W - 2 * PAD) * (Math.log10(Math.max(a, lo)) - l0) / (l1 - l0);
  const band = (range, fill, label) => {
    const r = svgEl('rect', { x: x(range[0]), y: 18, width: Math.max(1, x(range[1]) - x(range[0])), height: 76, fill });
    r.append(svgEl('title', {}));
    r.firstChild.textContent = label;
    svg.append(r);
  };
  band(hz.optimistic_au, 'rgba(255,176,46,0.14)', 'Optimistic habitable zone');
  band(hz.conservative_au, 'rgba(61,220,132,0.22)', 'Conservative habitable zone');
  svg.append(svgEl('line', { x1: PAD, x2: W - PAD, y1: MID, y2: MID, stroke: '#2c3a66' }));
  const ticks = [];
  for (let k = Math.floor(l0); k <= Math.ceil(l1); k++) {
    for (const m of (l1 - l0 < 2 ? [1, 2, 5] : [1])) {
      const v = m * 10 ** k;
      if (v >= lo && v <= hi) ticks.push([v, k]);
    }
  }
  for (const [v, k] of ticks) {
    const tx = x(v);
    svg.append(svgEl('line', { x1: tx, x2: tx, y1: 94, y2: 98, stroke: '#5a6890' }));
    const t = svgEl('text', { x: tx, y: 108, 'text-anchor': 'middle' });
    t.textContent = `${v >= 1 ? v : v.toFixed(-k)} AU`;
    svg.append(t);
  }
  const snow = x(sys.snow_line_au);
  if (sys.snow_line_au > lo && sys.snow_line_au < hi) {
    svg.append(svgEl('line', { x1: snow, x2: snow, y1: 18, y2: 94, stroke: '#9fd8ff', 'stroke-dasharray': '3 3', 'stroke-opacity': 0.6 }));
    const t = svgEl('text', { x: snow + 3, y: 26 });
    t.textContent = 'snow line';
    svg.append(t);
  }
  sys.planets.forEach((p, k) => {
    const cx = x(p.a_au);
    if (p.e > 0.02) {
      svg.append(svgEl('line', { x1: x(p.a_au * (1 - p.e)), x2: x(p.a_au * (1 + p.e)), y1: MID, y2: MID,
        stroke: PLANET_TYPE_COLOURS[p.type], 'stroke-opacity': 0.45, 'stroke-width': 3 }));
    }
    const r = Math.min(9, Math.max(2.5, 3 + 4 * Math.log10(p.radius_rearth)));
    const dot = svgEl('circle', { cx, cy: MID, r, fill: PLANET_TYPE_COLOURS[p.type], class: 'planet-dot',
      stroke: p.habitable ? '#3ddc84' : 'none', 'stroke-width': 2 });
    const title = svgEl('title', {});
    title.textContent = `${p.name}: ${p.description}, a = ${sig(p.a_au)} AU`;
    dot.append(title);
    dot.addEventListener('click', () => toggleSystemPlanet(k, true));
    svg.append(dot);
    const label = svgEl('text', { x: cx, y: k % 2 ? MID + 22 : MID - 14, 'text-anchor': 'middle' });
    label.textContent = p.name.startsWith(sys.name) ? p.name.slice(sys.name.length).trim() || p.name : p.name;
    svg.append(label);
  });
}

function renderPlanetTable(sys) {
  const body = document.getElementById('s-planets');
  const rows = [];
  const cell = (text, title) => {
    const td = document.createElement('td');
    td.textContent = text;
    if (title) td.title = title;
    return td;
  };
  sys.planets.forEach((p, k) => {
    const tr = document.createElement('tr');
    tr.title = `Provenance: ${p.provenance ?? p.source}`;
    tr.className = `planet${p.habitable ? ' habitable' : p.hz ? ' hz' : ''}`;
    tr.dataset.planet = k;
    const hzCell = cell(p.hz ? (p.hz === 'conservative' ? 'C' : 'O') : '—',
      p.hz ? `${p.hz === 'conservative' ? 'Conservative' : 'Optimistic'} habitable zone` : 'Outside the habitable zone');
    if (p.hz) hzCell.className = p.hz === 'conservative' ? 'hz-c' : 'hz-o';
    const massPrefix = p.mass_estimated ? '~' : p.mass_kind === 'Msini' ? '≥' : '';
    const moonText = p.moons.length || p.minor_moons
      ? `${p.moons.length}${p.minor_moons ? ` + ${p.minor_moons} minor` : ''}` : '—';
    tr.append(cell(`${p.name}${p.disputed ? ' ?' : ''}`, p.disputed ? 'Disputed / controversial detection' : ''),
      cell(PLANET_TYPE_LABELS[p.type]), cell(sig(p.a_au)), cell(formatPeriod(p.period_d)), cell(sig(p.e, 2)),
      cell(`${p.radius_estimated ? '~' : ''}${sig(p.radius_rearth)}`), cell(`${massPrefix}${sig(p.mass_mearth)}`),
      cell(`${sig(p.teq_k)} K`), hzCell, cell(moonText));
    tr.addEventListener('click', () => toggleSystemPlanet(k));
    rows.push(tr);

    const detail = document.createElement('tr');
    detail.className = 'detail';
    detail.dataset.parent = k;
    detail.hidden = true;
    const info = [p.description, `insolation ${sig(p.insolation)} S⊕`];
    if (p.notes) info.push(p.notes);
    if (p.tidally_locked) info.push('likely tidally locked');
    if (p.habitable) info.push('potentially habitable');
    if (p.source === 'confirmed' && p.discovery) info.push(`discovered ${p.year ?? ''} by ${p.discovery.toLowerCase()}`);
    else if (p.source === 'simulated') info.push('simulated');
    if (p.provenance === 'manual') info.push('manually authored');
    const td = document.createElement('td');
    td.colSpan = 10;
    td.textContent = info.join(' · ');
    detail.append(td);
    rows.push(detail);

    for (const m of p.moons) {
      const mr = document.createElement('tr');
      mr.title = `Provenance: ${m.provenance ?? 'unspecified'}${m.notes ? ` · ${m.notes}` : ''}`;
      mr.className = `moon${m.habitable ? ' habitable' : ''}`;
      mr.dataset.parent = k;
      mr.hidden = true;
      mr.append(cell(m.name), cell(m.habitable ? 'Moon (habitable size)' : 'Moon'), cell(`${sig(m.a_km)} km`),
        cell(formatPeriod(m.period_d)), cell(''), cell(`${sig(m.radius_km)} km`), cell(sig(m.mass_mearth)),
        cell(''), cell(''), cell(''));
      rows.push(mr);
    }
  });
  if (!sys.planets.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 10;
    td.textContent = 'No planets.';
    tr.append(td);
    rows.push(tr);
  }
  body.replaceChildren(...rows);
}

function toggleSystemPlanet(k, open = false) {
  const body = document.getElementById('s-planets');
  const row = body.querySelector(`tr.planet[data-planet="${k}"]`);
  const show = open || !row.classList.contains('hl');
  for (const tr of body.querySelectorAll(`tr[data-parent="${k}"]`)) tr.hidden = !show;
  row.classList.toggle('hl', show);
  if (open) row.scrollIntoView({ block: 'nearest' });
}

function computeBounds() {
  // "Show all" fits the star catalogue; distant black holes (e.g. Sgr A* at 8 kpc) would shrink it to a dot
  allBounds = new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(pos.subarray(0, 3 * firstSpecial), 3))
    .getBoundingSphere(new THREE.Sphere());
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let i = firstSpecial; i < N; i++) if (kind[i] === KIND_GALAXY) box.expandByPoint(starPos(i, point));
  galaxyBounds = box.getBoundingSphere(new THREE.Sphere());
  controls.maxDistance = Math.max(40000, galaxyBounds.radius * 5);
}

// Rotate every position (and the camera) between the galactic and equatorial frames
function setFrame(newFrame) {
  if (newFrame === frame || !N) return;
  const m = newFrame === 'galactic' ? EQ_TO_GAL : GAL_TO_EQ;
  frame = newFrame;
  shapeEditor.setFrame(frame);
  const v = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    v.fromArray(pos, 3 * i).applyMatrix3(m).toArray(pos, 3 * i);
  }
  positionAttr.needsUpdate = true;
  applyNebulaFrame();
  computeBounds();

  if (animation) { stepAnimation(animation.start + FOCUS_DURATION_MS); }
  // Keep the same stars in view: rotate the pivot and camera with the data (Sol stays at the origin)
  controls.target.applyMatrix3(m);
  camera.position.applyMatrix3(m);
  controls.update();

  if (selected >= 0) starPos(selected, selectionRing.position);
  selectedDrop.set(selected);
  centreDrop.set(centre);
  filterAnchor = -2; // force the distance filter to re-read its centre
  updateFilter();
  gridSpacing = 0;   // rebuild grid + caption
  updateAxisLabels();
  if (selected >= 0) selectStar(selected);
  updateCentreInfo();
  labelsDirty = true;
  persist();
}

// ---------- Camera readout ----------
const cameraInfo = document.getElementById('camera-info');
const _camGal = new THREE.Vector3();
const _objPos = new THREE.Vector3();
let cameraInfoText = '';

// Distances span AU to kpc, so pick a readable unit
function formatDistance(pc) {
  if (pc < 0.01) return `${(pc * 206264.806).toFixed(pc < 1e-4 ? 2 : 0)} AU`;
  if (pc < 10) return `${pc.toFixed(3)} pc (${(pc * 3.26156).toFixed(2)} ly)`;
  if (pc < 10000) return `${pc.toFixed(1)} pc (${(pc * 3.26156).toFixed(0)} ly)`;
  if (pc < 1e6) {
    const ly = pc * 3.26156;
    return `${(pc / 1000).toFixed(2)} kpc (${ly < 1e6 ? `${(ly / 1e3).toFixed(0)} kly` : `${(ly / 1e6).toFixed(2)} Mly`})`;
  }
  return `${(pc / 1e6).toFixed(pc < 1e8 ? 3 : 1)} Mpc (${(pc * 3.26156e-6).toFixed(pc < 1e8 ? 2 : 0)} Mly)`;
}

function updateCameraInfo() {
  if (!N) return;
  _camGal.copy(camera.position);
  if (frame !== 'galactic') _camGal.applyMatrix3(EQ_TO_GAL);
  const fieldSettings = subspace.settings;
  const cameraStrength = document.getElementById('subspace-camera');
  const selectedStrength = document.getElementById('subspace-selected');
  cameraStrength.hidden = !fieldSettings.enabled;
  selectedStrength.hidden = !fieldSettings.enabled || selected < 0;
  if (fieldSettings.enabled) {
    const strengthText = (point) => point.length() >= SUBSPACE_RADIUS_PC ? 'outside mapped field'
      : `${(100 * disturbanceAt(point.toArray(), fieldSettings.seed)).toFixed(1)}%`;
    cameraStrength.textContent = `Local disturbance: ${strengthText(_camGal)}`;
    if (selected >= 0) {
      _objPos.set(records[selected].x, records[selected].y, records[selected].z).applyMatrix3(EQ_TO_GAL);
      selectedStrength.textContent = `Local disturbance: ${strengthText(_objPos)}`;
    }
  }
  const r = _camGal.length();
  const maxAbs = Math.max(Math.abs(_camGal.x), Math.abs(_camGal.y), Math.abs(_camGal.z));
  const digits = maxAbs < 10 ? 3 : maxAbs < 1000 ? 2 : 1;
  const c = (v) => v.toFixed(digits);
  let text = `Camera (gal): X ${c(_camGal.x)}, Y ${c(_camGal.y)}, Z ${c(_camGal.z)} pc`;
  if (r > 0) {
    const l = (THREE.MathUtils.radToDeg(Math.atan2(_camGal.y, _camGal.x)) + 360) % 360;
    const b = THREE.MathUtils.radToDeg(Math.asin(_camGal.z / r));
    text += ` · l ${l.toFixed(2)}°, b ${b.toFixed(2)}°`;
  }
  const obj = selected >= 0 ? selected : centre;
  const d = obj >= 0
    ? camera.position.distanceTo(starPos(obj, _objPos))
    : camera.position.distanceTo(controls.target);
  const what = obj >= 0 ? records[obj].name : 'view centre';
  text += `\nDistance to ${what}: ${formatDistance(d)}`;
  if (text !== cameraInfoText) {
    cameraInfoText = text;
    cameraInfo.textContent = text;
  }
}

function updateGalaxyScale(preserveView = false) {
  const nextGalaxyScale = camera.position.distanceTo(starPos(milkyWayIndex, _objPos)) >= 40000;
  if (nextGalaxyScale !== galaxyScale) {
    galaxyScale = nextGalaxyScale;
    returnMilkyWayButton.hidden = !galaxyScale;
    updateScaleControls();
    const toggle = document.getElementById('toggle-galaxy');
    if (!preserveView && toggle.checked !== galaxyScale) {
      toggle.checked = galaxyScale;
      toggle.dispatchEvent(new Event('change'));
    }
    if (!preserveView && galaxyScale && !animation) {
      centre = milkyWayIndex;
      controls.target.copy(starPos(milkyWayIndex));
      camera.lookAt(controls.target);
      afterMove();
    }
    if (!preserveView && !galaxyScale && lastStarCentre >= 0 && (centre < 0 || kind[centre] !== 0)) {
      centre = lastStarCentre;
      const target = starPos(centre);
      controls.target.copy(target);
      if (animation) {
        animation.fromTarget.copy(target);
        animation.toTarget.copy(target);
      }
      camera.lookAt(target);
      afterMove();
    }
    starMaterial.uniforms.uGalaxyScale.value = galaxyScale ? 1 : 0;
    if (selected >= 0 && isHidden(selected)) selectStar(-1);
    updateNebulaVisibility();
    labelsDirty = true;
    renderList();
    refreshViewFromResults();
  }
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!starfieldReady) return;
  if (systemExplorer.active) return;
  if (!galaxyScale && centre >= 0 && kind[centre] === 0) lastStarCentre = centre;
  stepAnimation(now);
  if (viewFromIndex < 0) controls.update();
  updateGalaxyScale();
  starMaterial.uniforms.uShowHomeGalaxy.value = galaxyScale && milkyWayToggle.checked ? 1 : 0;
  updateGrid();
  updateLabels();
  shapeEditor.updateLabels();
  constellations.update(camera);
  updateCameraInfo();
  updateOrientation();
  if (frame === 'galactic') displayToGalactic.identity();
  else displayToGalactic.copy(equatorialToGalactic);
  milkyWay.update(camera, displayToGalactic, camera.position.distanceTo(controls.target), milkyWayToggle.checked && !galaxyScale);
  subspace.update(camera, displayToGalactic);
  renderer.render(scene, camera);
  if (loadingFinishing && !loadingOverlay.classList.contains('fade-out')) {
    loadingStage.textContent = 'Starfield ready';
    loadingDetail.textContent = `${N.toLocaleString()} catalogue objects loaded.`;
    loadingProgress.max = 1;
    loadingProgress.value = 1;
    loadingOverlay.classList.add('fade-out');
    setTimeout(() => loadingOverlay.remove(), 400);
  }
}

init().catch((err) => {
  console.error(err);
  document.getElementById('centre-info').textContent = `Error: ${err.message}`;
  loadingStage.textContent = 'Loading failed';
  loadingDetail.textContent = err.message;
  loadingProgress.removeAttribute('value');
  loadingOverlay.classList.add('fade-out');
  setTimeout(() => loadingOverlay.remove(), 400);
});
requestAnimationFrame(loop);
