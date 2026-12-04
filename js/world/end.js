// The End: one floating end-stone island over the void, a ring of obsidian pillars topped with end crystals,
// and the (inactive) bedrock exit portal at the origin
import { Octaves, mulberry, chunkSeed } from './noise.js';
const CH = 128, idx = (x, y, z) => x | (z << 4) | (y << 8);
export const END_TOP = 60; // island surface at the origin; exit portal floor
const PILLAR_R = 42;

export function endPillars(seed) {
  const r = mulberry((seed ^ 0xe2d0) >>> 0), order = [...Array(10).keys()];
  for (let i = 9; i > 0; i--) { const j = (r() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
  return order.map((k, i) => { const a = 2 * (-Math.PI + Math.PI / 10 * i);
    return { x: Math.floor(PILLAR_R * Math.cos(a)), z: Math.floor(PILLAR_R * Math.sin(a)), r: 2 + ((k / 3) | 0), h: 76 + k * 3, caged: k === 1 || k === 2 }; });
}

export class EndGenerator {
  constructor(seed) { this.seed = (seed ^ 0x3e9d) >>> 0; const r = mulberry(this.seed); this.n = new Octaves(r, 4); this.pillars = endPillars(seed); }
  generate(cx, cz) {
    const blocks = new Uint8Array(16 * 16 * CH), meta = new Uint8Array(16 * 16 * CH), biomes = new Uint8Array(256).fill(1);
    const ox = cx * 16, oz = cz * 16, spawns = [];
    const set = (x, y, z, id) => { x -= ox; z -= oz; if (x < 0 || z < 0 || x > 15 || z > 15 || y < 0 || y >= CH) return; blocks[idx(x, y, z)] = id; };
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const wx = ox + x, wz = oz + z, d = Math.hypot(wx, wz); if (d > 110) continue;
      const a = Math.atan2(wz, wx), R = 74 + this.n.n2(Math.cos(a) * 1.3 + 7, Math.sin(a) * 1.3) * 22; if (d >= R) continue;
      const f = d / R, top = END_TOP + Math.round(this.n.n2(wx / 40, wz / 40) * 3 * Math.min(1, d / 24) - Math.pow(f, 4) * 6);
      const bot = Math.round(top - 3 - (1 - f * f) * 38 + this.n.n2(wx / 12 + 40, wz / 12) * 4);
      for (let y = Math.max(1, bot); y <= top; y++) blocks[idx(x, y, z)] = 121;
    }
    // obsidian pillars (bedrock cap, a crystal on top, two of them caged in iron bars)
    for (const P of this.pillars) {
      if (P.x + P.r + 2 < ox || P.x - P.r - 2 > ox + 15 || P.z + P.r + 2 < oz || P.z - P.r - 2 > oz + 15) continue;
      for (let x = P.x - P.r; x <= P.x + P.r; x++) for (let z = P.z - P.r; z <= P.z + P.r; z++) if ((x - P.x) ** 2 + (z - P.z) ** 2 <= P.r * P.r + 1) for (let y = 40; y <= P.h; y++) set(x, y, z, 49);
      set(P.x, P.h, P.z, 7);
      if (P.caged) for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 0; y <= 3; y++)
        if (Math.abs(x) === 2 || Math.abs(z) === 2 || y === 3) set(P.x + x, P.h + 1 + y, P.z + z, 101);
      if (P.x >= ox && P.x < ox + 16 && P.z >= oz && P.z < oz + 16) spawns.push({ t: 'end_crystal', x: P.x + 0.5, y: P.h + 1, z: P.z + 0.5 });
    }
    // exit portal: bedrock bowl with a central pillar (the portal itself opens once the dragon dies)
    if (ox <= 4 && ox + 15 >= -4 && oz <= 4 && oz + 15 >= -4) for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
      const d = Math.hypot(x, z); if (d > 3.6) continue;
      set(x, END_TOP, z, 7); set(x, END_TOP + 1, z, d > 2.5 ? 7 : 0); for (let y = END_TOP + 2; y <= END_TOP + 5; y++) set(x, y, z, 0);
      if (x === 0 && z === 0) for (let y = END_TOP + 1; y <= END_TOP + 4; y++) set(0, y, 0, 7);
    }
    return { blocks, meta, biomes, spawns: spawns.length ? spawns : null, tiles: {} };
  }
}
// light the exit portal and set the dragon egg on its pillar (after the dragon dies)
export function openExitPortal(w, egg) {
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (Math.hypot(x, z) <= 2.5 && (x || z)) w.setBlock(x, END_TOP + 1, z, 119, 0);
  if (egg && !w.getBlock(0, END_TOP + 5, 0)) w.setBlock(0, END_TOP + 5, 0, 122, 0);
}
