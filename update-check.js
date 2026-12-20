// update-check.js — Fix 307
// Kijkt of er een nieuwere versie van de app online staat (bovenste entry van changelog.js).
// Zo ja: een melding die blijft staan tot de gebruiker op "Bijwerken" tikt. Bijwerken haalt
// alle app-bestanden vers op (de browser bewaart ze anders tot 10 minuten) en herlaadt.
const FILES = [
  './index.html', './changelog.js', './app.css', './admin.css', './main.js', './app-core.js', './admin.js',
  './sync-engine.js', './firebase.js', './escape.js', './icons.js', './config.js', './update-check.js'
];
function currentVersion() {
  try { return (typeof CHANGELOG !== 'undefined' && CHANGELOG[0]?.version) || null; } catch { return null; }
}
async function latestVersion() {
  const r = await fetch('./changelog.js?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) return null;
  const m = (await r.text()).match(/version:\s*'([^']{1,40})'/);
  return m ? m[1] : null;
}
function fixNr(v) { const m = String(v || '').match(/(\d+)/); return m ? parseInt(m[1], 10) : 0; }

async function applyUpdate(btn) {
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Bijwerken…'; }
  // vers ophalen met cache:'reload' → ook de bewaarde kopie in de browser wordt vervangen
  await Promise.all(FILES.map(f => fetch(f, { cache: 'reload' }).catch(() => null)));
  try { // oude service-worker-caches opruimen (van eerdere versies)
    if (window.caches) { for (const k of await caches.keys()) await caches.delete(k); }
  } catch {}
  location.reload();
}
function showBanner(newVer) {
  if (document.getElementById('hz-update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'hz-update-banner';
  bar.setAttribute('role', 'alert');
  bar.style.cssText = 'position:fixed;left:50%;top:calc(10px + env(safe-area-inset-top,0px));transform:translateX(-50%);'
    + 'z-index:10050;background:#0f172a;color:#fff;border-radius:12px;padding:10px 12px 10px 16px;'
    + 'box-shadow:0 6px 24px rgba(0,0,0,.35);display:flex;align-items:center;gap:12px;max-width:92vw;font-size:14px';
  const txt = document.createElement('span');
  txt.textContent = `🔄 Nieuwe versie beschikbaar (${newVer}). Werk bij om verder te gaan.`;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.id = 'hz-update-btn'; btn.textContent = 'Bijwerken';
  btn.style.cssText = 'background:#0aa879;color:#fff;border:none;border-radius:8px;padding:8px 14px;font-weight:700;font-size:14px;cursor:pointer;white-space:nowrap';
  btn.addEventListener('click', () => applyUpdate(btn));
  bar.append(txt, btn);
  document.body.appendChild(bar);
}
let busy = false;
export async function checkForUpdate() {
  if (busy || document.getElementById('hz-update-banner')) return;
  busy = true;
  try {
    const cur = currentVersion(), latest = await latestVersion();
    if (cur && latest && fixNr(latest) > fixNr(cur)) showBanner(latest);
  } catch { /* offline: niets doen */ }
  finally { busy = false; }
}
export function startUpdateChecks() {
  setTimeout(checkForUpdate, 4000);
  setInterval(checkForUpdate, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
}
