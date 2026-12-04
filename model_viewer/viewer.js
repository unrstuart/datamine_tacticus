import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search); // ?unit=&clip=&frame=&rx=&ry=&rz=
const FOV = 35;
const DEFAULT_ROTATION = { rx: 20, ry: -20, rz: 0 };

const stage = document.querySelector('main');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
stage.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 500);
const pivot = new THREE.Group(); // rotates about the origin, which is the model's centre
pivot.rotation.order = 'XYZ';
scene.add(pivot);

const ambient = new THREE.AmbientLight(0xffffff);
const directional = new THREE.DirectionalLight(0xffffff);
const point = new THREE.PointLight(0xffffff);
const rim = new THREE.DirectionalLight(0xbfd4ff); // from behind, to pick the outline out of the background
scene.add(ambient, directional, point, rim);
for (const light of [directional, point]) {
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    light.shadow.bias = -0.0005;
    light.shadow.radius = 3;
}

// metal has no colour of its own: it needs surroundings to reflect
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// catches the model's shadow; turns with the model, as if the camera were moving around both
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.35 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
pivot.add(floor);

const TONE_MAPPING = { neutral: THREE.NeutralToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, none: THREE.NoToneMapping };

const loader = new GLTFLoader();
let units = [];
let model = null; // { root, mixer, clips, radius }
let action = null;
let fps = 30;
let frames = 1;
let frame = 0;
let playing = false;
let elapsed = 0;
let loadToken = 0;

// ---------------------------------------------------------------- view and light

const num = id => Number($(id).value);

function show(id, text) {
    $(id + 'Out').textContent = text;
}

function applyView() {
    camera.position.set(0, 0, num('distance'));
    camera.lookAt(0, 0, 0);
    pivot.rotation.set(...['rx', 'ry', 'rz'].map(id => THREE.MathUtils.degToRad(num(id))));
    show('distance', num('distance').toFixed(2));
    for (const id of ['rx', 'ry', 'rz']) show(id, num(id) + '°');
}

function applyLight() {
    const isPoint = $('lightType').value === 'point';
    const radius = model?.radius ?? 1;
    const az = THREE.MathUtils.degToRad(num('azimuth'));
    const el = THREE.MathUtils.degToRad(num('elevation'));
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const reach = num('lightDistance') * radius;

    directional.visible = !isPoint;
    point.visible = isPoint;
    directional.position.copy(dir).multiplyScalar(radius * 5);
    directional.intensity = num('intensity');
    point.position.copy(dir).multiplyScalar(reach);
    point.intensity = num('intensity') * reach * reach; // inverse-square: same brightness at the centre at any distance
    ambient.intensity = num('ambient');
    rim.position.set(-dir.x, Math.abs(dir.y) * 0.5 + 0.3, -Math.abs(dir.z) - 0.5).multiplyScalar(radius * 5);
    rim.intensity = num('rim');
    scene.environmentIntensity = num('environment');

    // shadow volumes sized to the model
    Object.assign(directional.shadow.camera, { left: -radius * 1.6, right: radius * 1.6, top: radius * 1.6, bottom: -radius * 1.6, near: radius, far: radius * 10 });
    Object.assign(point.shadow.camera, { near: radius * 0.05, far: radius * 12 });
    for (const light of [directional, point]) {
        light.shadow.camera.updateProjectionMatrix();
        light.shadow.normalBias = radius * 0.01;
    }
    show('rim', num('rim').toFixed(1));
    show('environment', num('environment').toFixed(2));

    $('lightDistanceRow').style.display = isPoint ? '' : 'none';
    show('intensity', num('intensity').toFixed(1));
    show('azimuth', num('azimuth') + '°');
    show('elevation', num('elevation') + '°');
    show('lightDistance', num('lightDistance').toFixed(1) + '×');
    show('ambient', num('ambient').toFixed(1));
}

function applyRendering() {
    renderer.toneMapping = TONE_MAPPING[$('toneMapping').value];
    renderer.toneMappingExposure = num('exposure');
    show('exposure', num('exposure').toFixed(2));
    const shadows = $('shadows').checked;
    directional.castShadow = point.castShadow = shadows;
    floor.visible = shadows;
}

/** Swap every material between its full set of maps and the plain matte base colour. */
function applyMaps() {
    const on = $('maps').checked;
    model?.materials.forEach((full, m) => {
        for (const key of ['normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) m[key] = on ? full[key] : null;
        m.roughness = on ? full.roughness : 1;
        m.metalness = on ? full.metalness : 0;
        m.emissive.copy(on ? full.emissive : new THREE.Color(0));
        m.needsUpdate = true;
    });
}

function applyBackground() {
    const h = num('hue') / 360;
    const s = num('sat') / 100;
    const v = num('val') / 100;
    const channel = n => {
        const k = (n + h * 6) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    const colour = new THREE.Color().setRGB(channel(5), channel(3), channel(1), THREE.SRGBColorSpace);
    renderer.setClearColor(colour);
    show('hue', num('hue') + '°');
    show('sat', num('sat') + '%');
    show('val', num('val') + '%');
    $('hex').value = '#' + colour.getHexString();
}

function resetView() {
    for (const [id, v] of Object.entries(DEFAULT_ROTATION)) $(id).value = params.get(id) ?? v;
    const radius = model?.radius ?? 1;
    const fit = (radius / Math.sin(THREE.MathUtils.degToRad(FOV / 2))) * 1.05;
    Object.assign($('distance'), { min: (radius * 1.2).toFixed(2), max: (radius * 12).toFixed(2) });
    $('distance').value = fit;
    applyView();
}

// ---------------------------------------------------------------- animation

const realTimePause = () => Math.max(10, Math.round(1000 / fps));

function setFrame(i) {
    frame = Math.min(Math.max(i, 0), frames - 1);
    if (action) {
        action.time = Math.min(frame / fps, action.getClip().duration);
        model.mixer.update(0);
    }
    $('frame').value = frame;
    show('frame', `${frame + 1}/${frames}`);
}

function setPlaying(on) {
    playing = on;
    elapsed = 0;
    $('play').textContent = on ? 'Pause' : 'Play';
}

function step(delta) {
    setPlaying(false);
    setFrame((frame + delta + frames) % frames);
}

function selectClip(name) {
    if (!model) return;
    setPlaying(false);
    // stopping restores the rest pose; clips leave out the bones that never leave it
    model.mixer.stopAllAction();
    const clip = model.clips.find(c => c.name === name) ?? model.clips[0];
    action = null;
    fps = 30;
    frames = 1;
    if (clip) {
        const steps = clip.tracks.filter(t => t.times.length > 1).map(t => t.times[1] - t.times[0]);
        if (steps.length) fps = Math.round(1 / Math.min(...steps));
        frames = Math.round(clip.duration * fps) + 1;
        action = model.mixer.clipAction(clip);
        action.play();
        $('clip').value = clip.name;
    }
    $('frame').max = frames - 1;
    // keep a pause the user chose; follow the clip's own rate otherwise
    if (!$('pause').dataset.chosen) $('pause').value = realTimePause();
    show('pause', $('pause').value);
    setFrame(0);
    const { detail, verts } = model.unit;
    $('status').textContent = (clip ? `${clip.name}: ${frames} frames at ${fps} fps (${clip.duration.toFixed(2)} s)` : 'no animations')
        + ` · ${detail} detail, ${verts.toLocaleString()} vertices`;
}

// ---------------------------------------------------------------- loading

function dispose(root, materials) {
    // maps switched off are no longer on the material, so take them from the saved originals too
    materials?.forEach(full => Object.values(full).forEach(v => v?.isTexture && v.dispose()));
    root.traverse(o => {
        o.geometry?.dispose();
        for (const m of [o.material].flat().filter(Boolean)) {
            Object.values(m).forEach(v => v?.isTexture && v.dispose());
            m.dispose();
        }
        o.skeleton?.dispose();
    });
}

// necroChronomancer spells it Idle_01
const idleClip = clips => clips.find(c => c.name.toLowerCase() === 'idle_01') ?? clips[0];

/** Bounding box of the posed model (skinned vertices where the bones put them). */
function posedBox(root) {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    root.traverse(o => {
        if (!o.isMesh) return;
        if (o.isSkinnedMesh) {
            o.skeleton.update();
            o.computeBoundingBox();
            box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
        } else {
            box.expandByObject(o);
        }
    });
    return box;
}

async function loadUnit(id, clipName) {
    const unit = units.find(u => u.id === id);
    if (!unit) return;
    const token = ++loadToken;
    $('status').textContent = `loading ${unit.name}…`;
    let gltf;
    try {
        gltf = await loader.loadAsync(`./build/units/${unit.stem}.glb`);
    } catch (e) {
        $('status').textContent = `could not load ${unit.stem}: ${e.message}`;
        return;
    }
    if (token !== loadToken) return dispose(gltf.scene); // a later pick finished first

    setPlaying(false);
    if (model) {
        model.mixer.stopAllAction();
        pivot.remove(model.root);
        dispose(model.root, model.materials);
    }
    action = null;

    const inner = gltf.scene;
    inner.scale.setScalar(unit.scale);
    const materials = new Map(); // material -> what it was loaded with
    inner.traverse(o => {
        if (!o.isMesh) return;
        o.frustumCulled = false; // animation moves vertices outside the rest-pose bounds
        o.castShadow = o.receiveShadow = true;
        const m = o.material;
        const { normalMap, roughnessMap, metalnessMap, aoMap, emissiveMap, roughness, metalness } = m;
        materials.set(m, { normalMap, roughnessMap, metalnessMap, aoMap, emissiveMap, roughness, metalness, emissive: m.emissive.clone() });
    });
    const root = new THREE.Group(); // holds the offset that puts the model's centre on the origin
    root.add(inner);
    const mixer = new THREE.AnimationMixer(inner);

    // centre and size come from the first idle frame, and stay put whatever clip plays
    const idle = idleClip(gltf.animations);
    if (idle) {
        mixer.clipAction(idle).play();
        mixer.update(0);
    }
    const box = posedBox(root);
    mixer.stopAllAction();
    root.position.copy(box.getCenter(new THREE.Vector3())).negate();
    pivot.add(root);

    const size = box.getSize(new THREE.Vector3());
    model = { unit, root, mixer, materials, clips: gltf.animations, radius: size.length() / 2 || 1 };
    floor.position.y = -size.y / 2;
    floor.scale.setScalar(model.radius * 40);
    applyMaps();

    $('clip').replaceChildren(...gltf.animations.map(c => new Option(c.name, c.name)));
    resetView();
    applyLight();
    selectClip(clipName ?? idleClip(gltf.animations)?.name);
}

function fillUnits() {
    const query = $('search').value.trim().toLowerCase();
    const current = $('unit').value;
    const groups = [['Characters', false], ['Machines of War', true]].map(([label, mow]) => {
        const group = document.createElement('optgroup');
        group.label = label;
        group.append(...units
            .filter(u => u.mow === mow && `${u.name} ${u.faction} ${u.id}`.toLowerCase().includes(query))
            .map(u => new Option(`${u.name} (${u.faction})`, u.id)));
        return group;
    });
    $('unit').replaceChildren(...groups.filter(g => g.children.length));
    if ([...$('unit').options].some(o => o.value === current)) $('unit').value = current;
    else $('unit').selectedIndex = -1;
}

// ---------------------------------------------------------------- input

$('search').addEventListener('input', fillUnits);
$('search').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !$('unit').options.length) return;
    $('unit').selectedIndex = 0;
    loadUnit($('unit').value);
});
$('unit').addEventListener('change', () => loadUnit($('unit').value));
$('clip').addEventListener('change', () => selectClip($('clip').value));
$('play').addEventListener('click', () => {
    if (!playing && !$('loop').checked && frame === frames - 1) setFrame(0);
    setPlaying(!playing);
});
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
$('frame').addEventListener('input', () => {
    setPlaying(false);
    setFrame(num('frame'));
});
$('pause').addEventListener('input', () => {
    $('pause').dataset.chosen = '1';
    show('pause', $('pause').value);
});
$('realtime').addEventListener('click', () => {
    delete $('pause').dataset.chosen;
    $('pause').value = realTimePause();
    show('pause', $('pause').value);
});
for (const id of ['distance', 'rx', 'ry', 'rz']) $(id).addEventListener('input', applyView);
for (const id of ['lightType', 'intensity', 'azimuth', 'elevation', 'lightDistance', 'ambient', 'rim', 'environment']) $(id).addEventListener('input', applyLight);
for (const id of ['toneMapping', 'exposure', 'shadows']) $(id).addEventListener('input', applyRendering);
$('maps').addEventListener('change', applyMaps);
for (const id of ['hue', 'sat', 'val']) $(id).addEventListener('input', applyBackground);
applyRendering();
applyBackground();
$('resetView').addEventListener('click', resetView);

window.addEventListener('keydown', e => {
    if (['INPUT', 'SELECT'].includes(e.target.tagName)) return; // those use the keys themselves
    if (e.key === ' ') $('play').click();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else return;
    e.preventDefault();
});
// a clicked button keeps focus, and space would press it again on top of the shortcut
document.addEventListener('click', e => e.target.tagName === 'BUTTON' && e.target.blur());

const canvas = renderer.domElement;
const wrap = deg => ((((deg + 180) % 360) + 360) % 360) - 180;
let drag = null;
canvas.addEventListener('pointerdown', e => {
    drag = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag = { x: e.clientX, y: e.clientY };
    if (e.shiftKey) {
        $('rz').value = wrap(num('rz') - dx * 0.5);
    } else {
        $('ry').value = wrap(num('ry') + dx * 0.5);
        $('rx').value = wrap(num('rx') + dy * 0.5);
    }
    applyView();
});
canvas.addEventListener('pointerup', () => (drag = null));
canvas.addEventListener('pointercancel', () => (drag = null));
canvas.addEventListener('wheel', e => {
    e.preventDefault();
    $('distance').value = num('distance') * Math.exp(e.deltaY * 0.001);
    applyView();
}, { passive: false });

new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = stage;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
}).observe(stage);

// ---------------------------------------------------------------- main loop

let last = performance.now();
renderer.setAnimationLoop(now => {
    const delta = Math.min(now - last, 250); // don't race ahead after the tab was hidden
    last = now;
    if (playing && frames > 1) {
        elapsed += delta;
        const pause = num('pause');
        const advance = Math.floor(elapsed / pause);
        if (advance > 0) {
            elapsed -= advance * pause;
            let next = frame + advance;
            if (next >= frames) {
                if ($('loop').checked) next %= frames;
                else {
                    next = frames - 1;
                    setPlaying(false);
                }
            }
            setFrame(next);
        }
    }
    renderer.render(scene, camera);
});

try {
    const response = await fetch('./build/units.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    units = (await response.json()).units;
    fillUnits();
    const first = units.find(u => u.id === params.get('unit')) ?? units.find(u => u.id === 'astarTerminator') ?? units[0];
    $('unit').value = first.id;
    await loadUnit(first.id, params.get('clip'));
    if (params.has('frame')) setFrame(Number(params.get('frame')));
} catch (e) {
    $('status').textContent = `no models: run model_viewer/build_models.py first (${e.message})`;
}
