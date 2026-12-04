# Alex upgrade notes

## Bugs fixed (things that stopped Alex reaching his goals)
1. **Sticks deadlock.** `craft_sticks` (id 280) was missing from the craft whitelist in
   `_validModelAction`, so the STICKS stage could never act and Alex waited forever, before ever
   making an axe or pickaxe. Verified: the original code returns `wait` for this stage.
2. **Furnace placement.** The furnace was always placed at x+1; if that tile was blocked he retried
   the same spot forever. He now picks a free, supported neighbouring tile (`_freeSpot`).
3. **Burning furnaces were invisible.** A lit furnace (id 62) was not in the scan list, so Alex
   built extra furnaces while one was smelting. Fixed.
4. **Smelting got stuck.** Sticks/saplings (100 ticks) were picked as fuel but a smelt needs 200, which
   left ore stuck in the furnace. Fuel is now chosen properly (coal > spare logs > planks only with a
   surplus), coal smelts 8 ore per piece, and a stalled furnace gets refuelled.
5. **Furnace lookup** used only the 32 nearest blocks (mostly ground), so he often failed to find a
   furnace 2-5 blocks away and wandered. He now uses the full furnace list and walks to it.
6. **Leaf clearing** could eat the whole game in a forest. Now limited to leaves within 4 blocks, max 12.
7. **Stage watchdog.** If a non-critical stage (leaves, shelter, farm, wool, bed) makes no progress
   for ~1-5 minutes, it is skipped so Alex keeps moving toward later goals.
8. Removed unreachable duplicate branches.

## Model / knowledge
- Corpus is now the full knowledge base (17 files, ~155 KB, verbatim) in `uploads/Alex_Knowledge_Base.txt`,
  plus the existing schematic file.
- `hidden = 512` (shared `ALEX_MODEL_CONFIG` in `alex-learning.js`, used by the game and the trainer).
- Weights retrained for that corpus: `uploads/alex-default-weights.json`. Loads in well under a second.
- Action input is now a situation code (a, b, c...) instead of the action letter itself, so the model
  learns a real mapping instead of copying one character.
- Guardrail: if the model's action letter ever disagrees with the planner's expected one, the expected one
  is used and the override is counted/logged (`friend.modelAudit`).
- Bundled weights are no longer copied into localStorage (a 512-unit model is several MB, over quota).
- Handbook search is cached by query instead of re-scanning 167 KB every tick.

## Regenerating weights
Any change to the knowledge base, schematic file, stage table or `ALEX_MODEL_CONFIG` needs new weights
(they are tied to a hash of that text; otherwise the browser retrains on every load):

    node tools/train-alex.mjs        # ~8 minutes, one CPU core, offline

## Honest limits
- Alex's behaviour is decided by the hand-written stage planner (`_survivalStage`). The language model
  maps a situation code to an action letter; it does not reason. The retrieved handbook paragraphs
  (`learningReference`) are not used by any decision. A bigger corpus therefore does not by itself make
  him play better; improving play means improving the planner.
- The 1-epoch character model does not produce readable prose. Nothing in the game uses generated prose.
