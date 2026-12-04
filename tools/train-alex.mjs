// Regenerates uploads/alex-default-weights.json for Alex's local language model.
//
//   node tools/train-alex.mjs
//
// Run this whenever you change uploads/Alex_Knowledge_Base.txt, alex-schematic-knowledge.txt,
// the stage table in js/entity/alex-learning.js, or ALEX_MODEL_CONFIG. The weights are tied to a
// hash of that exact text; if they don't match, the browser silently retrains Alex on every load
// (many minutes at hidden=512). Takes roughly 8 minutes on one CPU core. No network, no API.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LocalLanguageModel } from '../js/entity/local-llm.js';
import { ACTION_TRAINING, ALEX_MODEL_CONFIG, STAGE_TOKEN, ACTION_TOKEN_TYPES, formatActionInput, readEncyclopedia } from '../js/entity/alex-learning.js';

// Serve the game's own static files exactly as the browser would, so the training text is
// byte-identical to what the game builds at runtime (this is what the hash check depends on).
const realFetch = globalThis.fetch;
globalThis.fetch = async url => {
  const u = new URL(url);
  if (u.pathname.endsWith('alex-default-weights.json')) return { ok: false };   // never train from stale weights
  try { const body = readFileSync(fileURLToPath(u)); return { ok: true, text: async () => body.toString('utf8') }; }
  catch { return { ok: false }; }
};
const handbook = await readEncyclopedia();
const text = `${handbook}\n\n${ACTION_TRAINING}`;
console.log(`corpus ${text.length} chars, config ${JSON.stringify(ALEX_MODEL_CONFIG)}`);

let last = -1; const started = Date.now();
const model = new LocalLanguageModel(text, { ...ALEX_MODEL_CONFIG, worker: false, cache: false, actionTraining: ACTION_TRAINING,
  onProgress: p => { const pc = Math.floor(p * 100); if (pc !== last && pc % 5 === 0) { last = pc; console.log(`  ${pc}%  ${((Date.now() - started) / 60000).toFixed(1)} min`); } } });
await model.training;

// Check before writing: the trained model must pick the planner's action for every stage.
const bad = Object.entries(STAGE_TOKEN).filter(([stage, token]) =>
  model.generate(formatActionInput({ stage }), 1, 0, Object.keys(ACTION_TOKEN_TYPES)).trim()[0] !== token);
if (bad.length) { console.error('Training did not converge for stages:', bad.map(([s]) => s).join(', '), '- not writing weights.'); process.exit(1); }

const round = a => Array.from(a, x => Number(x.toPrecision(6)));
const out = { chars: model.chars.join(''), corpusHash: model._corpusHash(text), actionTrainingHash: model._corpusHash(ACTION_TRAINING),
  actionEpochs: ALEX_MODEL_CONFIG.actionEpochs, hidden: model.hidden,
  input: round(model.input), recurrent: round(model.recurrent), output: round(model.output),
  hiddenBias: round(model.hiddenBias), outputBias: round(model.outputBias) };
const target = new URL('../uploads/alex-default-weights.json', import.meta.url);
writeFileSync(target, JSON.stringify(out));
console.log(`done in ${((Date.now() - started) / 60000).toFixed(1)} min - wrote ${fileURLToPath(target)} (all ${Object.keys(STAGE_TOKEN).length} stages verified)`);
