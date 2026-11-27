export const AU_KM = 149597870.7;
export const SOLAR_RADIUS_KM = 695700;
export const EARTH_RADIUS_KM = 6371;

export function orbitPoint(a, e, angle) {
  return [a * (Math.cos(angle) - e), 0, a * Math.sqrt(1 - e * e) * Math.sin(angle)];
}

function phase(name) {
  let hash = 2166136261;
  for (const character of name) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967296 * Math.PI * 2;
}

function positive(value, label) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be positive and finite`);
  return value;
}

export function asteroidBeltPositions(count = 3000) {
  const positions = new Float32Array(count * 3);
  let seed = 49831;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const radius = Math.sqrt(2.1 ** 2 + random() * (3.3 ** 2 - 2.1 ** 2));
    const angle = random() * Math.PI * 2;
    positions.set([radius * Math.cos(angle), (random() - 0.5) * 0.3, radius * Math.sin(angle)], i * 3);
  }
  return positions;
}

export function systemBodies(system) {
  if (!system?.star || !Array.isArray(system.planets)) throw new Error('Invalid system data');
  const ephemeris = system.name === 'Sol' ? system.ephemeris : null;
  const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (ephemeris && (typeof ephemeris.timestamp !== 'string' || !Number.isFinite(Date.parse(ephemeris.timestamp))
    || !ephemeris.planets || typeof ephemeris.planets !== 'object')) throw new Error('Invalid Solar ephemeris');
  if (ephemeris) {
    for (const name of ['Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune']) {
      const observed = ephemeris.planets[name];
      if (!observed || !vector(observed.position) || !Array.isArray(observed.orbit) || observed.orbit.length < 2
        || !observed.orbit.every(vector) || !['planet centre', 'system barycentre'].includes(observed.reference)) {
        throw new Error(`${name}: invalid ephemeris position or orbit`);
      }
    }
  }
  const starRadius = positive(system.star.radius, 'Star radius') * SOLAR_RADIUS_KM / AU_KM;
  const bodies = [{
    name: system.name, kind: 'star', type: system.star.category_label,
    radius: starRadius, parent: -1, position: [0, 0, 0], orbit: 0, eccentricity: 0,
    data: system.star,
  }];
  for (const planet of system.planets) {
    const orbit = positive(planet.a_au, `${planet.name} orbit`);
    const e = planet.e ?? 0;
    if (!Number.isFinite(e) || e < 0 || e >= 1) throw new Error(`${planet.name}: invalid eccentricity`);
    const observed = ephemeris && planet.provenance !== 'manual' && Object.hasOwn(ephemeris.planets, planet.name)
      ? ephemeris.planets[planet.name] : null;
    const index = bodies.length;
    bodies.push({
      name: planet.name, kind: 'planet', type: planet.type,
      radius: positive(planet.radius_rearth, `${planet.name} radius`) * EARTH_RADIUS_KM / AU_KM,
      parent: 0, position: observed ? [...observed.position] : orbitPoint(orbit, e, phase(planet.name)),
      orbit, eccentricity: e, ephemeris: observed ?? null, data: planet,
    });
    if (!Array.isArray(planet.moons)) throw new Error(`${planet.name}: missing moon list`);
    for (const moon of planet.moons) {
      const moonOrbit = positive(moon.a_km, `${moon.name} orbit`) / AU_KM;
      const offset = orbitPoint(moonOrbit, 0, phase(planet.name + moon.name));
      bodies.push({
        name: moon.name, kind: 'moon', type: planet.a_au > system.snow_line_au ? 'icy' : 'rocky',
        radius: positive(moon.radius_km, `${moon.name} radius`) / AU_KM,
        parent: index, position: offset.map((v, k) => v + bodies[index].position[k]),
        orbit: moonOrbit, eccentricity: 0, data: moon,
      });
    }
  }
  const extras = system.name === 'Sol' ? system.solarExtras : null;
  if (extras) {
    if (typeof extras.timestamp !== 'string' || !Number.isFinite(Date.parse(extras.timestamp))
      || !Array.isArray(extras.objects) || !Array.isArray(extras.unavailable)
      || !extras.unavailable.every(name => typeof name === 'string')) throw new Error('Invalid Solar object ephemerides');
    const names = new Set(bodies.map(body => body.name));
    for (const object of extras.objects) {
      if (typeof object.name !== 'string' || !object.name || !vector(object.position)
        || !['spacecraft', 'dwarf planet', 'asteroid', 'comet'].includes(object.kind)) {
        throw new Error('Invalid Solar object position');
      }
      let name = object.name;
      let suffix = 1;
      while (names.has(name)) name = `${object.name} (JPL ${suffix++})`;
      names.add(name);
      bodies.push({ name, kind: 'object', type: object.kind, radius: 0, parent: 0,
        position: [...object.position], orbit: 0, eccentricity: 0, data: object });
    }
  }
  return bodies;
}

export function displayRadius(body, bodies, distance, fov, height, trueScale) {
  if (body.kind === 'object') return distance * 2 * Math.tan(fov * Math.PI / 360) / height * 5;
  if (trueScale) return body.radius;
  let limit = body.orbit * (1 - body.eccentricity) * 0.12;
  const children = bodies.filter(b => b.kind !== 'object' && b.parent === bodies.indexOf(body));
  if (body.kind === 'star') limit = children.length
    ? Math.min(...children.map(b => b.orbit * (1 - b.eccentricity))) * 0.15 : body.radius * 8;
  if (body.kind === 'planet' && children.length) {
    limit = Math.min(limit, Math.min(...children.map(b => b.orbit)) * 0.25);
  }
  const pixelRadius = distance * 2 * Math.tan(fov * Math.PI / 360) / height * 7;
  return Math.max(body.radius, Math.min(limit, pixelRadius));
}
