// Alex's local text corpus: the full Minecraft knowledge base (MC_01-MC_11 plus
// the survival guides and encyclopedias), joined verbatim into one file.
export const ENCYCLOPEDIA_URL = new URL('../../uploads/Alex_Knowledge_Base.txt', import.meta.url).href;

// One place for the model shape so the game, the training worker and the
// offline trainer that produced alex-default-weights.json can never drift apart.
export const ALEX_MODEL_CONFIG = Object.freeze({ hidden: 512, sequenceLength: 32, epochs: 1, actionEpochs: 120 });

// Keep the attached text intact: no paraphrasing, section rewriting, or fallback corpus.
export async function readEncyclopedia() {
  const [bookResponse, schematicResponse] = await Promise.all([
    fetch(ENCYCLOPEDIA_URL),
    fetch(new URL('../../uploads/alex-schematic-knowledge.txt', import.meta.url)),
  ]);
  if (!bookResponse.ok) throw new Error('Could not read Alex’s local survival handbook');
  const book = await bookResponse.text();
  // These are source links supplied for Alex. Keep them as links and avoid
  // inventing details about schematics whose pages have not been inspected.
  return schematicResponse.ok ? `${book}\n\n${await schematicResponse.text()}` : book;
}

// Build a complete, machine-readable catalog from the same registry the game
// uses. Alex's planner and observations can consult every registered ID.
export function buildBlockKnowledge(blocks) {
  return blocks.map((block, id) => block ? Object.freeze({
    id, key: block.key, name: block.name || block.key || 'Unknown',
    variants: block.variants || [], tool: block.tool, level: block.level || 0,
    hardness: block.hardness, drop: block.drop, dropCount: block.dropCount,
    solid: block.solid, transparent: block.transparent, shape: block.shape,
    light: block.light, fluid: block.fluid, container: block.container,
    gui: block.gui, falls: block.falls, climbable: block.climbable,
    needsSupport: block.needsSupport, replaceable: block.replaceable,
    redstone: !!(block.piston || block.repeater || block.rsTorch || block.button || block.plate || block.wire || block.diode || block.observer),
  }) : null).filter(Boolean);
}

export function describeBlocks(knowledge) {
  return knowledge.map(block => {
    const details = [`${block.name} block — ID ${block.id}`];
    if (block.key && block.key !== block.name.toLowerCase().replace(/\s+/g, '_')) details.push(`internal name ${block.key}`);
    if (block.variants.length) details.push(`variants: ${block.variants.join(', ')}`);
    if (block.tool) details.push(`mining tool: ${block.tool}`);
    if (block.level) details.push(`harvest tier: ${block.level}`);
    if (Number.isFinite(block.hardness)) details.push(`hardness: ${block.hardness}`);
    if (block.drop === 0) details.push('drops no block item when mined');
    if (block.drop != null && block.drop !== block.id) details.push(`mined drop ID: ${block.drop}`);
    if (block.fluid) details.push(`fluid: ${block.fluid}`);
    if (block.container) details.push(`stores items (${block.container})`);
    if (block.gui) details.push(`opens ${block.gui}`);
    const traits = [block.solid ? 'solid' : 'non-solid'];
    if (block.transparent) traits.push('transparent');
    if (block.replaceable) traits.push('can be replaced when placing blocks');
    if (block.needsSupport) traits.push('needs a supporting block');
    if (block.light) traits.push(`emits light level ${block.light}`);
    if (block.falls) traits.push('falls when unsupported');
    if (block.climbable) traits.push('can be climbed');
    if (block.redstone) traits.push('has a redstone function');
    if (block.shape === 'liquid' || block.shape === 'cross' || block.shape === 'torch') traits.push(`${block.shape}-shaped, non-full block`);
    details.push(`properties: ${traits.join('; ')}`);
    return details.join(' — ');
  }).join('\n\n');
}

// Return source paragraphs verbatim. This is local retrieval over the attached
// file, not generated or rewritten guidance.
export function findLearningReference(book, query = '') {
  if (typeof book !== 'string' || !book) return '';
  const terms = [...new Set(String(query).toLowerCase().match(/[a-z0-9]+/g) || [])]
    .filter(term => term.length > 2);
  if (!terms.length) return '';
  const paragraphs = book.split(/\n\s*\n/).map(text => text.trim()).filter(Boolean);
  const ranked = paragraphs.map((text, index) => {
    const lower = text.toLowerCase();
    return { text, index, score: terms.reduce((n, term) => n + (lower.includes(term) ? 1 : 0), 0) };
  }).filter(row => row.score).sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.slice(0, 3).map(row => row.text).join('\n\n');
}

// Game item thresholds belong to the action adapter; these are not presented
// as quotations or summaries of the encyclopedia.
export const SURVIVAL_GOALS = Object.freeze({
  planks: 32,
  cobblestone: 24,
  cookedFood: 10,
  travelFood: 18,
  endArmor: 10,
  endArrows: 8,
});

// Supervised decision data for the from-scratch local language model. State
// tokens are deliberately compact so the whole observation and its action token
// fit inside one recurrent training window. Expand the small state vocabulary
// into a balanced set rather than letting handbook prose swamp action learning.
const trainingRows = [];
export function formatActionInput(state) {
  if (state.stage) {
    // The model sees a situation code (a, b, c...) and must map it to an action
    // letter. Previously the input *was* the action letter, so it only had to copy it.
    const index = stageActions.findIndex(([stage]) => stage === state.stage);
    return `INPUT:${String.fromCharCode(97 + (index < 0 ? stageActions.length - 1 : index))}`;
  }
  const food = state.food === 'low' ? 'L' : 'O';
  const edible = state.edible === 'yes' ? 'Y' : 'N';
  const danger = state.danger === 'creeper_close' ? 'C' : state.danger === 'hostile' ? 'H' : 'N';
  const yesNo = value => value === 'yes' ? 'Y' : 'N';
  // Higher-priority signals come nearest the prediction token, while the
  // complete compact state still fits in a short recurrent context.
  return `INPUT: ${yesNo(state.nearStone)}${yesNo(state.stone)}${yesNo(state.nearWood)}${yesNo(state.wood)}${edible}${food}${danger}`;
}
const stageActions = [
  ['DANGER', 'X'], ['HUNGRY', 'T'], ['HOSTILE', 'H'], ['WOOD', 'W'], ['WOOD_SEARCH', 'N'], ['CLEAR_LEAVES', 'Q'],
  ['PLANKS', 'P'], ['TABLE', 'B'], ['STICKS', 'K'], ['WOOD_AXE', 'A'], ['WOOD_PICK', 'D'],
  ['SHELTER', 'R'], ['FARM', 'G'], ['WOOL', 'E'], ['BED', 'C'], ['STONE', 'S'],
  ['STONE_AXE', 'J'], ['STONE_PICK', 'M'], ['FURNACE', 'U'], ['IRON', 'I'], ['SMELT', 'O'],
  ['ARMOR', 'V'], ['NIGHT_WAIT', 'L'], ['DONE', 'F'],
];
for (const [stage, token] of stageActions) for (let sample = 0; sample < 5; sample++)
  trainingRows.push({ token, text: `${formatActionInput({ stage })}${token}` });
const balancedRows = trainingRows;
// Fixed seeded shuffle prevents the model from seeing long runs of one label.
let trainingShuffleSeed = 0x41e7;
for (let i = balancedRows.length - 1; i > 0; i--) {
  trainingShuffleSeed = (trainingShuffleSeed * 16807) % 2147483647;
  const j = trainingShuffleSeed % (i + 1);
  [balancedRows[i], balancedRows[j]] = [balancedRows[j], balancedRows[i]];
}
// Expected action letter for each stage: used to audit the model's choice.
export const STAGE_TOKEN = Object.freeze(Object.fromEntries(stageActions));
export const ACTION_TRAINING = balancedRows.map(row => row.text).join('\n\n');
export const ACTION_TOKEN_TYPES = Object.freeze({
  T: 'eat', X: 'escape', H: 'attack_nearest', W: 'gather_wood', N: 'search_wood', Q: 'clear_leaves',
  P: 'craft_planks', B: 'craft_table', K: 'craft_sticks', A: 'craft_wood_axe', D: 'craft_wood_pickaxe',
  R: 'build_shelter', G: 'farm', E: 'hunt_wool', C: 'craft_bed', S: 'gather_stone',
  J: 'craft_stone_axe', M: 'craft_stone_pickaxe', U: 'craft_furnace', I: 'mine_iron',
  O: 'smelt_iron', V: 'craft_iron_armor', L: 'wait_night', F: 'idle',
});

export function parseActionProposal(text) {
  try {
    const action = JSON.parse(String(text || '').trim());
    const allowed = new Set(Object.values(ACTION_TOKEN_TYPES));
    if (!action || typeof action !== 'object' || Array.isArray(action) ||
        Object.keys(action).length !== 1 || !allowed.has(action.type)) return null;
    return action.type === 'eat' ? { type: 'eat', id: 0 } : action;
  } catch { return null; }
}
