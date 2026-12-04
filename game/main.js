import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Octree } from 'three/addons/math/Octree.js';
import { Capsule } from 'three/addons/math/Capsule.js';

// ---- Tunables (world units = meters) ----
const MAP_SCALE = 7.5;        // map ships at ~1/7.5 scale; this makes cars ~4.5 m, crates ~1 m
const EYE_HEIGHT = 1.65;      // camera height above feet
const PLAYER_RADIUS = 0.35;
const WALK_SPEED = 25;        // acceleration on ground
const SPRINT_MULT = 1.6;
const JUMP_SPEED = 7;
const GRAVITY = 25;
const SKY_SIZE = 900;         // sky dome radius-ish

// ---- Renderer / scene / camera ----
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fb4d6);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 3000);
camera.rotation.order = 'YXZ';
scene.add(camera); // so the gun (child of camera) renders

// ---- Lighting ----
scene.add(new THREE.HemisphereLight(0xdfefff, 0x5a5040, 1.4));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);

// ---- Player physics ----
const worldOctree = new Octree();
const player = new Capsule(new THREE.Vector3(0, PLAYER_RADIUS, 0), new THREE.Vector3(0, EYE_HEIGHT, 0), PLAYER_RADIUS);
const velocity = new THREE.Vector3();
const direction = new THREE.Vector3();
let onFloor = false;
let spawn = new THREE.Vector3();
const keys = {};
let ready = false;

function collide() {
  const result = worldOctree.capsuleIntersect(player);
  onFloor = false;
  if (result) {
    onFloor = result.normal.y > 0.5;
    if (!onFloor) velocity.addScaledVector(result.normal, -result.normal.dot(velocity));
    else velocity.y = Math.max(0, velocity.y);
    if (result.depth >= 1e-10) player.translate(result.normal.multiplyScalar(result.depth));
  }
}

function forwardVec() {
  camera.getWorldDirection(direction);
  direction.y = 0;
  return direction.normalize();
}
function sideVec() {
  camera.getWorldDirection(direction);
  direction.y = 0;
  direction.normalize();
  return direction.cross(camera.up);
}

function updatePlayer(dt) {
  let damping = Math.exp(-4 * dt) - 1;
  if (!onFloor) { velocity.y -= GRAVITY * dt; damping *= 0.1; }
  velocity.addScaledVector(velocity, damping);
  player.translate(velocity.clone().multiplyScalar(dt));
  collide();
  camera.position.copy(player.end);
  if (camera.position.y < spawn.y - 60) resetPlayer(); // fell out of map
}

function controls(dt) {
  const speed = dt * (onFloor ? WALK_SPEED : 8) * (keys.ShiftLeft || keys.ShiftRight ? SPRINT_MULT : 1);
  if (keys.KeyW) velocity.add(forwardVec().multiplyScalar(speed));
  if (keys.KeyS) velocity.add(forwardVec().multiplyScalar(-speed));
  if (keys.KeyA) velocity.add(sideVec().multiplyScalar(-speed));
  if (keys.KeyD) velocity.add(sideVec().multiplyScalar(speed));
  if (onFloor && keys.Space) velocity.y = JUMP_SPEED;
}

function resetPlayer() {
  player.start.set(spawn.x, spawn.y + PLAYER_RADIUS, spawn.z);
  player.end.set(spawn.x, spawn.y + EYE_HEIGHT, spawn.z);
  velocity.set(0, 0, 0);
  camera.position.copy(player.end);
}

// ---- Input ----
const overlay = document.getElementById('overlay');
document.addEventListener('keydown', e => { keys[e.code] = true; });
document.addEventListener('keyup', e => { keys[e.code] = false; });
overlay.addEventListener('click', () => { if (ready) document.body.requestPointerLock(); });
document.addEventListener('pointerlockchange', () => {
  overlay.classList.toggle('hidden', document.pointerLockElement === document.body);
});
document.addEventListener('mousemove', e => {
  if (document.pointerLockElement !== document.body) return;
  camera.rotation.y -= e.movementX * 0.0022;
  camera.rotation.x -= e.movementY * 0.0022;
  camera.rotation.x = THREE.MathUtils.clamp(camera.rotation.x, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
});
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---- Assets ----
const loader = new GLTFLoader();
const load = url => new Promise((res, rej) => loader.load(url, res, undefined, rej));

const [mapGltf, gunGltf, skyGltf] = await Promise.all([
  load('./assets/map.glb'),
  load('./assets/gun/scene.gltf'),
  load('./assets/sky/scene.gltf'),
]);

// Map
const map = mapGltf.scene;
map.scale.setScalar(MAP_SCALE);
map.updateMatrixWorld(true);
map.traverse(o => {
  if (o.isMesh) {
    o.castShadow = true;
    o.receiveShadow = true;
    if (o.material.map) o.material.map.anisotropy = renderer.capabilities.getMaxAnisotropy();
  }
});
scene.add(map);
worldOctree.fromGraphNode(map);

const box = new THREE.Box3().setFromObject(map);
const size = box.getSize(new THREE.Vector3());
const center = box.getCenter(new THREE.Vector3());
console.log('map bounds', box.min.toArray(), box.max.toArray(), 'size', size.toArray());

// Spawn: sample a grid of downward rays, take the open floor spot closest to center
const ray = new THREE.Raycaster();
let best = null;
for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) {
  const x = center.x + i * size.x / 16, z = center.z + j * size.z / 16;
  ray.set(new THREE.Vector3(x, box.max.y + 5, z), new THREE.Vector3(0, -1, 0));
  const hit = ray.intersectObject(map, true)[0];
  if (!hit || hit.point.y > box.min.y + 0.5) continue; // skip roofs/crates
  const d = i * i + j * j;
  if (!best || d < best.d) best = { d, p: hit.point };
}
spawn.copy(best ? best.p : center).add(new THREE.Vector3(0, 0.05, 0));
resetPlayer();

// Sun shadow covers the whole map
const half = Math.max(size.x, size.z) / 2;
sun.position.copy(center).add(new THREE.Vector3(half * 0.6, half * 1.2, half * 0.4));
sun.target.position.copy(center);
Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: half * 4 });
sun.shadow.camera.updateProjectionMatrix();

// Sky: unlit dome that follows the camera
const sky = skyGltf.scene;
const skyBox = new THREE.Box3().setFromObject(sky);
const skyCenter = skyBox.getCenter(new THREE.Vector3());
const skyRadius = skyBox.getSize(new THREE.Vector3()).x / 2;
sky.traverse(o => {
  if (o.isMesh) {
    o.material = new THREE.MeshBasicMaterial({ map: o.material.map, side: THREE.DoubleSide, depthWrite: false, fog: false });
    o.renderOrder = -1;
    o.frustumCulled = false;
  }
});
const skyRoot = new THREE.Group();
sky.position.copy(skyCenter).negate();
skyRoot.add(sky);
skyRoot.scale.setScalar(SKY_SIZE / skyRadius);
scene.add(skyRoot);

// Gun: viewmodel attached to camera, ~0.6 m long, lower-right of view
const gun = gunGltf.scene;
const gunBox = new THREE.Box3().setFromObject(gun);
const gunLen = Math.max(...gunBox.getSize(new THREE.Vector3()).toArray());
gun.position.copy(gunBox.getCenter(new THREE.Vector3())).negate();
const gunRoot = new THREE.Group();
gunRoot.add(gun);
gunRoot.scale.setScalar(0.7 / gunLen);
// model's barrel already faces -Z (forward); arms trail back toward the camera
gunRoot.position.set(0.14, -0.24, -0.3);
gun.traverse(o => { if (o.isMesh) { o.castShadow = false; o.material.depthTest = true; } });
camera.add(gunRoot);

ready = true;
document.getElementById('title').textContent = 'Level 1';

// ---- Loop ----
const clock = new THREE.Clock();
const STEPS = 5;
let bob = 0;
const gunBase = gunRoot.position.clone();
function animate() {
  const dt = Math.min(0.05, clock.getDelta()) / STEPS;
  for (let i = 0; i < STEPS; i++) {
    if (document.pointerLockElement === document.body) controls(dt);
    updatePlayer(dt);
  }
  // weapon bob + sway
  const hSpeed = Math.hypot(velocity.x, velocity.z);
  bob += hSpeed * dt * STEPS * 1.6;
  const amt = onFloor ? Math.min(hSpeed / 6, 1) : 0;
  gunRoot.position.set(gunBase.x + Math.cos(bob) * 0.012 * amt, gunBase.y + Math.abs(Math.sin(bob)) * 0.015 * amt, gunBase.z);

  skyRoot.position.copy(camera.position);
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(animate);
window.__game = { camera, map, gunRoot, spawn, box };
