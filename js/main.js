import { loadPack } from './engine/pack.js';
const splash = document.getElementById('splash'), bar = splash && splash.querySelector('.bar i'), t0 = performance.now();
const progress = f => { if (bar) bar.style.width = Math.round(f * 100) + '%'; };
progress(0.1);
await loadPack(); progress(0.6);
const { Game } = await import('./game.js'); progress(0.85);
window.game = new Game(); progress(1);
// keep the Mojang screen up for at least 1.5 s, then fade it out
if (splash) setTimeout(() => { splash.classList.add('done'); setTimeout(() => splash.remove(), 600); }, Math.max(300, 1500 - (performance.now() - t0)));
