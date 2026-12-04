// The ender dragon: circles the pillars, charges the player, perches on the exit-portal pillar,
// heals from the nearest end crystal and smashes through any block that is not End-proof
import { END_TOP, openExitPortal } from '../world/end.js';

const PROOF = new Set([0, 7, 49, 101, 119, 120, 121, 122, 8, 9, 10, 11]);
const PERCH = [0.5, END_TOP + 5, 0.5];
const rnd = (a, b) => a + Math.random() * (b - a);
const angDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

function newWaypoint(m) { const a = Math.random() * Math.PI * 2, r = rnd(30, 60); m.wp = [Math.cos(a) * r, END_TOP + rnd(18, 38), Math.sin(a) * r]; }

export function dragonTick(m, g, mgr) {
  if (m.hurtTime > 0) m.hurtTime--; if (m.invuln > 0) m.invuln--;
  const p = g.player, w = m.world; m.pFlap = m.flap || 0;
  // death: rise slowly in a shower of explosions, drop experience, then open the exit portal
  if (m.deathTime) {
    m.deathTime++; m.flap = m.pFlap + 0.02; m.y += 0.1; m.mx = m.my = m.mz = 0;
    if (m.deathTime % 2 === 0) g.particles.fx('explode', m.x + rnd(-4, 4), m.y + rnd(-2, 4), m.z + rnd(-4, 4));
    if (m.deathTime % 20 === 0) g.sound('explode', m, 2, 0.6 + Math.random() * 0.3);
    const first = !(g.dragonFight && g.dragonFight.st.prev), total = first ? 12000 : 500;
    if (m.deathTime > 150 && m.deathTime % 5 === 0) g.spawnXP(m.x, m.y, m.z, Math.floor(total * 0.08));
    if (m.deathTime >= 200) { g.spawnXP(m.x, m.y, m.z, Math.floor(total * 0.2)); m.dead = true; if (g.dragonFight) g.dragonFight.dragonDied(m); g.sound('mob:ender_dragon_death', m, 3, 1); }
    return;
  }
  m.flap = m.pFlap + (m.phase === 'perch' ? 0.035 : 0.07 + Math.min(0.05, Math.abs(m.my) * 0.1));
  if (Math.floor(m.flap) !== Math.floor(m.pFlap)) g.sound('mob:dragon_wings', m, 2, 0.8 + Math.random() * 0.3);
  if (m.age % 160 === 0 && Math.random() < 0.6) g.sound('mob:ender_dragon', m, 3, 0.8 + Math.random() * 0.3);
  // heal from the nearest crystal (its beam is drawn by the renderer)
  if (m.healer && (m.healer.dead || Math.hypot(m.healer.x - m.x, m.healer.y - m.y, m.healer.z - m.z) > 32)) m.healer = null;
  if (m.age % 10 === 0) {
    if (!m.healer) { let best = 32; for (const c of mgr.mobs) if (c.T.crystal && !c.dead) { const d = Math.hypot(c.x - m.x, c.y - m.y, c.z - m.z); if (d < best) { best = d; m.healer = c; } } }
    if (m.healer && m.hp < m.T.hp) m.hp++;
  }
  const hunt = !p.dead && !p.creative && Math.hypot(p.x - m.x, p.z - m.z) < 150;
  if (!m.phase) { m.phase = 'hold'; newWaypoint(m); m.nextAttack = m.age + 200; }
  let tgt = m.wp, speed = 0.55, steer = 0.05;
  switch (m.phase) {
    case 'hold':
      if (!m.wp || Math.hypot(m.wp[0] - m.x, m.wp[1] - m.y, m.wp[2] - m.z) < 8) newWaypoint(m);
      if (hunt && m.age > m.nextAttack && Math.random() < 0.02) { m.phase = 'charge'; m.phaseT = 0; g.sound('mob:ender_dragon', m, 4, 0.7); }
      else if (m.age > 600 && Math.random() < 1 / (500 + 120 * mgr.mobs.filter(c => c.T.crystal).length)) { m.phase = 'land'; }
      tgt = m.wp; break;
    case 'charge':
      tgt = [p.x, p.y + 1, p.z]; speed = 0.9; steer = 0.09;
      if (++m.phaseT > 120 || !hunt || Math.hypot(p.x - m.x, p.y - m.y, p.z - m.z) < 3) { m.phase = 'hold'; newWaypoint(m); m.nextAttack = m.age + 200 + Math.random() * 300; }
      break;
    case 'land': {
      tgt = PERCH; const d = Math.hypot(PERCH[0] - m.x, PERCH[1] - m.y, PERCH[2] - m.z); speed = Math.min(0.55, 0.12 + d * 0.02);
      if (d < 1.2) { m.phase = 'perch'; m.phaseT = 0; m.perchDmg = 0; m.x = PERCH[0]; m.y = PERCH[1]; m.z = PERCH[2]; } break; }
    case 'perch': {
      m.mx = m.my = m.mz = 0; m.phaseT++;
      if (!p.dead) m.yaw += angDiff(m.yaw, Math.atan2(-(p.x - m.x), -(p.z - m.z))) * 0.05;
      // head swipe at anyone standing in front of it
      const hx = m.x - Math.sin(m.yaw) * 5, hz = m.z - Math.cos(m.yaw) * 5;
      if (m.phaseT % 20 === 0 && !p.dead && !p.creative && Math.hypot(p.x - hx, p.z - hz) < 4 && Math.abs(p.y - m.y) < 4) { if (p.damage(10, 'dragon')) { const a = Math.atan2(p.x - m.x, p.z - m.z); p.mx += Math.sin(a) * 1.2; p.mz += Math.cos(a) * 1.2; p.my += 0.4; } }
      if (m.phaseT > 240 || (m.perchDmg || 0) >= 25) { m.phase = 'takeoff'; m.wp = [rnd(-10, 10), END_TOP + 30, rnd(-10, 10)]; }
      return; }
    case 'takeoff': tgt = m.wp; speed = 0.4; if (m.y > END_TOP + 22) { m.phase = 'hold'; newWaypoint(m); m.nextAttack = m.age + 100; } break;
  }
  // steer toward the target, flying straight through the air
  const dx = tgt[0] - m.x, dy = tgt[1] - m.y, dz = tgt[2] - m.z, d = Math.hypot(dx, dy, dz) || 1;
  m.mx += (dx / d * speed - m.mx) * steer; m.my += (dy / d * speed * 0.6 - m.my) * steer; m.mz += (dz / d * speed - m.mz) * steer;
  m.x += m.mx; m.y += m.my; m.z += m.mz; if (m.y < 10) m.y = 10;
  const sp = Math.hypot(m.mx, m.mz); if (sp > 0.02) m.yaw += angDiff(m.yaw, Math.atan2(-m.mx, -m.mz)) * 0.12;
  m.pitchA = Math.max(-0.5, Math.min(0.5, m.my * 0.8));
  // ram the player
  if (!p.dead && !p.creative && m.age % 10 === 0 && Math.abs(p.x - m.x) < 3.5 && Math.abs(p.z - m.z) < 3.5 && p.y > m.y - 2.5 && p.y < m.y + 3) {
    if (p.damage(10, 'dragon')) { const a = Math.atan2(p.x - m.x, p.z - m.z); p.mx += Math.sin(a) * 1.4; p.mz += Math.cos(a) * 1.4; p.my += 0.5; } }
  // smash through anything that isn't End-proof
  if (m.age % 2 === 0) { const x0 = Math.floor(m.x - 2.5), y0 = Math.floor(m.y - 1), z0 = Math.floor(m.z - 2.5); let broke = false;
    for (let x = x0; x <= x0 + 5; x++) for (let y = y0; y <= y0 + 3; y++) for (let z = z0; z <= z0 + 5; z++) { if (y < 1 || y > 127) continue; const b = w.getBlock(x, y, z); if (!PROOF.has(b)) { w.setBlock(x, y, z, 0, 0); broke = true; } }
    if (broke) g.particles.fx('explode', m.x, m.y + 1, m.z); }
}

// per-End fight state, kept in the world info so a killed dragon stays dead
export class DragonFight {
  constructor(g) { this.g = g; this.st = g.info.endFight || (g.info.endFight = { killed: false, prev: false }); this.dragon = null; this.delay = 60; this.portalOk = false; }
  tick() {
    const g = this.g, w = g.world, mgr = g.mobs; if (!w || w.dim !== 1 || g.loadingWorld) return;
    if (this.dragon && this.dragon.dead) this.dragon = null;
    if (!this.dragon) this.dragon = mgr.mobs.find(m => m.type === 'ender_dragon' && !m.dead) || null;
    if (!this.st.killed && !this.dragon && w.getChunk(0, 0) && --this.delay <= 0) {
      this.dragon = mgr.spawn('ender_dragon', 0.5, END_TOP + 40, 0.5); if (this.st.hp > 0) this.dragon.hp = this.st.hp; this.delay = 200; }
    if (this.dragon && !this.dragon.deathTime && g.tickCount % 20 === 0) this.st.hp = this.dragon.hp;
    if (this.st.killed && !this.portalOk && w.getChunk(0, 0)) { this.portalOk = true; if (w.getBlock(1, END_TOP + 1, 0) !== 119) openExitPortal(w, false); }
  }
  // destroying the crystal that is healing the dragon hurts it
  crystalLost(c) { const d = this.dragon; if (d && d.healer === c && !d.deathTime) { d.healer = null; d.hp -= 10; d.hurtTime = 10; this.g.sound('mob:ender_dragon', d, 4, 1.2); if (d.hp <= 0) d.die(this.g, 'explosion'); } }
  dragonDied() { const first = !this.st.prev; this.st.killed = true; this.st.prev = true; this.st.hp = 0; this.dragon = null; openExitPortal(this.g.world, first); this.g.achievements.unlock?.('theEnd'); }
}
