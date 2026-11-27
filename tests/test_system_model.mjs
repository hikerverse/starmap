import assert from 'node:assert/strict';
import { AU_KM, SOLAR_RADIUS_KM, EARTH_RADIUS_KM, systemBodies, orbitPoint, displayRadius,
  asteroidBeltPositions } from '../static/system-model.js';

const data = {
  name: 'Test star', star: { radius: 1, category_label: 'Main sequence' }, snow_line_au: 2.7,
  planets: [{
    name: 'Earth-like', type: 'terrestrial', a_au: 1, e: 0.1, radius_rearth: 1,
    moons: [{ name: 'Test moon', a_km: 384400, radius_km: 1737.4 }],
  }, { name: 'Giant', type: 'gas_giant', a_au: 5, e: 0, radius_rearth: 10, moons: [] }],
};
const bodies = systemBodies(data);
assert.equal(bodies.length, 4);
assert.equal(bodies[0].radius, SOLAR_RADIUS_KM / AU_KM);
assert.equal(bodies[1].radius, EARTH_RADIUS_KM / AU_KM);
assert.equal(bodies[2].radius, 1737.4 / AU_KM);
assert.equal(bodies[2].parent, 1);
assert.ok(Math.abs(Math.hypot(...bodies[2].position.map((v, k) => v - bodies[1].position[k]))
  - 384400 / AU_KM) < 1e-12);
assert.deepEqual(systemBodies(data).map(b => b.position), bodies.map(b => b.position));
assert.deepEqual(orbitPoint(1, 0.1, 0), [0.9, 0, 0]);
assert.ok(Math.abs(orbitPoint(1, 0.1, Math.PI)[0] + 1.1) < 1e-12);
for (const body of bodies) {
  assert.equal(displayRadius(body, bodies, 100, 50, 900, true), body.radius);
  assert.ok(displayRadius(body, bodies, 100, 50, 900, false) >= body.radius);
}
assert.ok(displayRadius(bodies[1], bodies, 100, 50, 900, false) <= bodies[2].orbit * 0.25);
assert.ok(displayRadius(bodies[2], bodies, 100, 50, 900, false) <= bodies[2].orbit * 0.12);
const solarNames = ['Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];
const ephemeris = { timestamp: '2026-11-27T00:00:00Z', planets: Object.fromEntries(solarNames.map(name =>
  [name, { position: [1, 2, 3], orbit: [[0, 0, 0], [1, 2, 3]], reference: 'system barycentre' }])) };
const sol = { ...data, name: 'Sol', planets: [{ ...data.planets[0], name: 'Earth' }], ephemeris };
const solarBodies = systemBodies(sol);
assert.deepEqual(solarBodies[1].position, [1, 2, 3]);
assert.deepEqual(solarBodies[1].ephemeris.orbit, [[0, 0, 0], [1, 2, 3]]);
const manualSol = { ...sol, planets: [{ ...sol.planets[0], provenance: 'manual' }] };
assert.equal(systemBodies(manualSol)[1].ephemeris, null);
assert.deepEqual(systemBodies(manualSol)[1].position, systemBodies({ ...manualSol, ephemeris: null })[1].position);
assert.ok(Math.abs(Math.hypot(...solarBodies[2].position.map((v, k) => v - solarBodies[1].position[k]))
  - 384400 / AU_KM) < 1e-12);
assert.throws(() => systemBodies({ ...sol, ephemeris: { ...ephemeris,
  planets: { ...ephemeris.planets, Earth: { ...ephemeris.planets.Earth, position: [NaN, 0, 0] } } } }));
assert.throws(() => systemBodies({ ...sol, ephemeris: { ...ephemeris, planets: {} } }));
assert.deepEqual(systemBodies({ ...sol, name: 'Other' })[1].position,
  systemBodies({ ...sol, name: 'Other', ephemeris: null })[1].position);
const extras = { timestamp: ephemeris.timestamp, unavailable: [], objects: [
  { name: 'Voyager 1', kind: 'spacecraft', position: [150, 5, 0] },
  { name: 'Earth', kind: 'asteroid', position: [2, 0, 0] },
] };
const extraBodies = systemBodies({ ...sol, solarExtras: extras });
assert.deepEqual(extraBodies.at(-2).position, [150, 5, 0]);
assert.equal(extraBodies.at(-1).name, 'Earth (JPL 1)');
assert.equal(displayRadius(extraBodies.at(-2), extraBodies, 10, 50, 900, true),
  displayRadius(extraBodies.at(-2), extraBodies, 10, 50, 900, false));
assert.equal(displayRadius(extraBodies[0], extraBodies, 10, 50, 900, false),
  displayRadius(bodies[0], bodies, 10, 50, 900, false));
assert.throws(() => systemBodies({ ...sol, solarExtras: { ...extras, objects: [
  { name: 'bad', kind: 'comet', position: [NaN, 0, 0] },
] } }));
assert.equal(systemBodies({ ...data, solarExtras: extras }).length, bodies.length);
const belt = asteroidBeltPositions(100);
assert.deepEqual(belt, asteroidBeltPositions(100));
for (let i = 0; i < belt.length; i += 3) {
  const radius = Math.hypot(belt[i], belt[i + 2]);
  assert.ok(radius >= 2.1 && radius <= 3.3 && Math.abs(belt[i + 1]) <= 0.15);
}
for (const invalid of [
  null, { ...data, star: { radius: NaN } },
  { ...data, planets: [{ ...data.planets[0], e: 1 }] },
  { ...data, planets: [{ ...data.planets[0], radius_rearth: 0 }] },
  { ...data, planets: [{ ...data.planets[0], a_au: Infinity }] },
  { ...data, planets: [{ ...data.planets[0], moons: [{ name: 'Broken', radius_km: 1, a_km: 0 }] }] },
]) assert.throws(() => systemBodies(invalid));
console.log('System model tests passed.');
