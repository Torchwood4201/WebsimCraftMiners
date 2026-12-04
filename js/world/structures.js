// 1.9 - 1.11 structures: igloos, ocean monuments, woodland mansions and desert wells.
// Each one is laid out deterministically per grid cell and rasterised into every chunk it touches (like villages).
import { mulberry, chunkSeed } from './noise.js';
import { BIO } from './gen.js';

const CH = 128, SEA = 63;
const idx = (x, y, z) => x | (z << 4) | (y << 8);
// kind: cell size, spawn chance, salt, footprint radius, biome test
const KINDS = {
  igloo: { cell: 288, p: 0.55, salt: 21, r: 6, ok: b => b === BIO.ICE },
  well: { cell: 160, p: 0.35, salt: 22, r: 3, ok: b => b === BIO.DESERT },
  monument: { cell: 480, p: 0.6, salt: 23, r: 17, ok: b => b === BIO.DEEP },
  mansion: { cell: 512, p: 1, salt: 24, r: 16, ok: b => b === BIO.ROOFED, centre: true, tries: 40 },
  stronghold: { cell: 640, p: 1, salt: 25, r: 8, ok: b => b !== BIO.OCEAN && b !== BIO.DEEP && b !== BIO.FOCEAN && b !== BIO.RIVER && b !== BIO.FRIVER, centre: true, tries: 40 },
};
function siteIn(gen, kind, gx, gz) {
  const cache = gen.sites || (gen.sites = new Map()); const key = kind + gx + ',' + gz; if (cache.has(key)) return cache.get(key);
  const K = KINDS[kind], r = mulberry(chunkSeed(gen.seed, gx, gz, K.salt)); let s = null;
  if (r() < K.p) for (let t = 0; t < (K.tries || 4) && !s; t++) { const m = K.r + 16, x = gx * K.cell + m + ((r() * (K.cell - 2 * m)) | 0), z = gz * K.cell + m + ((r() * (K.cell - 2 * m)) | 0);
    if (K.ok(gen.biomeAt(x, z)) && (K.centre || (K.ok(gen.biomeAt(x + K.r, z + K.r)) && K.ok(gen.biomeAt(x - K.r, z - K.r))))) {
      const y = gen.surfaceAt(x, z);
      if (kind === 'monument' ? y < SEA - 12 && y > 20 : y > SEA - 1 && y < 110) s = { kind, x, y, z, seed: chunkSeed(gen.seed, gx, gz, K.salt + 100), dir: (r() * 4) | 0 }; } }
  cache.set(key, s); return s;
}
// nearest generated site of a kind (for /locate)
export function locateStructure(gen, kind, x, z, rings = 6) {
  const K = KINDS[kind]; if (!K) return null; const gx0 = Math.floor(x / K.cell), gz0 = Math.floor(z / K.cell); let best = null, bd = Infinity;
  for (let gx = gx0 - rings; gx <= gx0 + rings; gx++) for (let gz = gz0 - rings; gz <= gz0 + rings; gz++) { const s = siteIn(gen, kind, gx, gz); if (!s) continue; const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } }
  return best;
}
export const STRUCTURE_KINDS = Object.keys(KINDS);
// stronghold portal room floor: well underground; portal surface sits at floor + 3
export const strongholdFloor = s => Math.max(8, Math.min(30, s.y - 24));
function sitesNear(gen, cx, cz) {
  const out = [], x0 = cx * 16, z0 = cz * 16;
  for (const kind in KINDS) { const K = KINDS[kind], R = K.r + 2;
    for (let gx = Math.floor((x0 - R) / K.cell); gx <= Math.floor((x0 + 15 + R) / K.cell); gx++) for (let gz = Math.floor((z0 - R) / K.cell); gz <= Math.floor((z0 + 15 + R) / K.cell); gz++) {
      const s = siteIn(gen, kind, gx, gz); if (s && s.x + R >= x0 && s.x - R <= x0 + 15 && s.z + R >= z0 && s.z - R <= z0 + 15) out.push(s); } }
  return out;
}
// loot tables
function loot(r, table) { const items = new Array(27).fill(null); const n = 4 + ((r() * 5) | 0);
  for (let i = 0; i < n; i++) { const [id, a, b, dmg] = table[(r() * table.length) | 0]; items[(r() * 27) | 0] = { id, count: a + ((r() * (b - a + 1)) | 0), dmg: dmg || 0 }; } return items; }
const IGLOO_LOOT = [[260, 1, 3], [322, 1, 1], [370, 1, 1], [371, 1, 4], [296, 1, 3], [263, 1, 4], [270, 1, 1], [268, 1, 1]];
const MANSION_LOOT = [[331, 4, 9], [265, 1, 4], [266, 1, 4], [264, 1, 2], [297, 1, 3], [287, 1, 4], [352, 2, 6], [289, 1, 4], [341, 1, 3], [329, 1, 1], [322, 1, 1], [417, 1, 1], [325, 1, 1], [352, 1, 3], [2256, 1, 1], [2261, 1, 1]];

export function buildStructures(gen, cx, cz, blocks, meta, tiles) {
  const sites = sitesNear(gen, cx, cz); if (!sites.length) return;
  const ox = cx * 16, oz = cz * 16;
  const inside = (x, z) => x >= ox && z >= oz && x < ox + 16 && z < oz + 16;
  const set = (x, y, z, id, m = 0) => { if (!inside(x, z) || y < 1 || y >= CH) return; const k = idx(x - ox, y, z - oz); blocks[k] = id; meta[k] = m; if (tiles[k]) delete tiles[k]; };
  const get = (x, y, z) => inside(x, z) && y >= 0 && y < CH ? blocks[idx(x - ox, y, z - oz)] : -1;
  const chest = (x, y, z, m, items) => { set(x, y, z, 54, m); if (inside(x, z) && y > 0 && y < CH) tiles[idx(x - ox, y, z - oz)] = { items }; };
  const tile = (x, y, z, t) => { if (inside(x, z) && y > 0 && y < CH) tiles[idx(x - ox, y, z - oz)] = t; };
  const fill = (x0, y0, z0, x1, y1, z1, id, m = 0) => { for (let x = Math.max(x0, ox); x <= Math.min(x1, ox + 15); x++) for (let z = Math.max(z0, oz); z <= Math.min(z1, oz + 15); z++) for (let y = y0; y <= y1; y++) set(x, y, z, id, m); };
  // pillar down to solid ground (foundations on uneven terrain)
  const down = (x, y, z, id, m = 0) => { if (!inside(x, z)) return; for (let yy = y; yy > 1; yy--) { const b = get(x, yy, z); if (b !== 0 && !(b >= 8 && b <= 11) && b !== 18 && b !== 161 && b !== 31 && b !== 78 && b !== 106) break; set(x, yy, z, id, m); } };
  const spawns = []; const spawn = (t, x, y, z) => { if (inside(Math.floor(x), Math.floor(z))) spawns.push({ t, x, y, z }); };
  for (const s of sites) { const r = mulberry(s.seed); BUILD[s.kind](s, r, { set, get, fill, down, chest, spawn, tile }); }
  return spawns;
}

const BUILD = {
  // snow dome with an ice window, a short entrance tunnel to the south, and a furnished room
  igloo(s, r, { set, fill, down, chest }) {
    const { x: X, z: Z } = s, Y = s.y + 1;
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 7; dz++) { down(X + dx, Y - 1, Z + dz, 80); }
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = 0; dy <= 4; dy++) {
      const d = Math.hypot(dx / 4.4, dy / 4.2, dz / 4.4); const x = X + dx, y = Y + dy, z = Z + dz;
      if (d <= 1) set(x, y, z, d > 0.74 ? 80 : 0); }
    fill(X - 3, Y - 1, Z - 3, X + 3, Y - 1, Z + 3, 80);
    // floor carpet
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) if (Math.hypot(dx, dz) < 3.6) set(X + dx, Y, Z + dz, 171, 0);
    // windows
    set(X - 4, Y + 1, Z, 79); set(X + 4, Y + 1, Z, 79);
    // entrance tunnel (south)
    for (let dz = 4; dz <= 6; dz++) { for (const dx of [-1, 1]) for (let dy = 0; dy <= 2; dy++) set(X + dx, Y + dy, Z + dz, 80); set(X, Y + 2, Z + dz, 80); set(X, Y, Z + dz, 0); set(X, Y + 1, Z + dz, 0); }
    set(X, Y, Z + 4, 0); set(X, Y + 1, Z + 4, 0);
    // furniture: red bed along the west wall, crafting table, furnace, redstone torch light, loot chest
    set(X - 2, Y, Z + 1, 26, 0); set(X - 2, Y, Z, 26, 8);
    set(X + 2, Y, Z - 2, 58); set(X + 2, Y, Z - 1, 61, 1); set(X + 1, Y, Z - 3, 76, 5);
    chest(X - 2, Y, Z - 2, 0, loot(r, IGLOO_LOOT));
  },
  // sandstone well: water basin, four pillars and a slab roof
  // stronghold portal room, buried well below the surface: a ring of 12 end portal frames over a lava pool and a silverfish spawner
  stronghold(s, r, { set, fill, tile }) {
    const X = s.x, Z = s.z, F = strongholdFloor(s);
    const brick = () => { const v = r(); return [98, v < 0.2 ? 1 : v < 0.35 ? 2 : 0]; };
    for (let x = X - 5; x <= X + 5; x++) for (let z = Z - 7; z <= Z + 7; z++) for (let y = F; y <= F + 7; y++) {
      const wall = x === X - 5 || x === X + 5 || z === Z - 7 || z === Z + 7 || y === F || y === F + 7; if (wall) set(x, y, z, ...brick()); else set(x, y, z, 0); }
    // raised dais with the lava pool and the frame ring (frames face inward: 0 south, 1 west, 2 north, 3 east)
    fill(X - 3, F + 1, Z, X + 3, F + 2, Z + 6, 98);
    fill(X - 1, F + 2, Z + 2, X + 1, F + 2, Z + 4, 10);
    for (let i = -1; i <= 1; i++) { const eye = () => (r() < 0.1 ? 4 : 0);
      set(X + i, F + 3, Z + 1, 120, 0 | eye()); set(X + i, F + 3, Z + 5, 120, 2 | eye()); set(X - 2, F + 3, Z + 3 + i, 120, 3 | eye()); set(X + 2, F + 3, Z + 3 + i, 120, 1 | eye()); }
    for (let x = X - 1; x <= X + 1; x++) set(x, F + 1, Z - 1, 98);
    // lava falls along the side walls, the spawner by the steps
    fill(X - 4, F + 1, Z + 2, X - 4, F + 1, Z + 4, 10); fill(X + 4, F + 1, Z + 2, X + 4, F + 1, Z + 4, 10);
    set(X, F + 3, Z - 4, 52); tile(X, F + 3, Z - 4, { spawner: 'silverfish', delay: 20 }); fill(X - 1, F + 1, Z - 5, X + 1, F + 2, Z - 3, 98);
  },
  well(s, r, { set, fill, down }) {
    const { x: X, z: Z } = s, Y = s.y;
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) { down(X + dx, Y - 1, Z + dz, 24); fill(X + dx, Y + 1, Z + dz, X + dx, Y + 5, Z + dz, 0); set(X + dx, Y, Z + dz, 24); }
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { set(X + dx, Y + 1, Z + dz, dx || dz ? 24 : 9); if (!dx && !dz) { set(X, Y, Z, 9); set(X, Y - 1, Z, 9); } }
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) set(X + dx, Y + 1, Z + dz, 44);
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { set(X + dx, Y + 2, Z + dz, 24); set(X + dx, Y + 3, Z + dz, 24); }
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) set(X + dx, Y + 4, Z + dz, dx || dz ? 44 : 24);
  },
  // compact ocean monument: prismarine shell on stilts, corner towers, a lantern-lit central tower with a sponge room and the gold core
  monument(s, r, { set, get, fill, down, spawn }) {
    const { x: X, z: Z } = s, B = Math.min(s.y + 1, SEA - 22), R = 14, H = 9;
    const P = [168, 0], BR = [168, 1], DK = [168, 2];
    const water = (x0, y0, z0, x1, y1, z1) => fill(x0, y0, z0, x1, y1, z1, 9);
    // stilts
    for (let dx = -R; dx <= R; dx += 4) for (let dz = -R; dz <= R; dz += 4) down(X + dx, B - 1, Z + dz, ...P);
    // floor + walls + roof, hollowed with water
    fill(X - R, B, Z - R, X + R, B, Z + R, ...P);
    for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) {
      const edge = Math.abs(dx) === R || Math.abs(dz) === R, x = X + dx, z = Z + dz;
      for (let y = B + 1; y <= B + H; y++) set(x, y, z, ...(edge ? (y % 4 === 0 ? DK : BR) : [9, 0]));
      set(x, B + H + 1, z, ...(edge || (dx % 6 === 0 && dz % 6 === 0) ? DK : BR)); }
    // ceiling lanterns and a lantern grid on the floor
    for (let dx = -12; dx <= 12; dx += 6) for (let dz = -12; dz <= 12; dz += 6) { set(X + dx, B + H + 1, Z + dz, 169); set(X + dx, B, Z + dz, 169); }
    // south entrance
    water(X - 2, B + 1, Z + R, X + 2, B + 5, Z + R); for (let y = B + 1; y <= B + 6; y++) { set(X - 3, y, Z + R, ...DK); set(X + 3, y, Z + R, ...DK); } fill(X - 3, B + 6, Z + R, X + 3, B + 6, Z + R, ...DK);
    // corner towers
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const cx = X + sx * (R - 2), cz = Z + sz * (R - 2);
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let y = B + 1; y <= B + H + 5; y++) { const e = Math.abs(dx) === 2 || Math.abs(dz) === 2;
        set(cx + dx, y, cz + dz, ...(e ? (y === B + H + 5 ? DK : BR) : y === B + H + 5 ? [169, 0] : [9, 0])); } }
    // central tower (rises above the roof) with a stepped top
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) for (let y = B + 1; y <= B + H + 6; y++) { const e = Math.abs(dx) === 5 || Math.abs(dz) === 5;
      set(X + dx, y, Z + dz, ...(e ? (y % 3 === 0 ? DK : P) : [9, 0])); }
    fill(X - 5, B + H + 7, Z - 5, X + 5, B + H + 7, Z + 5, ...DK); fill(X - 3, B + H + 8, Z - 3, X + 3, B + H + 8, Z + 3, ...BR); set(X, B + H + 8, Z, 169);
    for (const [dx, dz] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) set(X + dx, B + H + 7, Z + dz, 169);
    // doorway into the tower and the upper sponge room floor
    water(X - 1, B + 1, Z + 5, X + 1, B + 3, Z + 5);
    fill(X - 4, B + H, Z - 4, X + 4, B + H, Z + 4, ...BR); water(X - 1, B + H, Z - 1, X + 1, B + H, Z + 1);
    for (let i = 0; i < 9; i++) { const dx = -4 + ((r() * 9) | 0), dz = -4 + ((r() * 9) | 0); set(X + dx, B + H + 1, Z + dz, 19, 1); }
    for (const [dx, dz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) set(X + dx, B + H + 5, Z + dz, 19, 1);
    // treasure: 8 gold blocks wrapped in dark prismarine
    fill(X - 2, B + 1, Z - 2, X + 1, B + 4, Z + 1, ...DK); fill(X - 1, B + 2, Z - 1, X, B + 3, Z, 41);
    // residents: three elder guardians (the top room and both wings) and a patrol of guardians in the hall
    spawn('elder_guardian', X + 0.5, B + H + 2, Z + 0.5); spawn('elder_guardian', X - 9 + 0.5, B + 3, Z + 0.5); spawn('elder_guardian', X + 9 + 0.5, B + 3, Z + 0.5);
    for (const [dx, dz] of [[-9, -9], [9, -9], [-9, 9], [9, 9], [0, -9], [0, 10]]) spawn('guardian', X + dx + 0.5, B + 2 + ((r() * 5) | 0), Z + dz + 0.5);
  },
  // woodland mansion (simplified): two storeys of dark oak and birch on a cobblestone base, windowed, with rooms, carpet and loot
  mansion(s, r, { set, fill, down, chest }) {
    const { x: X, z: Z } = s, Y = s.y + 1, W = 15, D = 11, F = 5; // half-size x / z, storey height
    const LOG = [162, 1], DOAK = [5, 5], BIRCH = [5, 2], COB = [4, 0];
    // foundation + clearing
    for (let dx = -W - 1; dx <= W + 1; dx++) for (let dz = -D - 1; dz <= D + 1; dz++) { down(X + dx, Y - 1, Z + dz, ...COB); fill(X + dx, Y, Z + dz, X + dx, Y + 2 * F + 9, Z + dz, 0); }
    fill(X - W, Y - 1, Z - D, X + W, Y - 1, Z + D, ...COB);
    for (let st = 0; st < 2; st++) { const y0 = Y + st * F;
      fill(X - W, y0, Z - D, X + W, y0, Z + D, ...BIRCH); // floor
      for (let dx = -W; dx <= W; dx++) for (let dz = -D; dz <= D; dz++) { const ex = Math.abs(dx) === W, ez = Math.abs(dz) === D; if (!ex && !ez) continue;
        for (let y = y0 + 1; y < y0 + F; y++) { const post = (ex && ez) || (ex && dz % 4 === 0) || (ez && dx % 4 === 0); const win = !post && (y === y0 + 2 || y === y0 + 3) && ((ex ? dz : dx) % 2 !== 0);
          set(X + dx, y, Z + dz, ...(post ? LOG : win ? [20, 0] : DOAK)); }
        set(X + dx, y0 + F, Z + dz, ...LOG); }
      // interior walls: a central corridor along x with rooms either side
      for (let dx = -W + 1; dx < W; dx++) for (const dz of [-2, 2]) for (let y = y0 + 1; y < y0 + F; y++) if (dx % 6 !== 0 || y > y0 + 2) set(X + dx, y, Z + dz, ...DOAK);
      for (const dx of [-9, -3, 3, 9]) for (const dz of [-D + 1, D - 1]) for (let k = 0; k < D - 3; k++) { const z = Z + (dz < 0 ? dz + k : dz - k); for (let y = y0 + 1; y < y0 + F; y++) set(X + dx, y, z, ...DOAK); }
      // carpets and lighting in each room
      for (let i = 0; i < 4; i++) for (const side of [-1, 1]) { const rx = X - W + 3 + i * 6, rz = Z + side * 6; const c = (r() * 16) | 0;
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) set(rx + dx, y0 + 1, rz + dz, 171, c);
        set(rx, y0 + F - 1, rz + side * 4, 50, side > 0 ? 4 : 3); }
      // corridor torches
      for (let dx = -W + 2; dx < W; dx += 5) set(X + dx, y0 + 3, Z - 1, 50, 3); }
    // second floor ceiling, attic roof (stepped), entrance and ladder
    fill(X - W, Y + 2 * F, Z - D, X + W, Y + 2 * F, Z + D, ...DOAK);
    for (let k = 0; k <= 6; k++) fill(X - W + k, Y + 2 * F + 1 + k, Z - D + k, X + W - k, Y + 2 * F + 1 + k, Z + D - k, ...DOAK);
    for (let y = Y + 1; y <= Y + 3; y++) for (let dx = -1; dx <= 1; dx++) set(X + dx, y, Z + D, 0, 0);
    set(X, Y, Z + D, ...COB); set(X - 2, Y + 2, Z + D + 1, 50, 3); set(X + 2, Y + 2, Z + D + 1, 50, 3);
    fill(X - 1, Y + F, Z - 1, X - 1, Y + F, Z - 1, 0); for (let y = Y + 1; y <= Y + F; y++) set(X - 1, y, Z - 1, 65, 3);
    // loot in two rooms per storey
    for (let st = 0; st < 2; st++) for (const [dx, dz, m] of [[-W + 2, -D + 1, 0], [W - 2, D - 1, 2]]) chest(X + dx, Y + st * F + 1, Z + dz, m, loot(r, MANSION_LOOT));
  },
};
