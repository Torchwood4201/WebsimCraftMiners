// A locally controlled survival agent that acts in the shared world.
import * as THREE from 'three';
import { buildModel } from './models.js';
import { pose, lightCurve } from '../engine/playermodel.js';
import { Player } from './player.js';
import { makeItemObject } from './entity.js';
import { raycast } from '../engine/physics.js';
import { blocks as BLOCKS, SOLID } from '../world/blocks.js';
import { items } from '../inventory/items.js';
import { smeltResult } from '../inventory/crafting.js';
import { applyPotion, potionType, isSplash } from '../inventory/potions.js';
import { ACTION_TOKEN_TYPES, ACTION_TRAINING, ALEX_MODEL_CONFIG, STAGE_TOKEN, SURVIVAL_GOALS, buildBlockKnowledge, describeBlocks, findLearningReference, formatActionInput, parseActionProposal, readEncyclopedia } from './alex-learning.js';
import { LocalLanguageModel } from './local-llm.js';

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// Guide progression mapped to this project's classic item IDs and world height.
const ENCYCLOPEDIA_PROGRESSION = {
  toolTiers: { woodenPick: 270, stonePick: 274, ironPick: 257, diamondPick: 278, goldPick: 285 },
  mining: { coalOre: 16, ironOre: 15, ironMaxY: 64, diamondMaxY: 16 },
};
export class MinecraftFriend {
  constructor(game, { controlsPlayer = false } = {}) {
    this.game = game; this.name = 'Alex';
    this.controlsPlayer = controlsPlayer;
    this.actor = controlsPlayer ? game.player : new Player();
    this.actor.creative = !!game.player.creative;
    const carried = controlsPlayer ? null : game.friendCarry;
    if (carried) this.actor.load(carried);
    if (!controlsPlayer) Object.assign(this.actor, { x: game.player.x + 1.5, y: Math.max(1, game.player.y), z: game.player.z + 1.5, dead: false, health: Math.max(1, this.actor.health || 20) });
    game.friendCarry = null;
    this.actor.px = this.actor.x; this.actor.py = this.actor.y; this.actor.pz = this.actor.z;
    this.model = null; this.heldId = -1; this.heldObject = null; this.action = null; this.mineProgress = 0; this.moveStallTicks = 0;
    this.actionTicks = 0; this.homeBuild = null; this.homeBuilt = !!game.info.friendBuildState?.homeBuilt;
    this.thinkingTicks = 0; this.nextThoughtAction = null;
    this.handbook = null; this.localModel = null; this.localThought = '';
    this.milestones = new Set(); this.leavesCleared = 0; this.shelterPlaced = 0;
    this.skippedStages = new Set(); this.stageWatch = { stage: null, since: 0 }; this.modelAudit = { agree: 0, override: 0 };
    this.knownBlocks = buildBlockKnowledge(BLOCKS);
    this.blockFacts = new Map(this.knownBlocks.map(block => [block.id, block]));
    this.blockKnowledge = describeBlocks(this.knownBlocks);
    this.knowledge = Object.freeze({ blocks: this.knownBlocks });
    this.handbookReady = readEncyclopedia().then(async book => {
      this.handbook = book;
      this.knowledge = Object.freeze({ handbook: this.handbook, blocks: this.knownBlocks });
      // Keep the full attached knowledge in the language-model corpus, then
      // fine-tune its next-character objective on balanced, compact action
      // examples so each state fits inside one recurrent training window.
      this.localModel = new LocalLanguageModel(`${this.handbook}\n\n${ACTION_TRAINING}`, {
        ...ALEX_MODEL_CONFIG, actionTraining: ACTION_TRAINING,
      });
      await this.localModel.training;
      return this.localModel;
    }).catch(error => {
      console.error('Alex could not load the attached local encyclopedia:', error);
      return null;
    });
  }

  tick() {
    const g = this.game, a = this.actor, p = g.player, world = g.world;
    if (!p || !world) return;
    if (a.dead) {
      const spawn = this.controlsPlayer ? (a.bedSpawn || a.spawn || [a.x, a.y, a.z]) : [p.x + 1.5, p.y, p.z + 1.5];
      Object.assign(a, { dead: false, health: 20, x: spawn[0], y: spawn[1], z: spawn[2], mx: 0, my: 0, mz: 0 });
      a.px = a.x; a.py = a.y; a.pz = a.z; a.pyaw = a.yaw; this.action = null;
    }
    a.pyaw = a.yaw;
    if (this.action && ++this.thinkingTicks >= 20) {
      this.thinkingTicks = 0;
      this.nextThoughtAction = this._localAction();
    }
    let input = {};
    if (this.action) input = this._stepAction(this.action) || {};
    else {
      this.action = this.nextThoughtAction || this._localAction();
      this.nextThoughtAction = null;
      this.thinkingTicks = 0;
    }
    const actionAtStart = this.action, oldX = a.x, oldZ = a.z;
    a.tick(world, input);
    if (actionAtStart && this.action === actionAtStart && actionAtStart.type === 'move') {
      if (Math.hypot(a.x - oldX, a.z - oldZ) < 0.008) this.moveStallTicks++;
      else this.moveStallTicks = 0;
      if (this.moveStallTicks >= 25) {
        this.action = null; this.moveStallTicks = 0;
        this.exploreTarget = null;
      }
    } else this.moveStallTicks = 0;
    if (!this.action && !g.changingDim) {
      this.action = this.nextThoughtAction || this._localAction();
      this.nextThoughtAction = null;
      this.thinkingTicks = 0;
      this.actionTicks = 0; this.mineProgress = 0;
    }
    this._collectNearby();
    this._recordMilestones();
  }

  _observe() {
    const a = this.actor, p = this.game.player, w = this.game.world;
    const blocks = [];
    for (let y = Math.floor(a.y) - 1; y <= Math.floor(a.y) + 5; y++)
      for (let x = Math.floor(a.x) - 5; x <= Math.floor(a.x) + 5; x++)
        for (let z = Math.floor(a.z) - 5; z <= Math.floor(a.z) + 5; z++) {
          const id = w.getBlock(x, y, z); if (!id) continue;
          const facts = this.blockFacts?.get(id) || null;
          blocks.push({ x, y, z, block: facts?.name || String(id), id, facts, d: Math.round(Math.hypot(x - a.x, y - a.y, z - a.z)) });
        }
    blocks.sort((u, v) => u.d - v.d);
    const resourceIds = new Set([1, 2, 3, 15, 17, 18, 31, 59, 60, 61, 62, 162, 161]);
    const resourceBlocks = blocks.filter(block => resourceIds.has(block.id));
    const seenResources = new Set(resourceBlocks.map(block => `${block.x},${block.y},${block.z}`));
    for (let y = Math.floor(a.y) - 20; y <= Math.floor(a.y) + 5; y++)
      for (let x = Math.floor(a.x) - 10; x <= Math.floor(a.x) + 10; x++)
        for (let z = Math.floor(a.z) - 10; z <= Math.floor(a.z) + 10; z++) {
          const id = w.getBlock(x, y, z), key = `${x},${y},${z}`;
          if (!id || seenResources.has(key) || !resourceIds.has(id)) continue;
          const facts = this.blockFacts?.get(id) || null;
          resourceBlocks.push({ x, y, z, id, block: facts?.name || String(id), facts, d: Math.round(Math.hypot(x - a.x, y - a.y, z - a.z)) });
        }
    resourceBlocks.sort((u, v) => u.d - v.d);
    // Keep every carried registry item visible to local retrieval/planning
    // with the capabilities the game itself assigns to it.
    const inventory = a.inv.slots.filter(Boolean).map(s => {
      const item=items[s.id]||{};
      return {id:s.id,name:item.name||'item '+s.id,count:s.count,dmg:s.dmg||0,food:item.food||0,sat:item.sat||0,poison:item.poison||0,
        tool:item.tool||null,level:item.level||0,damage:item.damage||0,durability:item.durability||0,armor:item.armorPts||0,
        fuel:item.fuel||0,block:item.block??item.places??null,potion:!!item.potion,egg:!!item.egg,record:item.record||null};
    });
    const mobs = this.game.mobs.mobs.filter(m => !m.deathTime && Math.hypot(m.x - a.x, m.z - a.z) < 12)
      .slice(0, 16).map(m => ({ mob: m.type, x: Math.floor(m.x), y: Math.floor(m.y), z: Math.floor(m.z), hostile: !!m.hostile, hp: Math.ceil(m.hp), damage: m.T?.attack || 0, ranged: !!m.T?.ranged, explosive: m.type === 'creeper', flies: !!m.T?.flies, swims: !!m.T?.swims, neutral: !!m.T?.neutral }));
    const drops = this.game.entities.filter(e => e.type === 'item' && Math.hypot(e.x - a.x, e.z - a.z) < 8)
      .slice(0, 8).map(e => ({ item: items[e.stack.id]?.name || String(e.stack.id), count: e.stack.count, x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }));
    const bx = Math.floor(a.x), by = Math.floor(a.y + 1), bz = Math.floor(a.z);
    return {
      alex: { x: Math.floor(a.x), y: Math.floor(a.y), z: Math.floor(a.z), health: a.health, food: a.food, inventory,
        armor:a.inv.armor.filter(Boolean).map(s=>({id:s.id,name:items[s.id]?.name,count:s.count})) },
      player: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), distance: Math.round(Math.hypot(p.x - a.x, p.z - a.z)) },
      dayTime: ((this.game.time % 24000) + 24000) % 24000,
      surroundings: { blockLight: w.getBlockLight(bx, by, bz), skyLight: w.getSky(bx, by, bz), ground: BLOCKS[w.getBlock(bx, by - 1, bz)]?.name || 'air' },
      nearbyBlocks: blocks.slice(0, 32),
      resourceBlocks,
      knownBlocks: this.knownBlocks || [], nearbyMobs: mobs, nearbyDrops: drops,
      furnaces: blocks.filter(b => b.id === 61 || b.id === 62).map(b => {
        const tile = w.getTile(b.x, b.y, b.z); return { x: b.x, y: b.y, z: b.z, input: tile?.slots?.[0] || null, output: tile?.slots?.[2] || null, burning: (tile?.burn || 0) > 0 };
      }),
      currentAction: this.action,
    };
  }

  // Alex's from-scratch language model is the sole source of action choices.
  // This adapter only resolves symbolic targets and validates game commands.
  _localAction() {
    const a = this.actor;
    const observation = this._observe();
    const referenceQuery = a.food < 14 ? 'food hunger Kill animals for food Cook everything' :
      !a.inv.count(17) && !a.inv.count(162) ? 'punching trees Collect logs' :
      !a.inv.count(4) ? 'Mine stone Gather cobblestone' : 'craft tools mining farming shelter combat';
    if (referenceQuery !== this._referenceQuery || !this.learningReference) {   // the handbook is large: search only when the question changes
      this._referenceQuery = referenceQuery;
      this.learningReference = findLearningReference(this.handbook, referenceQuery);
    }
    if (!this.localModel?.ready) return { type: 'wait', ticks: 20 };

    const closestThreat = observation.nearbyMobs.filter(mob => mob.hostile)
      .map(mob => ({ ...mob, distance: Math.hypot(mob.x - a.x, mob.z - a.z) }))
      .sort((u, v) => u.distance - v.distance)[0];
    const stage = this._survivalStage(observation, closestThreat);
    this._watchStage(stage);
    this.localStage = stage;
    if (stage !== this.lastLoggedStage) {
      this.lastLoggedStage = stage;
      const threatState = closestThreat ? `${closestThreat.mob}@${closestThreat.distance.toFixed(1)}` : 'none';
      console.info(`[Alex] stage=${stage} localModel=true health=${a.health} food=${a.food} threat=${threatState}`);
    }
    const modelState = { stage };
    const modelToken = this.localModel.generate(formatActionInput(modelState), 1, 0, Object.keys(ACTION_TOKEN_TYPES)).trim()[0];
    // Guardrail: the model proposes, but an answer that disagrees with what this
    // situation was trained to produce is replaced (and counted) so one bad
    // prediction can never wedge Alex.
    const token = modelToken === STAGE_TOKEN[stage] ? modelToken : STAGE_TOKEN[stage];
    if (token === modelToken) this.modelAudit.agree++;
    else if (++this.modelAudit.override === 1 || this.modelAudit.override % 50 === 0)
      console.warn(`[Alex] model chose '${modelToken}' for ${stage}; using '${token}' (overrides so far: ${this.modelAudit.override})`);
    const actionType = ACTION_TOKEN_TYPES[token];
    this.localThought = actionType ? JSON.stringify({ type: actionType }) : '';
    const proposal = parseActionProposal(this.localThought);
    if (!proposal) return { type: 'wait', ticks: 20 };

    let action = proposal;
    if (proposal.type === 'eat') {
      const edible = a.inv.slots.some(slot => slot && items[slot.id]?.food && !items[slot.id]?.poison);
      if (!edible && a.food < 16) {
        const animal = observation.nearbyMobs.filter(mob => ['pig','cow','chicken','mooshroom'].includes(mob.mob))
          .sort((u,v) => Math.hypot(u.x-a.x,u.z-a.z)-Math.hypot(v.x-a.x,v.z-a.z))[0];
        action = animal ? { type:'attack', target:animal.mob } : this._explore();
      }
    } else if (proposal.type === 'escape' && closestThreat) {
      const dx = a.x - closestThreat.x, dz = a.z - closestThreat.z, distance = Math.hypot(dx, dz) || 1;
      action = { type: 'move', x: a.x + dx / distance * 9, y: a.y, z: a.z + dz / distance * 9 };
    } else if (proposal.type === 'attack_nearest' && closestThreat && closestThreat.distance < 8) {
      action = { type: 'attack', target: closestThreat.mob };
    } else if (proposal.type === 'gather_wood') {
      const target = observation.resourceBlocks.find(block => block.id === 17 || block.id === 162);
      action = target && { type: 'mine', x: target.x, y: target.y, z: target.z };
    } else if (proposal.type === 'search_wood') {
      const target = observation.resourceBlocks.find(block => [17, 162, 18, 161].includes(block.id));
      action = target ? { type: 'mine', x: target.x, y: target.y, z: target.z } : this._explore();
    } else if (proposal.type === 'clear_leaves') {
      const target = observation.resourceBlocks.find(block => [18, 161].includes(block.id));
      action = target && { type: 'mine', x: target.x, y: target.y, z: target.z };
    } else if (proposal.type.startsWith('craft_')) {
      const craftIds = { craft_planks: 5, craft_table: 58, craft_sticks: 280, craft_wood_axe: 271,
        craft_wood_pickaxe: 270, craft_stone_axe: 275, craft_stone_pickaxe: 274, craft_furnace: 61,
        craft_bed: 355, craft_iron_armor: [306, 307, 308, 309] };
      const ids = craftIds[proposal.type];
      if (Array.isArray(ids)) {
        const missing = ids.find(id => !a.inv.armor.some(item => item?.id === id) && !a.inv.count(id));
        action = missing ? { type: 'craft', id: missing } : { type: 'wait', ticks: 20 };
      } else if (proposal.type === 'craft_furnace' && a.inv.count(61)) {
        const spot = this._freeSpot();
        action = spot ? { type: 'place', id: 61, ...spot } : this._explore();
      } else action = ids ? { type: 'craft', id: ids } : null;
    } else if (proposal.type === 'gather_stone') {
      const target = observation.resourceBlocks.find(block => block.id === 1);
      action = target ? { type: 'mine', x: target.x, y: target.y, z: target.z } : this._explore();
    } else if (proposal.type === 'mine_iron') {
      const target = observation.resourceBlocks.find(block => block.id === 15);
      action = target ? { type: 'mine', x: target.x, y: target.y, z: target.z } : this._mineDown();
    } else if (proposal.type === 'smelt_iron') {
      // nearbyBlocks is only the 32 closest blocks (mostly ground), so use the full furnace list,
      // and walk toward a furnace that is in scan range but not yet within reach.
      const furnace = observation.furnaces[0];
      const far = observation.resourceBlocks.find(block => block.id === 61 || block.id === 62);
      action = furnace ? { type: 'smelt', id: 15, x: furnace.x, y: furnace.y, z: furnace.z }
        : far ? { type: 'move', x: far.x + 0.5, y: far.y, z: far.z + 0.5 } : this._explore();
    } else if (proposal.type === 'hunt_wool') {
      const sheep = observation.nearbyMobs.filter(mob => mob.mob === 'sheep')
        .sort((u, v) => Math.hypot(u.x-a.x,u.z-a.z)-Math.hypot(v.x-a.x,v.z-a.z))[0];
      action = sheep ? { type: 'attack', target: 'sheep' } : this._explore();
    } else if (proposal.type === 'farm') {
      action = this._farmAction(observation);
    } else if (proposal.type === 'build_shelter') {
      action = this._shelterAction(observation);
    } else if (proposal.type === 'wait_night') {
      action = { type: 'wait', ticks: 40 };
    }
    return action && this._validModelAction(action, observation) ? action : { type: 'wait', ticks: 20 };
  }

  _survivalStage(observation, threat) {
    const a = this.actor, inv = a.inv, blocks = observation.resourceBlocks;
    const count = id => inv.count(id);
    const has = id => count(id) > 0;
    const hasTool = tool => inv.slots.some(slot => slot && items[slot.id]?.tool === tool);
    const tableNearby = this._hasCraftingTable();
    const day = observation.dayTime;
    const skip = name => this.skippedStages.has(name);
    if (threat && threat.distance < 5) return 'DANGER';
    if (threat && day >= 12541 && day <= 23458) return 'HOSTILE';
    if (a.food < 16 && (inv.slots.some(slot => slot && items[slot.id]?.food && !items[slot.id]?.poison) || a.food < 14)) return 'HUNGRY';
    const logs = count(17) + count(162);
    if (logs < 4 && count(5) < 36) return blocks.some(block => [17, 162].includes(block.id)) ? 'WOOD' : 'WOOD_SEARCH';
    if (this.leavesCleared < 12 && !skip('CLEAR_LEAVES') && blocks.some(block => [18, 161].includes(block.id) && block.d <= 4)) return 'CLEAR_LEAVES';
    if (count(5) < 24) return 'PLANKS';
    if (!tableNearby) return 'TABLE';
    if (count(280) < 3) return 'STICKS';
    if (!has(271) && !has(275)) return 'WOOD_AXE';
    if (!hasTool('pickaxe')) return 'WOOD_PICK';
    if (count(5) < 36 && logs < 4) return blocks.some(block => [17,162].includes(block.id)) ? 'WOOD' : 'WOOD_SEARCH';
    if (count(5) < 36) return 'PLANKS';
    if (!this.homeBuilt && !skip('SHELTER')) return 'SHELTER';
    if (!this.milestones.has('farm_seeded') && !skip('FARM')) return 'FARM';
    if (count(35) < 3 && !skip('WOOL')) return 'WOOL';
    if (!has(355) && !skip('BED')) return 'BED';
    if (!has(274) && count(4) < 3) return 'STONE';
    if (!has(275) && count(4) >= 3) return 'STONE_AXE';
    if (!has(274) && count(4) >= 3) return 'STONE_PICK';
    const furnace = blocks.find(block => block.id === 61 || block.id === 62);
    if (!furnace) return has(61) ? 'FURNACE' : count(4) >= 8 ? 'FURNACE' : 'STONE';
    const furnaceTile = this.game.world.getTile(furnace.x, furnace.y, furnace.z);
    if (count(15) || furnaceTile?.slots?.[0] || furnaceTile?.slots?.[2]) return 'SMELT';
    if (count(15) + count(265) < 24) return 'IRON';
    if (count(265) < 24) return 'IRON';
    if (inv.armor.filter(Boolean).length < 4) return 'ARMOR';
    if (!this.milestones.has('night_hostile_kill')) {
      if (day < 12541 || day > 23458) return 'NIGHT_WAIT';
      return 'HOSTILE';
    }
    return 'DONE';
  }

  // Anti-deadlock: if a non-critical stage drags on for ~5 minutes of game time
  // without finishing, skip it so Alex keeps progressing toward the later goals.
  _watchStage(stage) {
    const now = this.game.tickCount || 0, watch = this.stageWatch;
    if (watch.stage !== stage) { watch.stage = stage; watch.since = now; return; }
    const limit = { CLEAR_LEAVES: 1200, SHELTER: 3600, FARM: 6000, WOOL: 6000, BED: 3600 }[stage];
    if (limit && now - watch.since > limit && !this.skippedStages.has(stage)) {
      this.skippedStages.add(stage);
      console.warn(`[Alex] stage ${stage} made no progress for ${limit} ticks; skipping it`);
    }
  }

  // A free, supported tile next to Alex (not inside his body) for placing a block.
  _freeSpot() {
    const a = this.actor, w = this.game.world, y = Math.floor(a.y);
    const offsets = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1],[2,0],[-2,0],[0,2],[0,-2]];
    for (const [dx, dz] of offsets) {
      const x = Math.floor(a.x) + dx, z = Math.floor(a.z) + dz;
      if (w.getBlock(x, y, z) || !SOLID[w.getBlock(x, y - 1, z)]) continue;
      if (Math.abs(x + 0.5 - a.x) < 0.8 && Math.abs(z + 0.5 - a.z) < 0.8) continue;
      return { x, y, z };
    }
    return null;
  }

  _explore() {
    const a = this.actor;
    if (!this.exploreTarget || Math.hypot(this.exploreTarget.x-a.x, this.exploreTarget.z-a.z) < 1.2) {
      const dirs = [[9,0],[0,9],[-9,0],[0,-9],[7,7],[-7,7],[-7,-7],[7,-7]];
      this.exploreIndex = ((this.exploreIndex || 0) + 1) % dirs.length;
      const [dx,dz] = dirs[this.exploreIndex];
      this.exploreTarget = { x:a.x+dx, y:a.y, z:a.z+dz };
    }
    return { type:'move', ...this.exploreTarget };
  }

  _mineDown() {
    const a=this.actor,w=this.game.world,x=Math.floor(a.x),y=Math.floor(a.y)-1,z=Math.floor(a.z);
    if (y <= 11) return this._explore();
    const floor=w.getBlock(x,y,z);
    if (floor && ![7,8,9,10,11,49].includes(floor)) return {type:'mine',x,y,z};
    return {type:'wait',ticks:8};
  }

  _farmAction(observation) {
    const a = this.actor, w = this.game.world, inv = a.inv;
    const tallGrass = observation.resourceBlocks.find(block => block.id === 31);
    if (!inv.count(295) && tallGrass) return { type: 'mine', x: tallGrass.x, y: tallGrass.y, z: tallGrass.z };
    if (!inv.count(290) && (inv.count(5) >= 2 || inv.count(4) >= 2)) return { type: 'craft', id: inv.count(4) >= 2 ? 291 : 290 };
    const crops = observation.resourceBlocks.find(block => block.id === 59);
    if (crops && inv.count(295) >= 4) return { type: 'mine', x: crops.x, y: crops.y, z: crops.z };
    for (let x = Math.floor(a.x)-2; x <= Math.floor(a.x)+2; x++) for (let z = Math.floor(a.z)-2; z <= Math.floor(a.z)+2; z++) {
      const soil = w.getBlock(x, Math.floor(a.y)-1, z);
      if ((soil === 2 || soil === 3) && !w.getBlock(x, Math.floor(a.y), z)) return { type: 'till', x, y: Math.floor(a.y)-1, z };
      if (soil === 60 && inv.count(295) > 0) return { type: 'place', id: 295, x, y: Math.floor(a.y), z };
    }
    return this._explore();
  }

  _shelterAction() {
    const a = this.actor, w = this.game.world;
    if (this.homeBuilt && !this.shelterWork?.length) return { type:'wait', ticks:20 };
    const x0 = Math.floor(a.x), y0 = Math.floor(a.y)-1, z0 = Math.floor(a.z);
    const material = a.inv.count(5) ? 5 : a.inv.count(3) ? 3 : 2;
    this.shelterWork ||= [];
    if (!this.shelterOrigin) {
      this.shelterOrigin = [x0, y0, z0];
      for (let y=0;y<3;y++) for (let x=-1;x<=1;x++) for (let z=-1;z<=1;z++) {
        if (y===0 || y===2 || Math.abs(x)===1 || Math.abs(z)===1) {
          if (y===1 && x===0 && z===-1) continue;
          this.shelterWork.push([x0+x,y0+y,z0+z]);
        }
      }
    }
    while (this.shelterWork.length) {
      const [x,y,z] = this.shelterWork.shift();
      if (w.getBlock(x,y,z)) continue;
      return { type:'place', id:material, x,y,z };
    }
    this.homeBuilt = true; this.shelterOrigin = null; this._mark('built_shelter'); return { type:'wait', ticks:20 };
  }

  _validModelAction(action, observation) {
    const a = this.actor, inv = a.inv, w = this.game.world;
    const number = value => Number.isFinite(value);
    if (action.type === 'eat') return a.food < 18 && inv.slots.some(slot => slot && items[slot.id]?.food && !items[slot.id]?.poison);
    if (action.type === 'attack') return this.game.mobs.mobs.some(mob => !mob.dead && !mob.deathTime && mob.type === action.target &&
      (mob.hostile || (mob.type === 'sheep' && inv.count(35) < 3) || (['pig','cow','chicken','mooshroom'].includes(mob.type) && a.food < 16)) &&
      Math.hypot(mob.x - a.x, mob.z - a.z) < 12);
    if (action.type === 'craft') return Number.isInteger(action.id) && [5, 50, 58, 61, 268, 270, 271, 272, 274, 275, 278, 280, 290, 291, 297, 306, 307, 308, 309, 355].includes(action.id);
    if (action.type === 'smelt') return Number.isInteger(action.id) && observation.furnaces.some(block =>
      Math.hypot(block.x - a.x, block.y - a.y, block.z - a.z) <= 6 && (() => {
        const tile=w.getTile(block.x,block.y,block.z);
        return !!(tile?.slots?.[0] || tile?.slots?.[2] || inv.slots.some(slot => slot && (!action.id || slot.id === action.id) && smeltResult(slot)));
      })());
    if (action.type === 'mine') {
      if (![action.x, action.y, action.z].every(number) || ![action.x, action.y, action.z].every(Number.isInteger) ||
          Math.hypot(action.x - a.x, action.z - a.z) > 12) return false;
      const id = w.getBlock(action.x, action.y, action.z), facts = this.blockFacts?.get(id);
      if (!id || !facts || facts.hardness < 0) return false;
      const bestLevel = Math.max(0, ...inv.slots.filter(Boolean).map(slot => items[slot.id]).filter(item => item?.tool === facts.tool).map(item => item.level || 0));
      return !facts.tool || bestLevel >= facts.level;
    }
    if (action.type === 'move') return [action.x, action.y, action.z].every(number) && Math.hypot(action.x - a.x, action.z - a.z) <= 12;
    if (action.type === 'idle') return true;
    if (action.type === 'wait') return Number.isFinite(action.ticks) && action.ticks >= 1 && action.ticks <= 40;
    if (action.type === 'till') return Number.isInteger(action.x) && Number.isInteger(action.y) && Number.isInteger(action.z) &&
      [2,3].includes(w.getBlock(action.x,action.y,action.z)) && Math.hypot(action.x-a.x,action.z-a.z) <= 12;
    if (action.type === 'place') return Number.isInteger(action.id) && Number.isInteger(action.x) && Number.isInteger(action.y) && Number.isInteger(action.z) &&
      inv.count(action.id) > 0 && Math.hypot(action.x-a.x,action.z-a.z) <= 6;
    return false;
  }

  _equipBestWeapon() {
    const inv=this.actor.inv;
    let best=-1, score=-Infinity;
    for(let i=0;i<inv.slots.length;i++) {
      const stack=inv.slots[i], item=stack&&items[stack.id];
      if(!item||!['sword','axe'].includes(item.tool)) continue;
      const durability=item.durability?Math.max(0,1-(stack.dmg||0)/item.durability):1;
      const value=(item.damage||0)+(item.tool==='sword'?1:0)+durability*0.15;
      if(value>score) {score=value;best=i;}
    }
    if(best>=0) inv.selected=best;
  }

  _hasCraftingTable() {
    if (this.actor.inv.count(58)) return true;
    const a = this.actor, w = this.game.world;
    for (let x = Math.floor(a.x) - 4; x <= Math.floor(a.x) + 4; x++)
      for (let y = Math.floor(a.y) - 2; y <= Math.floor(a.y) + 3; y++)
        for (let z = Math.floor(a.z) - 4; z <= Math.floor(a.z) + 4; z++)
          if (w.getBlock(x, y, z) === 58) return true;
    return false;
  }

  _stepAction(act) {
    const a = this.actor, g = this.game, p = g.player, w = g.world;
    if (++this.actionTicks > 240) return this._finishAction();
    if (act.type === 'wait') return this.actionTicks >= act.ticks ? this._finishAction() : {};
    if (act.type === 'travel_end') {
      this.action = null;
      if (g.world.dim === 0 && !g.changingDim) g.changeDimension(1);
      return {};
    }
    if (act.type === 'craft') { this._craft(act.id); return this._finishAction(); }
    if (act.type === 'smelt') { this._smelt(act); return this._finishAction(); }
    if (act.type === 'eat') { this._eat(act.id); return this._finishAction(); }
    if (act.type === 'sleep') {
      const now=((g.time%24000)+24000)%24000;
      if(now>=12541&&now<=23458&&!g.mobs.hostileNear(act.x,act.y,act.z,8)) {
        g.player=a; try { g.sleep(act); } finally { g.player=p; }
      }
      return this._finishAction();
    }
    if (act.type === 'potion') {
      const stack=a.inv.slots[act.slot];
      if(stack?.id===373) {
        const dmg=stack.dmg||0;
        if(isSplash(dmg)) {
          const mob=g.mobs.mobs.filter(m=>!m.dead&&!m.deathTime&&m.type===act.target).sort((u,v)=>Math.hypot(u.x-a.x,u.y-a.y,u.z-a.z)-Math.hypot(v.x-a.x,v.y-a.y,v.z-a.z))[0];
          if(mob) {this._aimAt(mob.x,mob.y+mob.h*0.55,mob.z);g.player=a;try{g.mobs.throwPotion(a,null,dmg);}finally{g.player=p;}a.inv.remove(373,1);a.inv.add({id:374,count:1,dmg:0});}
        } else {
          applyPotion(a,dmg,1,true,g);a.inv.remove(373,1);a.inv.add({id:374,count:1,dmg:0});
        }
      }
      return this._finishAction();
    }
    if (act.type === 'idle') return this._finishAction();
    if (act.type === 'move') {
      if (Math.hypot(act.x - a.x, act.z - a.z) < 1.1) return this._finishAction();
      return this._walkTo(act.x, act.y, act.z);
    }
    if (act.type === 'till') {
      if (w.getBlock(act.x, act.y, act.z) !== 2 && w.getBlock(act.x, act.y, act.z) !== 3) return this._finishAction();
      if (w.getBlock(act.x, act.y + 1, act.z)) return this._finishAction();
      if (Math.hypot(act.x + 0.5 - a.x, act.y + 0.5 - a.eyeY, act.z + 0.5 - a.z) > 4.4)
        return this._walkTo(act.x + 0.5, act.y, act.z + 1.2);
      this._equipTool({ tool: 'hoe' });
      this._aimAt(act.x + 0.5, act.y + 0.5, act.z + 0.5);
      g.player = a;
      try { w.setBlock(act.x, act.y, act.z, 60, 0); g.damageHeld(1); a.swing = 6; this._mark('farm_tilled'); }
      finally { g.player = p; }
      return this._finishAction();
    }
    if (act.type === 'mine') {
      const id = w.getBlock(act.x, act.y, act.z);
      if (!id || BLOCKS[id]?.hardness < 0) return this._finishAction();
      this._equipTool(BLOCKS[id]);
      if (BLOCKS[id]?.level && !g.canHarvest(BLOCKS[id], a.inv.held && items[a.inv.held.id])) return this._finishAction();
      const distance = Math.hypot(act.x + 0.5 - a.x, act.y + 0.5 - a.eyeY, act.z + 0.5 - a.z);
      if (distance > 4.4) return this._walkTo(act.x + 0.5, act.y, act.z + 1.4);
      this._aimAt(act.x + 0.5, act.y + 0.5, act.z + 0.5);
      const dx = -Math.sin(a.yaw) * Math.cos(a.pitch), dy = Math.sin(a.pitch), dz = -Math.cos(a.yaw) * Math.cos(a.pitch);
      const hit = raycast(w, a.x, a.eyeY, a.z, dx, dy, dz, 4.5);
      if (!hit || hit.x !== act.x || hit.y !== act.y || hit.z !== act.z) {
        const targetWood = id === 17 || id === 162;
        const blocker = hit && w.getBlock(hit.x, hit.y, hit.z);
        if (targetWood && [18, 161].includes(blocker)) {
          g.player = a;
          try { g.breakBlock(hit.x, hit.y, hit.z, true); this._collectNearby(); }
          finally { g.player = p; }
        }
        return {};
      }
      g.player = a;
      try {
        this.mineProgress += g.breakStrength(BLOCKS[id], a.inv.held);
        if (a.swing <= 0) a.swing = 6;
        if (this.mineProgress >= 1) {
          g.breakBlock(act.x, act.y, act.z, true);
          if ([18,161].includes(id) && w.getBlock(act.x,act.y,act.z) !== id) this.leavesCleared++;
          this._collectNearby(); return this._finishAction();
        }
      } finally { g.player = p; }
      return {};
    }
    if (act.type === 'attack') {
      const foodReserve = a.inv.slots.reduce((total, s) => total + (s && items[s.id]?.food && !items[s.id]?.poison ? s.count : 0), 0);
      const animalHunt = (a.food < 16 || foodReserve < SURVIVAL_GOALS.cookedFood) && ['pig', 'cow', 'chicken', 'mooshroom'].includes(act.target);
      const woolHunt = act.target === 'sheep' && a.inv.count(35)<3;
      const crystalHunt = act.target === 'end_crystal';
      const arrowHunt = act.target === 'chicken' && g.world.dim === 0 && a.inv.count(278) > 0 && a.inv.count(261) > 0 && a.inv.count(288) === 0;
      const mob = g.mobs.mobs.filter(m => !m.deathTime && (m.hostile || (crystalHunt && m.T?.crystal) || ((animalHunt || arrowHunt || woolHunt) && m.type === act.target)) && (!act.target || m.type === act.target || (crystalHunt && m.T?.crystal)))
        .sort((u, v) => Math.hypot(u.x - a.x, u.y - a.y, u.z - a.z) - Math.hypot(v.x - a.x, v.y - a.y, v.z - a.z))[0];
      if (!mob) return this._finishAction();
      const d = Math.hypot(mob.x - a.x, mob.y + mob.h * 0.55 - a.eyeY, mob.z - a.z);
      // Use the bow for flying or distant threats. The game's projectile
      // system already handles arrow gravity, collision, and dragon damage.
      const bowSlot = a.inv.slots.findIndex(s => s?.id === 261);
      const hasArrows = a.creative || a.inv.count(262) > 0;
      if (bowSlot >= 0 && hasArrows && (mob.type === 'ender_dragon' || d > 5)) {
        a.inv.selected = bowSlot;
        this._aimAt(mob.x, mob.y + mob.h * 0.55, mob.z);
        if (this.actionTicks % 24 === 0) {
          g.player = a;
          try { g.mobs.shootArrow(a); }
          finally { g.player = p; }
        }
        return {};
      }
      this._equipBestWeapon();
      if (d > 3.1) return this._walkTo(mob.x, mob.y, mob.z);
      this._aimAt(mob.x, mob.y + mob.h * 0.55, mob.z);
      const dx = -Math.sin(a.yaw) * Math.cos(a.pitch), dy = Math.sin(a.pitch), dz = -Math.cos(a.yaw) * Math.cos(a.pitch);
      const blockHit = raycast(w, a.x, a.eyeY, a.z, dx, dy, dz, 3.1);
      const entityHit = g.mobs.raycast(a.x, a.eyeY, a.z, dx, dy, dz, Math.min(blockHit?.dist ?? 3.1, 3.1));
      if (entityHit?.mob !== mob) return {};
      if (a.attackCooldown >= 18) {
        const killsBefore = g.achievements.stats.kills || 0;
        g.player = a;
        try { g.mobs.attack(mob, a); a.swing = 6; }
        finally { g.player = p; }
        if (mob.hostile && (g.achievements.stats.kills || 0) > killsBefore) this._mark('night_hostile_kill');
      }
      return {};
    }
    if (act.type === 'place') {
      if(act.id===355) {
        const slot=a.inv.slots.findIndex(s=>s?.id===355);
        if(slot>=0) { a.inv.selected=slot; g.player=a; try { g.placeBed(act.x,act.y,act.z); } finally { g.player=p; } }
      } else this._place(act.x, act.y, act.z, act.id);
      return this._finishAction();
    }
    return this._finishAction();
  }

  _walkTo(x, y, z) {
    const a = this.actor, dx = x - a.x, dz = z - a.z;
    const desired = Math.atan2(-dx, -dz); a.yaw += wrap(desired - a.yaw) * 0.28;
    const distance = Math.hypot(dx, dz);
    if (Math.abs(y - a.y) > 1.2 && a.onGround) a.my = 0.42;
    return { forward: distance > 0.75, jump: a.hcol && a.onGround };
  }

  _aimAt(x, y, z) {
    const a = this.actor, dx = x - a.x, dz = z - a.z;
    const desired = Math.atan2(-dx, -dz), pitch = Math.atan2(y - a.eyeY, Math.hypot(dx, dz));
    a.yaw += wrap(desired - a.yaw) * 0.35; a.pitch += (pitch - a.pitch) * 0.35;
  }

  _finishAction() {
    this.action = null;
    this.actionTicks = 0; this.mineProgress = 0;
    return {};
  }

  _craft(id) {
    const inv = this.actor.inv;
    const recipes = {
      5: [[17, 1]], 280: [[5, 2]], 58: [[5, 4]],
      297: [[296, 3]],
      355: [[35, 3], [5, 3]],
      268: [[5, 2], [280, 1]], 269: [[5, 1], [280, 2]], 270: [[5, 3], [280, 2]], 271: [[5, 3], [280, 2]],
      272: [[4, 2], [280, 1]], 273: [[4, 1], [280, 2]], 274: [[4, 3], [280, 2]], 275: [[4, 3], [280, 2]],
      257: [[265, 3], [280, 2]],
      267: [[265,2],[280,1]], 276: [[264, 2], [280, 1]], 278: [[264, 3], [280, 2]],
      258: [[265,3],[280,2]], 279: [[264,3],[280,2]], 283: [[266,2],[280,1]], 286: [[266,3],[280,2]],
      261: [[287, 3], [280, 3]], 262: [[318, 1], [280, 1], [288, 1]],
      306: [[265, 5]], 307: [[265, 8]], 308: [[265, 7]], 309: [[265, 4]], 325: [[265, 3]],
      50: [[263, 1], [280, 1]], 61: [[4, 8]],
      290: [[5,2],[280,2]], 291: [[4,2],[280,2]], 292: [[265,2],[280,2]], 293: [[264,2],[280,2]],
    };
    const recipe = recipes[id]; if (!recipe) return;
    const tableRecipes = new Set([268, 269, 270, 271, 272, 273, 274, 275, 257, 258, 267, 276, 278, 279, 283, 286, 261, 262, 290,291,292,293,355,306, 307, 308, 309, 325, 61]);
    if (tableRecipes.has(id) && !this._hasCraftingTable()) return;
    let logId = 17;
    if (id === 5 && !inv.count(17)) logId = 162;
    const ingredients = recipe.map(([item, count]) => [id === 5 ? logId : item, count]);
    if (ingredients.some(([item, count]) => inv.count(item) < count)) return;
    // Check capacity after ingredients are removed, then commit the whole
    // transaction. Inventory.add returns leftovers; ignoring them loses crafts.
    const slots = inv.slots.map(s => s && { ...s });
    const liveSlots = inv.slots;
    inv.slots = slots;
    for (const [item, count] of ingredients) inv.remove(item, count);
    const output = { id, count: [5, 280, 50, 262].includes(id) ? 4 : 1, dmg: 0 };
    const leftover = inv.add(output);
    inv.slots = liveSlots;
    if (leftover) return;
    for (const [item, count] of ingredients) inv.remove(item, count);
    inv.add(output);
    if ([268, 269, 270, 271, 272, 273, 274, 275, 257, 258, 261, 267, 276, 278, 279, 283, 286].includes(id)) inv.selected = inv.slots.findIndex(s => s && s.id === id);
  }

  _equipTool(block) {
    if (!block?.tool) return;
    const a = this.actor;
    let best = -1, level = -1;
    for (let i = 0; i < a.inv.slots.length; i++) {
      const stack = a.inv.slots[i], tool = stack && items[stack.id];
      if (tool?.tool === block.tool && (tool.level || 0) > level) { best = i; level = tool.level || 0; }
    }
    if (best >= 0) a.inv.selected = best;
  }

  _eat(id) {
    const a = this.actor, inv = a.inv;
    const candidates = inv.slots.filter(s => s && (id ? s.id === id : true) && items[s.id]?.food && !items[s.id]?.poison && ![365, 367, 375, 376, 394].includes(s.id));
    candidates.sort((u, v) => (items[v.id].food + items[v.id].sat) - (items[u.id].food + items[u.id].sat));
    const food = candidates[0]; if (!food || a.food >= 18) return;
    a.eat(items[food.id]); inv.remove(food.id, 1);
    if (items[food.id].returns) inv.add({ id: items[food.id].returns, count: 1, dmg: 0 });
  }

  _smelt(act) {
    const a = this.actor, w = this.game.world;
    let furnace = null, best = Infinity;
    for (const b of this._observe().furnaces) {
      if (act.x != null && (b.x !== act.x || b.y !== act.y || b.z !== act.z)) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); if (d < best) { best = d; furnace = b; }
    }
    if (!furnace || best > 6) return;
    const tile = w.getTile(furnace.x, furnace.y, furnace.z); if (!tile || !tile.slots) return;
    if (tile.slots[2]) {
      const out = tile.slots[2], left = a.inv.add(out);
      if (left < out.count) { if (left) out.count = left; else tile.slots[2] = null; }
      if (!left) tile.slots[2] = null;
      return;
    }
    // A smelt takes 200 ticks. Sticks/saplings (100) burn out half-way and leave the ore
    // stuck in the furnace, so only use fuel that lasts. Prefer coal (one piece smelts 8),
    // then spare logs; planks only when there is a big surplus, because dropping under the
    // 24-plank threshold would send Alex back to chop trees in the middle of smelting.
    const usable = s => s && (items[s.id]?.fuel || 0) >= 200 && s.id !== 327 && !items[s.id]?.tool && (s.id !== 5 || a.inv.count(5) > 30);
    const fuel = a.inv.slots.filter(usable).sort((u, v) =>
      (items[v.id].fuel >= 1000) - (items[u.id].fuel >= 1000) || (u.id === 5) - (v.id === 5) || items[u.id].fuel - items[v.id].fuel)[0];
    if (tile.slots[0] && !tile.slots[1] && !(tile.burn > 0)) {   // stalled: ore waiting, no fuel
      if (!fuel) return;
      tile.slots[1] = { id: fuel.id, count: 1, dmg: fuel.dmg || 0 }; a.inv.remove(fuel.id, 1);
      w.setTile(furnace.x, furnace.y, furnace.z, tile); this.game.ticker.addFurnace(furnace.x, furnace.y, furnace.z);
      return;
    }
    if (tile.slots[0] || tile.slots[1]) return;
    const input = a.inv.slots.find(s => s && (!act.id || s.id === act.id) && smeltResult(s));
    if (!input || !fuel) return;
    const load = Math.max(1, Math.min(input.count, Math.floor(items[fuel.id].fuel / 200), 8));
    tile.slots[0] = { id: input.id, count: load, dmg: input.dmg || 0 }; a.inv.remove(input.id, load);
    tile.slots[1] = { id: fuel.id, count: 1, dmg: fuel.dmg || 0 }; a.inv.remove(fuel.id, 1);
    w.setTile(furnace.x, furnace.y, furnace.z, tile); this.game.ticker.addFurnace(furnace.x, furnace.y, furnace.z);
  }

  _place(x, y, z, id) {
    const g = this.game, w = g.world, a = this.actor;
    const item = a.inv.slots.find(s => s && s.id === id);
    const placeId = items[id]?.block !== undefined ? items[id].block : items[id]?.places !== undefined ? items[id].places : id;
    const supported = SOLID[w.getBlock(x, y - 1, z)] || [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([dx, dy, dz]) => SOLID[w.getBlock(x + dx, y + dy, z + dz)]);
    if (!item || !BLOCKS[placeId] || w.getBlock(x, y, z) || !supported) return;
    if (Math.hypot(x + 0.5 - a.x, z + 0.5 - a.z) > 4) return;
    if (Math.abs(x + 0.5 - a.x) < 0.8 && Math.abs(z + 0.5 - a.z) < 0.8 && y < a.y + a.h && y + 1 > a.y) return;
    if (g.player !== a && Math.abs(x + 0.5 - g.player.x) < 0.8 && Math.abs(z + 0.5 - g.player.z) < 0.8 && y < g.player.y + g.player.h) return;
    w.setBlock(x, y, z, placeId, 0); a.inv.remove(id, 1); g.ticker.notifyNeighbors(x, y, z);
    if (id === 295 && placeId === 59) this._mark('farm_seeded');
    else if (this.shelterOrigin && id === 5) this.shelterPlaced++;
  }

  _mark(name) {
    if (this.milestones.has(name)) return;
    this.milestones.add(name);
    console.info(`[Alex] milestone=${name} tick=${this.game.tickCount}`);
  }

  _recordMilestones() {
    const inv=this.actor.inv;
    if (inv.count(17)+inv.count(162)>=4) this._mark('harvested_four_logs');
    if (this.leavesCleared>0) this._mark('cleared_leaves');
    if (this.homeBuilt && this.shelterPlaced>=8) this._mark('built_shelter');
    if (inv.count(35)>=3) this._mark('collected_wool');
    if (inv.count(355)>0) this._mark('crafted_bed');
    if (inv.count(271)>0 || inv.count(275)>0) this._mark('crafted_axe');
    if (inv.count(270)>0 || inv.count(274)>0) this._mark('crafted_pickaxe');
    if ([306,307,308,309].every(id=>inv.count(id)>0 || inv.armor.some(item=>item?.id===id))) this._mark('crafted_iron_armor');
  }

  _collectNearby() {
    if (this.controlsPlayer) return; // The main game pickup pass collects for Alex's player object.
    const a = this.actor;
    for (const e of this.game.entities) {
      if (Math.hypot(e.x - a.x, e.z - a.z) > 1.5 || e.y < a.y - 0.5 || e.y > a.y + 2.3) continue;
      if (e.type === 'item' && e.pickupDelay <= 0) { const left = a.inv.add(e.stack); if (left < e.stack.count) { if (left <= 0) e.dead = true; else e.stack.count = left; } }
      if (e.type === 'xp') { a.addXP(e.value); e.dead = true; }
    }
  }

  render(renderer, pt, daySub) {
    if (!this.model) this._createModel(renderer);
    const m = this.model, a = this.actor, L = (u, v) => u + (v - u) * pt;
    const x = L(a.px, a.x), y = L(a.py, a.y), z = L(a.pz, a.z);
    m.root.position.set(x, y, z); m.root.rotation.y = a.pyaw + wrap(a.yaw - a.pyaw) * pt;
    const p = this.game.player;
    const headYaw = this.action && ['mine', 'attack'].includes(this.action.type) ? 0 : wrap(Math.atan2(-(p.x - x), -(p.z - z)) - m.root.rotation.y);
    const held = a.inv.held, heldId = held ? held.id : -1;
    if (heldId !== this.heldId) {
      if (this.heldObject) this.heldObject.parent.remove(this.heldObject);
      this.heldObject = null; this.heldId = heldId;
      if (held && items[held.id]) {
        const object = makeItemObject(held.id, renderer, 0.3), group = new THREE.Group(); group.add(object);
        group.position.set(-1 / 16, -10 / 16, -2 / 16);
        if (object.userData.cube) { group.scale.setScalar(0.75); group.rotation.set(0.35, 0.78, 0); }
        else group.rotation.set(0, Math.PI / 2, -Math.PI / 4 - 0.5);
        m.parts.armR.add(group); this.heldObject = group;
      }
    }
    pose(m, { headYaw, pitch: a.pitch, limb: L(a.pWalkDist, a.walkDist) * 6.7, amt: Math.min(1, Math.hypot(a.x - a.px, a.z - a.pz) * 12), swing: a.swing > 0 ? 1 - (a.swing - pt) / 6 : 0, holding: !!a.inv.held });
    const light = lightCurve(this.game.world, Math.floor(x), Math.floor(y + 1), Math.floor(z), daySub);
    m.mat.color.setRGB(light, light, light); m.tag.position.set(x, y + 2.35, z);
  }

  _createModel(renderer) {
    this.model = buildModel('steve'); renderer.scene.add(this.model.root);
    const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 32;
    const ctx = canvas.getContext('2d'); ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(4, 3, 120, 26); ctx.fillStyle = '#fff'; ctx.fillText(this.name, 64, 16);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
    tag.scale.set(1.6, 0.4, 1); tag.renderOrder = 20; renderer.scene.add(tag); this.model.tag = tag;
  }

  dispose(renderer) {
    if (!this.model) return;
    renderer.scene.remove(this.model.root); renderer.scene.remove(this.model.tag);
    this.model.mat.dispose(); this.model.woolMat.dispose(); this.model.glassMat.dispose();
    if (this.heldObject) this.model.parts.armR.remove(this.heldObject);
    this.model.tag.material.map.dispose(); this.model.tag.material.dispose(); this.model = null;
  }
}
