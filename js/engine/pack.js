// Texture pack sheets (loaded once before the game starts). Each entry is a canvas, or missing if it failed to load.
export const PACK = {};
const FILES = { terrain: 'terrain.png', items: 'items.png', gui: 'gui.png', icons: 'icons.png', bars: 'bars.png', particles: 'sprites.png', mobs: 'mobtextures.png', blocks17: 'blocks17.png', witch: 'witch.png' };
const MAGENTA = [214, 127, 255];

function load(src) { return new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; }); }
// single 16x16 images (1.7 style): PACK['item:name'] / PACK['block:name']
const ITEM_FILES = 'ender_eye apple apple_golden arrow bed beef_cooked beef_raw blaze_powder blaze_rod boat bone book_normal bow_standby bowl bread brewing_stand brick carrot_golden cauldron comparator cookie dye_powder_black dye_powder_blue dye_powder_brown dye_powder_cyan dye_powder_gray dye_powder_green dye_powder_light_blue dye_powder_lime dye_powder_magenta dye_powder_orange dye_powder_pink dye_powder_purple dye_powder_red dye_powder_silver dye_powder_white dye_powder_yellow egg emerald ender_pearl feather fish_cod_cooked fish_cod_raw flint flint_and_steel flower_pot ghast_tear glowstone_dust gold_axe gold_boots gold_chestplate gold_helmet gold_hoe gold_horse_armor gold_ingot gold_leggings gold_nugget gold_pickaxe gold_shovel gold_sword gunpowder hopper iron_axe iron_boots iron_chestplate iron_helmet iron_hoe iron_horse_armor iron_ingot iron_leggings iron_pickaxe iron_shovel iron_sword item_frame lead leather magma_cream melon melon_speckled minecart_normal mushroom_stew name_tag nether_wart netherbrick paper porkchop_cooked porkchop_raw potato potato_baked potato_poisonous potion_bottle_empty pumpkin_pie quartz record_11 record_13 record_blocks record_cat record_chirp record_far record_mall record_mellohi record_stal record_strad record_wait record_ward redstone_dust reeds repeater rotten_flesh saddle seeds_melon seeds_pumpkin seeds_wheat shears sign'.split(' ');
const BLOCK_FILES = { piston_bottom: 'piston_bottom', piston_inner: 'piston_inner', piston_side: 'piston_side', piston_top: 'piston_top_normal', piston_top_sticky: 'piston_top_sticky',
  slab_side: 'stone_slab_side', slab_top: 'stone_slab_top', packed_ice: 'ice_packed', sapling: 'sapling_oak', spruce_sapling: 'sapling_spruce', birch_sapling: 'sapling_birch', jungle_sapling: 'sapling_jungle', acacia_sapling: 'sapling_acacia', dark_oak_sapling: 'sapling_roofed_oak' };
// 1.8 - 1.11 single-file block textures (file name = tile name); vertical strips are animated
for (const n of ('stone_granite stone_granite_smooth stone_diorite stone_diorite_smooth stone_andesite stone_andesite_smooth stonebrick_mossy stonebrick_cracked stonebrick_carved sponge sponge_wet slime sea_lantern prismarine_rough prismarine_bricks prismarine_dark ' +
  'mycelium_side mycelium_top pumpkin_face_off pumpkin_face_on pumpkin_side iron_bars trapdoor iron_trapdoor observer_back observer_back_lit observer_front observer_side structure_block structure_block_corner structure_block_data structure_block_load structure_block_save ' +
  'repeating_command_block_back repeating_command_block_conditional repeating_command_block_front repeating_command_block_side trip_wire_source portal soul_sand stone stonebrick ice jukebox_side jukebox_top reeds redstone_torch_on repeater_off repeater_on').split(' ')) BLOCK_FILES[n] = n;
export const SHULKER_COLORS = 'white orange magenta light_blue yellow lime pink gray silver cyan purple blue brown green red black'.split(' ');
for (const c of SHULKER_COLORS) { BLOCK_FILES['shulker_top_' + c] = 'shulker_top_' + c; BLOCK_FILES['shulker_side_' + c] = 'shulker_side_' + c; }
// whole-entity skins (vanilla layouts): PACK['mob:name'] from textures/mobs/
const MOB_FILES = 'guardian guardian_elder guardian_beam endercrystal endercrystal_beam dragon dragon_eyes endermite wolf wolf_tame wolf_angry wolf_collar ghast ghast_shooting wither_skeleton skeleton cave_spider wither wither_invulnerable wither_armor zombie_pigman squid spider_eyes snowman silverfish chicken blaze ocelot black red siamese lead_knot experience_orb steve witch17 iron_golem bat boat minecart sign arrow mule donkey horse_zombie horse_white horse_skeleton horse_markings_whitefield horse_markings_whitedots horse_markings_white horse_markings_blackdots horse_gray horse_darkbrown horse_creamy horse_chestnut horse_brown horse_black'.split(' ');
export async function loadPack(base = 'textures/') {
  const one = async (key, src) => { const im = await load(src); if (!im) return; const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; cv.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0); PACK[key] = cv; };
  await Promise.all([...ITEM_FILES.map(n => one('item:' + n, base + 'items/' + n + '.png')), ...Object.entries(BLOCK_FILES).map(([k, f]) => one('block:' + k, base + 'blocks/' + f + '.png')), ...MOB_FILES.map(n => one('mob:' + n, base + 'mobs/' + n + '.png'))]);
  await Promise.all(Object.entries(FILES).map(async ([k, f]) => {
    const im = await load(base + f); if (!im) return;
    const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height;
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(im, 0, 0); PACK[k] = cv;
  }));
}
// arbitrary rectangle of a sheet as its own canvas (null when the sheet is missing)
export function crop(sheet, x, y, w, h) {
  const cv = PACK[sheet]; if (!cv) return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(cv, x, y, w, h, 0, 0, w, h); return c;
}
// 16x16 cell (col,row) of a sheet as ImageData, or null when absent / a magenta "missing" placeholder
export function cell(sheet, col, row, size = 16) {
  const cv = PACK[sheet]; if (!cv || (col + 1) * size > cv.width || (row + 1) * size > cv.height) return null;
  const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(col * size, row * size, size, size);
  let mag = 0, any = 0; const p = d.data;
  for (let i = 0; i < p.length; i += 4) { if (p[i + 3] > 0) any++; if (Math.abs(p[i] - MAGENTA[0]) < 24 && Math.abs(p[i + 1] - MAGENTA[1]) < 24 && Math.abs(p[i + 2] - MAGENTA[2]) < 24) mag++; }
  if (!any || mag > p.length / 8) return null;
  return d;
}
