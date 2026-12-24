// admin.js — Fix 378
// Wijziging t.o.v. Fix 26:
// - Welkomst-email via EmailJS (client-side) i.p.v. Firebase Trigger Email extensie
// - sendWelcomeEmail() gebruikt emailjs.send() via CDN
// - Geen Firestore 'mail' collectie meer nodig
// - EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY bovenaan instellen

import { auth } from './firebase.js';
import { getFirestore, collection, doc, setDoc, onSnapshot, query, where, getDoc, deleteDoc, getDocs, serverTimestamp, deleteField }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getFunctions, httpsCallable }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';
import { app } from './firebase.js';

const db        = getFirestore(app);

// Fix 300: geïmporteerde meldingen krijgen een vaste 'systeem-import' als maker (geen echte
// gebruiker, dus geen vrijwilliger kan ze als eigen melding wijzigen), plus wie importeerde.
const IMPORT_USER = 'systeem-import';
function _importStamp() {
  return { createdBy: IMPORT_USER, createdAt: serverTimestamp(), importedBy: auth.currentUser?.uid || null };
}

// Fix 295: escapen komt uit escape.js (één plek). _esc = JS-string in onclick, _escHtml = HTML-tekst.
import { escHtml as _escHtml, emailHash as _emailHash } from './escape.js';

// Fix 296: geen onclick=/onchange= meer in de HTML (zodat de CSP zonder 'unsafe-inline' kan).
// Knoppen krijgen data-call/data-change met een naam uit ADMIN_ACTIONS en de argumenten als
// JSON. Eén gedelegeerde listener roept de bijbehorende window-functie aan. Alleen namen uit
// deze lijst kunnen worden aangeroepen.
const ADMIN_ACTIONS = new Set([
  'adminEditName', 'adminProcessDeletion', 'adminOpenAcceptDialog', 'adminRejectUser',
  'adminDeleteUser', 'adminSetRole', 'adminSetSimpleMode', 'adminRemoveZone', 'adminAddZone',
  'adminCloseAcceptDialog', '_editZone', '_deleteZone', 'adminFindVolunteer', 'adminMigrateEmails',
]);
// Klik-actie: <button ${_call('adminEditName', uid, naam)}>
function _call(name, ...args) {
  return `data-call="${name}" data-args="${_escHtml(JSON.stringify(args))}"`;
}
// Wijzig-actie: de waarde (select) of het vinkje (checkbox) komt als laatste argument erbij
function _change(name, ...args) {
  return `data-change="${name}" data-args="${_escHtml(JSON.stringify(args))}"`;
}
function _runAdminAction(el, name, extra) {
  if (!ADMIN_ACTIONS.has(name) || typeof window[name] !== 'function') {
    console.warn('[admin] onbekende actie', name); return;
  }
  let args = [];
  try { args = JSON.parse(el.dataset.args || '[]'); } catch { return; }
  if (extra !== undefined) args.push(extra);
  window[name](...args);
}
if (!window._adminActionsBound) {
  window._adminActionsBound = true;
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-call]');
    if (el) _runAdminAction(el, el.dataset.call);
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (el) _runAdminAction(el, el.dataset.change, el.type === 'checkbox' ? el.checked : el.value);
  });
}
window.adminCloseAcceptDialog = () => document.getElementById('adm-accept-dialog')?.remove();
const functions = getFunctions(app, 'europe-west4');

// ======================= EmailJS configuratie =======================
// BELANGRIJK: vul hier je eigen keys in vanuit emailjs.com
const EMAILJS_SERVICE_ID  = 'service_am7yhzo';
const EMAILJS_TEMPLATE_ID = 'template_8jyfjkf';
const EMAILJS_PUBLIC_KEY  = 'grly1relpuAh_73z7';

// Zones — worden dynamisch geladen uit Firestore config/zones
// Fallback waarden voor als Firestore nog niet bereikbaar is
let KNOWN_ZONES = ['Zeist','Bilthoven','Driebergen','Utrecht'];
let ZONE_BOUNDS = {
  'Zeist':      [52.05, 5.17, 52.14, 5.33],
  'Bilthoven':  [52.09, 5.14, 52.18, 5.26],
  'Driebergen': [52.02, 5.24, 52.09, 5.35],
  'Utrecht':    [52.04, 5.03, 52.15, 5.18],
};
let ZONE_WKT = {
  'Zeist':      'POLYGON((5.17 52.05,5.33 52.05,5.33 52.14,5.17 52.14,5.17 52.05))',
  'Bilthoven':  'POLYGON((5.14 52.09,5.26 52.09,5.26 52.18,5.14 52.18,5.14 52.09))',
  'Driebergen': 'POLYGON((5.24 52.02,5.35 52.02,5.35 52.09,5.24 52.09,5.24 52.02))',
  'Utrecht':    'POLYGON((5.03 52.04,5.18 52.04,5.18 52.15,5.03 52.15,5.03 52.04))',
};

async function _getFlightSpm(zone) {
  try {
    // Probeer zone-specifieke instelling
    if (zone) {
      const s = await getDoc(doc(db, 'config', `settings_${zone}`));
      if (s.exists() && s.data().secondsPerMeter != null) return parseFloat(s.data().secondsPerMeter);
    }
    // Fallback: globale instelling
    const s = await getDoc(doc(db, 'config', 'settings'));
    return s.exists() && s.data().secondsPerMeter ? parseFloat(s.data().secondsPerMeter) : 0.6;
  } catch { return 0.6; }
}

async function _loadZonesAdmin() {
  try {
    const snap = await getDoc(doc(db, 'config', 'zones'));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.zones) && data.zones.length) {
        KNOWN_ZONES = data.zones.map(z => z.key);
        ZONE_BOUNDS = {};
        ZONE_WKT = {};
        data.zones.forEach(z => {
          if (z.bbox) ZONE_BOUNDS[z.key] = z.bbox;
          if (z.wkt)  ZONE_WKT[z.key]   = z.wkt;
        });
      }
    }
  } catch(e) { console.warn('[admin] zones fallback:', e.message); }
}

const ACCEPTED_ROLES = ['volunteer', 'coordinator', 'manager', 'admin']; // Fix 302: + deelgebied-coördinator

let _unsubUsers = null;
let _unsubRequests = null, _requests = {}, _lastUsers = null; // Fix 285
// Fix 311: e-mailadressen staan afgeschermd in userPrivate/{uid} (niet meer in roles)
let _emails = {}, _unsubEmails = null;
const _withEmail = (u) => ({ ...u, email: _emails[u.uid] || u.email || '' });
let _adminUid   = null;
let _adminRole  = '';
// Fix 306: gebiedsbeheerder en deelgebied-coördinator beheren vrijwilligers in hun eigen gebieden
let _foundVolunteers = new Set(); // via e-mail gevonden gebruikers die (nog) niet in zijn gebieden zitten
function _staffView() { return _adminRole === 'manager' || _adminRole === 'coordinator'; }
function _myZones() {
  const me = (_lastUsers || []).find(u => u.uid === _adminUid);
  return Array.isArray(me?.zones) ? me.zones : [];
}
const _zNorm = z => String(z || '').replace('Hoornaar_', '');

// ======================= Overlay =======================
function createOverlay() {
  if (document.getElementById('admin-overlay')) return;

  // Fix 311: CSS staat in admin.css (gelinkt in index.html) — geen <style> meer vanuit JS (CSP)

  const el = document.createElement('div');
  el.id = 'admin-overlay';
  el.innerHTML = `
    <div id="admin-panel">
      <div id="admin-header">
        <strong>⚙️ Beheer</strong>
        <div style="display:flex;align-items:center;gap:10px;margin-left:auto;margin-right:8px">
          <a href="../privacy.html" target="_blank" style="font-size:12px;color:#0aa879;text-decoration:none;white-space:nowrap">🔒 Privacy</a>
          <button id="admin-request-delete" style="font-size:12px;color:#dc2626;background:none;border:none;cursor:pointer;padding:0;white-space:nowrap">Account verwijderen</button>
        </div>
        <button id="admin-close" title="Sluiten">✕</button>
      </div>
      <div class="adm-tabs" id="adm-tabs-bar">
        <button class="adm-tab active" data-tab="overzicht">📊 Overzicht</button>
        <button class="adm-tab adm-tab-admin" data-tab="users">👥 Gebruikers</button>
        <button class="adm-tab adm-tab-admin" data-tab="gebieden">📍 Gebieden</button>
        <button class="adm-tab adm-tab-admin" data-tab="sync">📄 CSV Import</button>
        <button class="adm-tab adm-tab-admin" data-tab="gbif">🌍 GBIF Sync</button>
      </div>
      <div id="admin-body"><p style="color:#64748b;padding:12px">Laden…</p></div>
      <p id="admin-footer">
        Nieuwe gebruikers verschijnen hier als <em>pending</em> na hun eerste login.
      </p>
    </div>`;
  document.body.appendChild(el);
  document.getElementById('admin-close').addEventListener('click', closeAdminOverlay);
  // Verberg 'Account verwijderen' voor admins — admins verwijderen zichzelf niet
  const delBtn = document.getElementById('admin-request-delete');
  if (delBtn) {
    if (_adminRole === 'admin') delBtn.style.display = 'none';
    else delBtn.addEventListener('click', () => window._requestAccountDeletion?.());
  }
  if (_beheerNieuw()) { const hl = delBtn?.parentElement; if (hl) hl.style.display = 'none'; } // Fix 313: links staan onderaan Overzicht
  el.addEventListener('click', e => { if (e.target === el) closeAdminOverlay(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAdminOverlay(); });
  // Tab wisselen
  el.querySelectorAll('.adm-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('.adm-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      // Footer alleen zichtbaar bij Gebruikers-tab (Fix 104)
      const footer = document.getElementById('admin-footer');
      if (footer) footer.style.display = btn.dataset.tab === 'users' ? '' : 'none';
      if (btn.dataset.tab === 'users') startListening();
      else if (btn.dataset.tab === 'sync') openSyncTab();
      else if (btn.dataset.tab === 'gbif') openGbifTab();
      else if (btn.dataset.tab === 'gebieden') openGebiedenTab();
      else if (btn.dataset.tab === 'overzicht') openOverzichtTab();
    });
  });
}

function setAdminBody(html) {
  const body = document.getElementById('admin-body');
  if (body) body.innerHTML = html;
}

export async function openAdminOverlay(callerRole) {
  const uid = auth.currentUser?.uid;
  if (!uid) { alert('Niet ingelogd.'); return; }
  _adminUid  = uid;
  _adminRole = callerRole || '';

  await _loadZonesAdmin(); // zones altijd vers laden bij openen beheer
  createOverlay();
  // Altijd alle tab-actief states resetten bij heropenen
  document.querySelectorAll('.adm-tab').forEach(b => b.classList.remove('active'));
  document.getElementById('admin-overlay').classList.add('open');

  // Role bepalen: gebruik meegegeven rol (sneller), of haal op uit Firestore
  let myRole = callerRole;
  if (!myRole) {
    try {
      const mySnap = await getDoc(doc(db, 'roles', uid));
      myRole = mySnap.data()?.role;
    } catch (e) {
      setAdminBody(`<p style="color:red;padding:12px">Fout bij rolcheck: ${e.code} — ${e.message}</p>`);
      return;
    }
  }

  const isAdmin   = myRole === 'admin';
  const isManager = myRole === 'manager';

  // Admin-only tabs tonen/verbergen
  document.querySelectorAll('.adm-tab-admin').forEach(tab => {
    // Gebieden tab ook voor gebiedsbeheerder; Gebruikers (Fix 306) ook voor deelgebied-coördinator
    if (tab.dataset.tab === 'gebieden') {
      tab.style.display = (isAdmin || isManager) ? '' : 'none';
    } else if (tab.dataset.tab === 'users') {
      tab.style.display = (isAdmin || isManager || myRole === 'coordinator') ? '' : 'none';
    } else {
      tab.style.display = isAdmin ? '' : 'none';
    }
  });

  if (isAdmin) {
    // Admin: standaard op Overzicht tab
    document.querySelectorAll('.adm-tab').forEach(b => b.classList.remove('active'));
    const overzichtTab = document.querySelector('.adm-tab[data-tab="overzicht"]');
    if (overzichtTab) overzichtTab.classList.add('active');
    const footer = document.getElementById('admin-footer');
    if (footer) footer.style.display = 'none';
    startListening();
    openOverzichtTab();
  } else if (myRole === 'manager' || myRole === 'coordinator' || myRole === 'volunteer') { // Fix 302
    // Manager/Vrijwilliger: Overzicht + Gebieden (voor manager) tabs, direct openen
    document.querySelectorAll('.adm-tab').forEach(b => b.classList.remove('active'));
    const overzichtTab = document.querySelector('.adm-tab[data-tab="overzicht"]');
    if (overzichtTab) overzichtTab.classList.add('active');
    const footer = document.getElementById('admin-footer');
    if (footer) footer.style.display = 'none';
    if (myRole === 'manager' || myRole === 'coordinator') startListening(); // Gebieden- en Gebruikers-tab
    openOverzichtTab();
  } else {
    setAdminBody(`<p style="color:red;padding:12px">Geen toegang. Jouw rol is: "${myRole}"</p>`);
  }
}

function closeAdminOverlay() {
  document.getElementById('admin-overlay')?.classList.remove('open');
  if (_unsubUsers) { _unsubUsers(); _unsubUsers = null; }
  if (_unsubRequests) { _unsubRequests(); _unsubRequests = null; }
  if (_unsubEmails) { _unsubEmails(); _unsubEmails = null; }
}

function startListening() {
  if (_unsubUsers) _unsubUsers();
  // Fix 285: aanvraaggegevens staan in een aparte collectie (alleen beheer kan die lezen)
  if (_unsubRequests) _unsubRequests();
  _requests = {};
  // Fix 308: staf mag niet de hele collectie lezen — per aanmelding in eigen gebied apart ophalen
  if (_staffView()) { _unsubRequests = null; }
  else _unsubRequests = onSnapshot(query(collection(db, 'accessRequests')), snap => {
    _requests = {};
    snap.docs.forEach(d => { _requests[d.id] = d.data(); });
    if (_lastUsers) renderTable(_lastUsers.map(u => ({ ...u, requestInfo: _requests[u.uid] })));
  }, () => { /* geen leesrechten (niet-admin): aanvraaggegevens simpelweg niet tonen */ });
  if (_unsubEmails) { _unsubEmails(); _unsubEmails = null; }
  if (!_staffView()) {
    _unsubEmails = onSnapshot(query(collection(db, 'userPrivate')), snap => {
      _emails = {};
      snap.docs.forEach(d => { _emails[d.id] = d.data().email || ''; });
      if (_lastUsers) renderTable(_lastUsers.map(u => ({ ...u, requestInfo: _requests[u.uid] })));
    }, () => {});
  }
  _unsubUsers = onSnapshot(query(collection(db, 'roles')), snap => {
    _lastUsers = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
    if (_staffView()) _fetchStaffRequests(); // Fix 308
    renderTable(_lastUsers.map(u => ({ ...u, requestInfo: _requests[u.uid] })));
  }, err => {
    setAdminBody(`<p style="color:red;padding:12px">Fout: ${err.code} — ${err.message}</p>`);
  });
}

// Fix 308: aanvraaggegevens van aanmeldingen in eigen gebied(en) één voor één ophalen
async function _fetchStaffRequests() {
  const mine = _myZones().map(_zNorm);
  const pend = (_lastUsers || []).filter(u => (!u.role || u.role === 'pending') && mine.includes(_zNorm(u.requestedZone)) && !_requests[u.uid]);
  let changed = false;
  for (const u of pend) {
    try { const s = await getDoc(doc(db, 'accessRequests', u.uid)); if (s.exists()) { _requests[u.uid] = s.data(); changed = true; } } catch {}
  }
  // Fix 311: e-mailadressen van aanmeldingen en leden in eigen gebied(en), één voor één
  const shown = (_lastUsers || []).filter(u => u.uid !== _adminUid && !(u.uid in _emails) && (
    ((!u.role || u.role === 'pending') && mine.includes(_zNorm(u.requestedZone))) ||
    (u.zones || []).some(z => mine.includes(_zNorm(z)))));
  for (const u of shown) {
    try { const s = await getDoc(doc(db, 'userPrivate', u.uid)); _emails[u.uid] = s.exists() ? (s.data().email || '') : ''; changed = true; }
    catch { _emails[u.uid] = ''; }
  }
  if (changed) renderTable(_lastUsers.map(u => ({ ...u, requestInfo: _requests[u.uid] })));
}

// ======================= Tabel =======================
function renderTable(users) {
  // Fix 314: alleen nog het kaartjesscherm (oude tabel verwijderd)
  users = (users || []).map(_withEmail);
  const t = document.querySelector('.adm-tab[data-tab="users"]');
  if (t && t.classList.contains('active')) _renderCards(users);
}

// ======================= Accepteer-dialoog =======================
window.adminOpenAcceptDialog = async (uid, email, currentName) => {
  document.getElementById('adm-accept-dialog')?.remove();

  // Laad huidige coördinatoren per zone voor hint
  let managerMap = {};
  try {
    const allRoles = await getDocs(collection(db, 'roles'));
    allRoles.forEach(d => {
      const data = d.data();
      if (data.role === 'manager' && Array.isArray(data.zones)) {
        data.zones.forEach(z => { if (!managerMap[z]) managerMap[z] = data.displayName || data.email || '?'; });
      }
    });
  } catch{}

  const staff = _staffView(); // Fix 306
  const reqZone = (_lastUsers || []).find(x => x.uid === uid)?.requestedZone || '';
  const zonesOptions = (staff ? _myZones() : KNOWN_ZONES).map(z => {
    const mgr = managerMap[z];
    const hint = mgr ? `<span style="font-size:11px;color:#94a3b8;margin-left:4px">(${_escHtml(mgr)})</span>` : '';
    const pre = _zNorm(reqZone) && _zNorm(reqZone) === _zNorm(z) ? 'checked' : ''; // Fix 308
    return `<label style="display:block;margin:3px 0">
      <input type="checkbox" name="adz" value="${_escHtml(z)}" ${pre}> ${_escHtml(z.replace('Hoornaar_',''))}${hint}
     </label>`;
  }).join('');

  const dlg = document.createElement('div');
  dlg.id = 'adm-accept-dialog';
  dlg.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10001;display:grid;place-items:center';
  dlg.innerHTML = `
    <div style="background:#fff;border-radius:10px;padding:24px;min-width:320px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.2)">
      <h3 style="margin:0 0 16px">Gebruiker accepteren</h3>
      <div style="color:#64748b;font-size:13px;margin-bottom:16px">${_escHtml(email)}</div>

      <label style="display:block;margin-bottom:12px">
        <span style="font-size:13px;color:#475569">Naam (weergavenaam)</span>
        <input id="adm-acc-name" type="text" value="${_escHtml(currentName)}"
          placeholder="Volledige naam"
          style="display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px"/>
      </label>

      <label style="display:block;margin-bottom:12px">
        <span style="font-size:13px;color:#475569">Rol</span>
        <select id="adm-acc-role" style="display:block;width:100%;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px">
          <option value="volunteer">👤 Vrijwilliger</option>
          ${_adminRole === 'coordinator' ? '' : '<option value="coordinator">🧭 Deelgebied-coördinator</option>'}
          ${staff ? '' : '<option value="manager">🗂️ Gebiedsbeheerder</option><option value="admin">⭐ Admin</option>'}
        </select>
      </label>

      <div style="margin-bottom:16px">
        <span style="font-size:13px;color:#475569">Gebied(en)</span>
        <div style="margin-top:6px;padding:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
          ${zonesOptions}
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button ${_call('adminCloseAcceptDialog')}
          style="padding:8px 16px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer">Annuleren</button>
        <button id="adm-acc-confirm"
          style="padding:8px 16px;border:0;border-radius:6px;background:#0aa879;color:#fff;font-weight:600;cursor:pointer">✓ Accepteren</button>
      </div>
    </div>`;

  document.body.appendChild(dlg);

  document.getElementById('adm-acc-confirm').addEventListener('click', async () => {
    const name  = document.getElementById('adm-acc-name').value.trim();
    const role  = document.getElementById('adm-acc-role').value;
    const zones = [...document.querySelectorAll('#adm-accept-dialog input[name="adz"]:checked')]
                    .map(cb => cb.value);
    if (staff && !zones.length) { alert('Kies minstens één gebied.'); return; } // Fix 306
    if (name.length > 100) { alert('Naam is te lang (max 100 tekens).'); return; }
    dlg.remove();
    await adminConfirmAccept(uid, email, name, role, zones);
  });
};

async function adminConfirmAccept(uid, email, name, role, zones) {
  try {
    // Fix 307: nieuwe vrijwilligers starten in de eenvoudige modus (ze kunnen dit zelf omzetten)
    const payload = { role, zones, displayName: name };
    if (role === 'volunteer') payload.simpleMode = true;
    await setDoc(doc(db, 'roles', uid), payload, { merge: true });
    // Fix 285: aanvraaggegevens (naam/plaats/reden) wissen — worden niet bewaard
    try { await deleteDoc(doc(db, 'accessRequests', uid)); } catch {}
    await sendWelcomeEmail(email, name, role, zones);
  } catch (e) {
    alert('Accepteren mislukt.');
  }
}

// ======================= Waarneming.nl CSV Import =======================
// Zones met hun bounding boxes [minLat, minLng, maxLat, maxLng]
// ZONE_BOUNDS en ZONE_WKT worden nu dynamisch geladen via _loadZonesAdmin()

function openSyncTab() {
  const lastSync = localStorage.getItem('wn_last_sync') || '';
  setAdminBody(
    '<div style="padding:16px;max-width:620px">' +
    '<h3 style="margin:0 0 4px;font-size:15px">&#x1F504; Import vanuit waarneming.nl</h3>' +
    '<p style="color:#64748b;font-size:13px;margin:0 0 16px;line-height:1.6">' +
    'Exporteer de waarnemingen van <strong>Aziatische hoornaar</strong> als CSV vanuit waarneming.nl ' +
    'en upload het bestand hier. Duplicaten worden automatisch overgeslagen.' +
    '</p>' +
    '<div style="background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:12px;margin-bottom:16px;font-size:12px;color:#166534">' +
    '<strong>Hoe exporteer je vanuit waarneming.nl?</strong><br>' +
    '1. Ga naar waarneming.nl &rarr; Verkennen &rarr; Soort zoeken: "Aziatische hoornaar"<br>' +
    '2. Filter op jouw gemeente/regio en gewenste periode<br>' +
    '3. Klik op <strong>Exporteren &rarr; CSV</strong> (rechts bovenaan de lijst)<br>' +
    '4. Upload het gedownloade bestand hieronder' +
    '</div>' +
    '<div class="adm-sync-row" style="flex-direction:column;align-items:flex-start;gap:10px">' +
    '<label style="font-size:12px;font-weight:600;color:#475569">CSV bestand selecteren</label>' +
    '<div style="display:flex;gap:8px;align-items:center;width:100%">' +
    '<input type="file" id="wn-csv-file" accept=".csv,.txt" style="flex:1;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px"/>' +
    '<button class="adm-sync-btn" id="wn-import-btn">&#9654; Importeren</button>' +
    '</div>' +
    (lastSync ? '<p style="font-size:11px;color:#94a3b8;margin:0">Laatste import: ' + new Date(lastSync).toLocaleString('nl-NL') + '</p>' : '') +
    '</div>' +
    '<div id="wn-log" class="adm-sync-log" style="min-height:80px;margin-top:14px">' +
    '<span style="color:#94a3b8">Selecteer een CSV bestand en klik op Importeren.</span>' +
    '</div>' +
    '</div>'
  );
  document.getElementById('wn-import-btn')?.addEventListener('click', () => {
    const file = document.getElementById('wn-csv-file')?.files[0];
    if (!file) { alert('Selecteer eerst een CSV bestand.'); return; }
    runCsvImport(file);
  });
}

function logSync(msg, color) {
  color = color || '#334155';
  const log = document.getElementById('wn-log');
  if (!log) return;
  if (log.querySelector('span')) log.innerHTML = '';
  const line = document.createElement('div');
  line.style.cssText = 'padding:2px 0;color:' + color;
  line.textContent = new Date().toLocaleTimeString('nl-NL') + ' \u2014 ' + msg;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function splitCsvLine(line, sep) {
  const result = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQ = !inQ; }
    else if (ch === sep && !inQ) { result.push(cur); cur = ''; }
    else { cur += ch; }
  }
  result.push(cur);
  return result;
}

function parseWaarnemingCsv(text) {
  const sep = (text.indexOf(';') > -1 && text.indexOf(';') < text.indexOf('\n')) ? ';' : ',';
  const lines = text.split('\n').map(function(l){ return l.trim(); }).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(sep).map(function(h){ return h.replace(/["\r]/g,'').toLowerCase().trim(); });

  function col(name) {
    const aliases = {
      id:       ['id','observation id','waarneming id','waarnemingid'],
      lat:      ['lat','latitude','breedtegraad','y'],
      lng:      ['lon','lng','longitude','lengtegraad','x'],
      date:     ['datum','date','waarneming datum','observatiedatum'],
      observer: ['waarnemer','observer','gebruiker','user'],
      number:   ['aantal','number','count'],
      location: ['locatie','location','plaatsnaam','locality','location name'],
      notes:    ['opmerking','notes','remarks','notitie','opmerkingen'],
      status:   ['status','validatiestatus','validation status'],
    };
    const list = aliases[name] || [name];
    for (let a = 0; a < list.length; a++) {
      const idx = headers.indexOf(list[a]);
      if (idx > -1) return idx;
    }
    return -1;
  }

  const idIdx  = col('id'),  latIdx = col('lat'), lngIdx = col('lng');
  const dateIdx = col('date'), obsIdx = col('observer'), numIdx = col('number');
  const locIdx = col('location'), notesIdx = col('notes'), statusIdx = col('status');

  if (latIdx === -1 || lngIdx === -1) return null;

  const obs = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = splitCsvLine(lines[i], sep);
    function get(idx) { return (idx > -1 && idx < parts.length) ? parts[idx].replace(/^"|"$/g,'').trim() : ''; }

    const lat = parseFloat(get(latIdx).replace(',','.'));
    const lng = parseFloat(get(lngIdx).replace(',','.'));
    if (isNaN(lat) || isNaN(lng)) continue;

    let date = get(dateIdx);
    if (/^\d{2}-\d{2}-\d{4}$/.test(date)) date = date.split('-').reverse().join('-');
    else if (/^\d{2}\/\d{2}\/\d{4}$/.test(date)) { const p = date.split('/'); date = p[2]+'-'+p[1]+'-'+p[0]; }

    obs.push({
      id:       get(idIdx) || ('csv_' + i),
      lat, lng,
      date:     date || new Date().toISOString().slice(0,10),
      by:       get(obsIdx) || 'waarneming.nl',
      aantal:   parseInt(get(numIdx)) || 1,
      location: get(locIdx),
      notes:    get(notesIdx),
      status:   get(statusIdx),
    });
  }
  return obs;
}

async function runCsvImport(file) {
  const btn = document.getElementById('wn-import-btn');
  btn.disabled = true; btn.textContent = '\u23F3 Bezig\u2026';
  logSync('CSV lezen: ' + file.name);

  const text = await file.text();
  const obs = parseWaarnemingCsv(text);

  if (!obs) {
    logSync('Fout: geen lat/lon kolommen gevonden. Controleer het bestand.', '#ef4444');
    btn.disabled = false; btn.textContent = '\u25BA Importeren'; return;
  }
  if (obs.length === 0) {
    logSync('Geen geldige rijen gevonden in CSV.', '#f59e0b');
    btn.disabled = false; btn.textContent = '\u25BA Importeren'; return;
  }
  logSync(obs.length + ' rijen gelezen.');

  const year = new Date().getFullYear().toString();
  let imported = 0, duplicates = 0, outOfZone = 0;

  for (let oi = 0; oi < obs.length; oi++) {
    const o = obs[oi];
    let zone = null;
    const zoneKeys = Object.keys(ZONE_BOUNDS);
    for (let zi = 0; zi < zoneKeys.length; zi++) {
      const z = zoneKeys[zi]; const bbox = ZONE_BOUNDS[z];
      if (o.lat >= bbox[0] && o.lat <= bbox[2] && o.lng >= bbox[1] && o.lng <= bbox[3]) { zone = z; break; }
    }
    if (!zone) { outOfZone++; continue; }

    const externalId = 'wn_' + o.id;
    const base = 'maps/' + year + '/' + zone + '/data';
    const existing = await getDocs(query(collection(db, base, 'markers'), where('externalId', '==', externalId)));
    if (!existing.empty) { duplicates++; continue; }

    const noteParts = [];
    if (o.notes) noteParts.push(o.notes);
    if (o.location) noteParts.push('\uD83D\uDCCD ' + o.location);
    if (o.status) noteParts.push('\u2714 ' + o.status);
    noteParts.push('Bron: waarneming.nl');

    await setDoc(doc(db, base, 'markers', externalId), {
      ..._importStamp(),
      id: externalId, type: 'hoornaar',
      lat: o.lat, lng: o.lng, date: o.date,
      by: o.by, aantal: o.aantal,
      note: noteParts.join('\n'),
      externalId, source: 'waarneming.nl',
    });
    imported++;
    logSync('\u2705 ' + o.date + ' | ' + o.by + ' | ' + zone + (o.location ? ' | ' + o.location : ''), '#0aa879');
  }

  localStorage.setItem('wn_last_sync', new Date().toISOString());
  logSync('\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500', '#e2e8f0');
  logSync('Klaar! ' + imported + ' geïmporteerd, ' + duplicates + ' duplicaten, ' + outOfZone + ' buiten gebieden.', imported > 0 ? '#0aa879' : '#f59e0b');
  btn.disabled = false; btn.textContent = '\u25BA Importeren';
}

// ======================= GBIF Synchronisatie =======================
// GBIF taxonKey voor Vespa velutina (Aziatische hoornaar)
const GBIF_TAXON_KEY = 1311477;
const GBIF_API = 'https://api.gbif.org/v1/occurrence/search';

function openGebiedenTab() {
  if (_beheerNieuw() && _adminRole === 'manager') { const b = document.getElementById('admin-body'); if (b) { _renderGebiedenNieuw(b); return; } } // Fix 313
  const body = document.getElementById('admin-body');
  if (!body) return;
  _renderGebiedenTab(body);
}

async function _renderGebiedenTab(body) {
  body.innerHTML = '<div style="padding:12px;color:#94a3b8;font-size:13px">Gebieden laden…</div>';
  await _loadZonesAdmin();

  const isAdmin = _adminRole === 'admin';

  // Huidige zones uit Firestore
  let allZones = [];
  try {
    const snap = await getDoc(doc(db, 'config', 'zones'));
    if (snap.exists() && Array.isArray(snap.data().zones)) {
      allZones = snap.data().zones;
    }
  } catch(e) {}

  if (!allZones.length) {
    allZones = [
      { key:'Zeist',      label:'Zeist',      lat:52.0893, lon:5.2425, zoom:13, bbox:[52.05,5.17,52.14,5.33] },
      { key:'Bilthoven',  label:'Bilthoven',  lat:52.1267, lon:5.1986, zoom:13, bbox:[52.09,5.14,52.18,5.26] },
      { key:'Driebergen', label:'Driebergen', lat:52.0561, lon:5.2867, zoom:13, bbox:[52.02,5.24,52.09,5.35] },
      { key:'Utrecht',    label:'Utrecht',    lat:52.0907, lon:5.1214, zoom:13, bbox:[52.04,5.03,52.15,5.18] },
    ];
  }

  // Voor coördinator: eigen zones ophalen
  let myZones = [];
  if (!isAdmin) {
    try {
      const mySnap = await getDoc(doc(db, 'roles', _adminUid));
      myZones = (mySnap.data()?.zones || []).map(z => z.toLowerCase());
    } catch(e) {}
  }

  // Welke zones zijn al aan een andere coördinator toegewezen?
  let assignedZones = new Set();
  if (!isAdmin) {
    try {
      const allRoles = await getDocs(collection(db, 'roles'));
      allRoles.forEach(d => {
        if (d.id !== _adminUid && d.data().role === 'manager') {
          (d.data().zones || []).forEach(z => assignedZones.add(z.toLowerCase()));
        }
      });
    } catch(e) {}
  }

  // Coördinator ziet alleen eigen gebieden
  const visibleZones = isAdmin ? allZones : allZones.filter(z => myZones.includes(z.key.toLowerCase()));

  // Bestaande zone-keys (voor check bij aanmaken nieuw gebied)
  const existingKeys = new Set(allZones.map(z => z.key.toLowerCase()));

  const rows = visibleZones.map((z,i) => {
    const realIdx = allZones.indexOf(z);
    return `<tr style="border-bottom:1px solid #f1f5f9">
      <td style="padding:6px 8px;font-weight:600;color:#1e293b">${_escHtml(z.label)}</td>
      <td style="padding:6px 8px;color:#64748b;font-size:12px">${z.key}</td>
      <td style="padding:6px 8px;color:#64748b;font-size:12px">${z.lat?.toFixed(4)}, ${z.lon?.toFixed(4)}</td>
      <td style="padding:6px 8px">
        ${isAdmin ? `<button ${_call('_editZone', realIdx)} style="padding:3px 8px;font-size:12px;border:1px solid #cbd5e1;border-radius:4px;cursor:pointer;background:#fff">✏️</button>` : ''}
        ${isAdmin ? `<button ${_call('_deleteZone', z.key)} style="padding:3px 8px;font-size:12px;border:1px solid #fca5a5;border-radius:4px;cursor:pointer;background:#fff;color:#dc2626">🗑️</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  // Coördinator: toon "+ Nieuw gebied" alleen als er nog onbezette zones zijn
  // (zones die bestaan in Firestore maar niet aan hen of een andere coordinator zijn toegewezen)
  const canAddNew = isAdmin || true; // coördinator mag altijd nieuwe aanmaken (check bij opslaan)

  body.innerHTML = `
    <div style="padding:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 style="margin:0;font-size:14px;color:#1e293b">📍 ${isAdmin ? 'Gebieden beheren' : 'Mijn gebieden'}</h3>
        ${isAdmin ? `<button id="zone-add-btn" style="padding:6px 14px;border-radius:6px;border:none;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer">+ Nieuw gebied</button>` : ''}
      </div>
      ${!isAdmin ? `<p style="font-size:12px;color:#64748b;margin:0 0 12px;background:#f0fdf4;padding:8px 10px;border-radius:6px;border-left:3px solid #0aa879">
        Je ziet alleen de gebieden die de admin aan jou heeft toegewezen. Nieuwe gebieden aanmaken en toewijzen doet de admin. De vliegtijd per gebied kun je hieronder zelf instellen.
      </p>` : ''}
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="background:#f8fafc;color:#64748b;font-size:11px">
          <th style="text-align:left;padding:6px 8px">Naam</th>
          <th style="text-align:left;padding:6px 8px">Sleutel</th>
          <th style="text-align:left;padding:6px 8px">Centrum</th>
          <th style="padding:6px 8px"></th>
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="4" style="padding:12px;color:#94a3b8;font-size:12px">Geen gebieden toegewezen</td></tr>'}</tbody>
      </table>
      <p style="font-size:11px;color:#94a3b8;margin-top:12px">
        Gebieden worden direct beschikbaar na opslaan. Gebruikers moeten de app herladen.
      </p>

      <!-- Vliegtijd instelling per gebied -->
      <div style="margin-top:20px;padding-top:16px;border-top:1px solid #e2e8f0">
        <h3 style="margin:0 0 8px;font-size:14px;color:#1e293b">⏱️ Vliegtijd instelling</h3>
        <p style="font-size:12px;color:#64748b;margin:0 0 10px">
          Bepaalt hoe de stopwatch de afstand berekent, per gebied.<br>
          Standaard: 4 minuten (240s) = 400m → 0.6 seconden per meter.
        </p>
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <label style="font-size:13px">
            Gebied
            <select id="flight-zone" style="display:block;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px">
              ${visibleZones.map(z => `<option value="${_escHtml(z.key)}">${_escHtml(z.label)}</option>`).join('')}
            </select>
          </label>
          <label style="font-size:13px">
            Seconden per meter
            <input id="flight-spm" type="number" min="0.1" max="5" step="0.05" value="0.60"
              style="display:block;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px;width:110px"/>
          </label>
          <div style="font-size:12px;color:#64748b" id="flight-spm-info"></div>
          <button id="flight-spm-save" style="padding:8px 16px;border-radius:6px;border:none;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer">Opslaan</button>
        </div>
        <div style="font-size:11px;color:#94a3b8;margin-top:6px">
          Voorbeelden: 0.6 s/m = 4 min→400m · 0.5 s/m = 5 min→600m · 1.0 s/m = 4 min→240m
        </div>
      </div>

      <!-- Fix 304: marge rond het gebied (gebiedsgrens) -->
      <div style="margin-top:20px;padding-top:16px;border-top:1px solid #e2e8f0">
        <h3 style="margin:0 0 8px;font-size:14px;color:#1e293b">📏 Marge rond het gebied · 🌍 GBIF</h3>
        <p style="font-size:12px;color:#64748b;margin:0 0 10px">
          Meldingen kunnen alleen binnen de deelgebieden plus deze marge. Gebieden met een groot
          buitengebied kunnen een ruimere marge krijgen. Standaard 2 km; 0 = alleen binnen de deelgebieden.
        </p>
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <label style="font-size:13px">
            Gebied
            <select id="margin-zone" style="display:block;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px">
              ${visibleZones.map(z => `<option value="${_escHtml(z.key)}">${_escHtml(z.label)}</option>`).join('')}
            </select>
          </label>
          <label style="font-size:13px;display:flex;align-items:center;gap:6px;align-self:center">
            <input id="gbif-show" type="checkbox" checked/> 🌍 GBIF-waarnemingen tonen
          </label>
          <label style="font-size:13px">
            Marge (km)
            <input id="margin-km" type="number" min="0" max="25" step="0.5" value="2"
              style="display:block;margin-top:4px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px;width:90px"/>
          </label>
          <button id="margin-save" style="padding:8px 16px;border-radius:6px;border:none;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer">Opslaan</button>
        </div>
        <div style="font-size:12px;color:#64748b;margin-top:6px" id="margin-info"></div>
      </div>
    </div>`;

  document.getElementById('zone-add-btn')?.addEventListener('click', () => window._editZone(-1));

  // Vliegtijd: laad waarde bij zone-wissel
  const spmInput    = body.querySelector('#flight-spm');
  const spmInfo     = body.querySelector('#flight-spm-info');
  const zoneSelect  = body.querySelector('#flight-zone');

  async function loadSpmForZone(zoneKey) {
    const v = await _getFlightSpm(zoneKey);
    if (spmInput) spmInput.value = v.toFixed(2);
    updateSpmInfo();
  }
  function updateSpmInfo() {
    const v = parseFloat(spmInput?.value);
    if (!v) return;
    spmInfo.textContent = `→ 4 min = ${Math.round(240/v)} m · 3 min = ${Math.round(180/v)} m · 5 min = ${Math.round(300/v)} m`;
  }
  zoneSelect?.addEventListener('change', () => loadSpmForZone(zoneSelect.value));
  spmInput?.addEventListener('input', updateSpmInfo);
  // Laad waarde voor eerste zone
  if (zoneSelect?.value) loadSpmForZone(zoneSelect.value);

  body.querySelector('#flight-spm-save')?.addEventListener('click', async () => {
    const v = parseFloat(spmInput?.value);
    const zoneKey = zoneSelect?.value;
    if (!v || v <= 0) { alert('Vul een geldige waarde in'); return; }
    if (!zoneKey) { alert('Selecteer een gebied'); return; }
    try {
      await setDoc(doc(db, 'config', `settings_${zoneKey}`), { secondsPerMeter: v }, { merge: true });
      const zoneName = visibleZones.find(z=>z.key===zoneKey)?.label || zoneKey;
      spmInfo.textContent = `✅ Opgeslagen voor ${zoneName}`;
      spmInfo.style.color = '#0aa879';
    } catch(e) { alert('Opslaan mislukt: ' + e.message); }
  });

  // Fix 304: marge rond het gebied laden/opslaan
  const mZone = body.querySelector('#margin-zone'), mKm = body.querySelector('#margin-km'), mInfo = body.querySelector('#margin-info');
  async function loadMargin(zoneKey) {
    try {
      const s = await getDoc(doc(db, 'config', `settings_${zoneKey}`));
      const km = s.exists() ? Number(s.data().marginKm) : NaN;
      if (mKm) mKm.value = Number.isFinite(km) ? km : 2;
      const gb = body.querySelector('#gbif-show'); if (gb) gb.checked = !(s.exists() && s.data().showGbif === false); // Fix 309
      if (mInfo) { mInfo.textContent = ''; mInfo.style.color = '#64748b'; }
    } catch {}
  }
  mZone?.addEventListener('change', () => loadMargin(mZone.value));
  if (mZone?.value) loadMargin(mZone.value);
  body.querySelector('#margin-save')?.addEventListener('click', async () => {
    const v = Number(mKm?.value);
    const zoneKey = mZone?.value;
    if (!Number.isFinite(v) || v < 0 || v > 25) { alert('Vul een marge in tussen 0 en 25 km'); return; }
    if (!zoneKey) { alert('Selecteer een gebied'); return; }
    try {
      const showGbif = !!body.querySelector('#gbif-show')?.checked; // Fix 309: geldt voor iedereen in het gebied
      await setDoc(doc(db, 'config', `settings_${zoneKey}`), { marginKm: v, showGbif }, { merge: true });
      const zoneName = visibleZones.find(z => z.key === zoneKey)?.label || zoneKey;
      mInfo.textContent = `✅ Opgeslagen voor ${zoneName}. De grens wordt bijgewerkt zodra dit gebied op de kaart open staat.`;
      mInfo.style.color = '#0aa879';
      window.dispatchEvent(new CustomEvent('hz-area-settings', { detail: { zone: zoneKey } }));
    } catch(e) { alert('Opslaan mislukt'); }
  });

  // Edit/delete handlers
  window._zoneData = allZones;

  window._deleteZone = async (key) => {
    if (!confirm(`Gebied "${key}" verwijderen?\n\nDe kaartdata blijft bewaard maar het gebied is niet meer selecteerbaar.`)) return;
    const updated = allZones.filter(z => z.key !== key);
    await setDoc(doc(db, 'config', 'zones'), { zones: updated });
    _renderGebiedenTab(body);
  };

  window._editZone = (idx) => {
    const zone = idx >= 0 ? allZones[idx] : { key:'', label:'', lat:52.09, lon:5.12, zoom:13, bbox:null };
    const isNew = idx < 0;
    _showZoneEditModal(zone, isNew, async (updated) => {
      let newList;
      if (isNew) {
        // Check duplicate key
        if (allZones.some(z => z.key === updated.key)) {
          alert(`Sleutel "${updated.key}" bestaat al.`); return;
        }
        // Coördinator check: is dit gebied al aan een andere coördinator toegewezen?
        if (!isAdmin) {
          try {
            const allRoles = await getDocs(collection(db, 'roles'));
            const taken = [];
            allRoles.forEach(d => {
              if (d.id !== _adminUid && d.data().role === 'manager') {
                if ((d.data().zones || []).map(z=>z.toLowerCase()).includes(updated.key.toLowerCase())) {
                  taken.push(d.data().displayName || d.data().email || d.id);
                }
              }
            });
            if (taken.length > 0) {
              alert(`Dit gebied is al toegewezen aan gebiedsbeheerder: ${taken.join(', ')}.\nNeem contact op met de admin.`);
              return;
            }
          } catch(e) {}
        }
        newList = [...allZones, updated];
        // Coördinator: wijs dit nieuwe gebied ook direct aan zichzelf toe
        if (!isAdmin) {
          try {
            const mySnap = await getDoc(doc(db, 'roles', _adminUid));
            const myZonesNow = mySnap.data()?.zones || [];
            if (!myZonesNow.includes(updated.key)) {
              await setDoc(doc(db, 'roles', _adminUid), { zones: [...myZonesNow, updated.key] }, { merge: true });
            }
          } catch(e) {}
        }
      } else {
        newList = allZones.map((z,i) => i === idx ? updated : z);
      }
      await setDoc(doc(db, 'config', 'zones'), { zones: newList });
      await _loadZonesAdmin();
      _renderGebiedenTab(body);
    });
  };
}

function _showZoneEditModal(zone, isNew, onSave) {
  const existing = document.getElementById('zone-edit-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'zone-edit-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9300;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5)';

  const dfl = zone.lat || 52.09;
  const dfo = zone.lon || 5.12;

  modal.innerHTML = `
    <div style="background:#fff;border-radius:12px;padding:20px 24px;width:380px;max-width:95vw;box-shadow:0 8px 32px rgba(0,0,0,.25);max-height:92vh;overflow-y:auto">
      <h3 style="margin:0 0 16px;font-size:15px">${isNew ? '➕ Nieuw gebied' : '✏️ Gebied bewerken'}</h3>
      <div style="display:flex;flex-direction:column;gap:10px;font-size:13px">
        <label>Naam (weergave)
          <input id="ze-label" value="${_escHtml(zone.label||'')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:5px;margin-top:3px;font-size:13px;box-sizing:border-box"/>
        </label>
        <label>Sleutel (interne ID, geen spaties)
          <input id="ze-key" value="${_escHtml(zone.key||'')}" ${isNew?'':'readonly style="opacity:0.6"'} style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:5px;margin-top:3px;font-size:13px;box-sizing:border-box" placeholder="bijv. Doorn"/>
        </label>

        <!-- Kaart-picker voor centrumcoördinaat -->
        <div>
          <div style="font-size:12px;color:#475569;margin-bottom:4px;font-weight:600">📍 Klik op de kaart om het centrum te kiezen</div>
          <div id="ze-picker-map" style="height:200px;border-radius:8px;border:1px solid #cbd5e1;overflow:hidden;cursor:crosshair"></div>
          <div id="ze-picker-hint" style="font-size:11px;color:#94a3b8;margin-top:3px">Klik op een locatie — coördinaten worden automatisch ingevuld</div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:end">
          <label>Lat centrum<input id="ze-lat" type="number" step="0.0001" value="${dfl}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:5px;margin-top:3px;font-size:13px;box-sizing:border-box"/></label>
          <label>Lon centrum<input id="ze-lon" type="number" step="0.0001" value="${dfo}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:5px;margin-top:3px;font-size:13px;box-sizing:border-box"/></label>
          <button id="ze-lookup" style="padding:6px 8px;border-radius:5px;border:1px solid #0aa879;background:#f0fdf4;color:#0aa879;cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap">🔍 Zoek bbox</button>
        </div>
        <label>Zoom niveau (11–15)
          <input id="ze-zoom" type="number" min="11" max="15" value="${zone.zoom||13}" style="width:80px;padding:6px;border:1px solid #cbd5e1;border-radius:5px;margin-top:3px;font-size:13px"/>
        </label>

        <!-- Bbox preview -->
        <div id="ze-map-preview" style="display:none;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0">
          <img id="ze-map-img" style="width:100%;display:block" alt="Kaartpreview"/>
          <div id="ze-map-label" style="font-size:11px;color:#64748b;padding:4px 8px;background:#f8fafc"></div>
        </div>

        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px;font-size:12px;color:#475569">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
            <strong>Bounding box</strong>
            <span id="ze-bbox-src" style="font-size:11px;color:#94a3b8"></span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
            <label>Min lat<input id="ze-bmin-lat" type="number" step="0.001" value="${zone.bbox?zone.bbox[0]:(dfl-0.07).toFixed(3)}" style="width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box"/></label>
            <label>Min lon<input id="ze-bmin-lon" type="number" step="0.001" value="${zone.bbox?zone.bbox[1]:(dfo-0.1).toFixed(3)}" style="width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box"/></label>
            <label>Max lat<input id="ze-bmax-lat" type="number" step="0.001" value="${zone.bbox?zone.bbox[2]:(dfl+0.07).toFixed(3)}" style="width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box"/></label>
            <label>Max lon<input id="ze-bmax-lon" type="number" step="0.001" value="${zone.bbox?zone.bbox[3]:(dfo+0.1).toFixed(3)}" style="width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box"/></label>
          </div>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:16px">
        <button id="ze-cancel" style="flex:1;padding:8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-size:13px">Annuleren</button>
        <button id="ze-save" style="flex:2;padding:8px;border-radius:6px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-size:13px;font-weight:600">Opslaan</button>
      </div>
      <div id="ze-error" style="font-size:12px;color:#dc2626;margin-top:6px;min-height:16px"></div>
    </div>`;
  document.body.appendChild(modal);

  // Initialiseer Leaflet picker kaart
  let pickerMarker = null;
  const pickerMap = L.map('ze-picker-map', { zoomControl: true, attributionControl: false }).setView([dfl, dfo], 11);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(pickerMap);

  // Toon bestaand centrum als marker
  if (zone.lat && zone.lon) {
    pickerMarker = L.marker([zone.lat, zone.lon]).addTo(pickerMap);
  }

  pickerMap.on('click', (e) => {
    const { lat, lng } = e.latlng;
    // Marker plaatsen of verplaatsen
    if (pickerMarker) pickerMarker.setLatLng([lat, lng]);
    else pickerMarker = L.marker([lat, lng]).addTo(pickerMap);
    // Velden invullen (4 decimalen)
    modal.querySelector('#ze-lat').value = lat.toFixed(5);
    modal.querySelector('#ze-lon').value = lng.toFixed(5);
    modal.querySelector('#ze-picker-hint').textContent = `📍 ${lat.toFixed(5)}, ${lng.toFixed(5)} — klik op 🔍 Zoek bbox`;
    modal.querySelector('#ze-picker-hint').style.color = '#0aa879';
  });

  // Leaflet heeft invalidateSize nodig als de container net zichtbaar is
  setTimeout(() => pickerMap.invalidateSize(), 100);

  // Auto-fill sleutel vanuit naam
  if (isNew) {
    modal.querySelector('#ze-label').addEventListener('input', e => {
      const key = e.target.value.trim().replace(/\s+/g,'_').replace(/[^a-zA-Z0-9_]/g,'');
      modal.querySelector('#ze-key').value = key;
    });
  }

  // Tweede Leaflet kaart voor bbox visualisatie en aanpassing
  let bboxMap = null;
  let bboxRect = null;

  function _initBboxMap() {
    if (bboxMap) return; // al geïnitialiseerd
    const container = modal.querySelector('#ze-map-preview');
    container.style.display = 'block';
    container.innerHTML = `<div id="ze-bbox-map" style="height:200px;border-radius:8px 8px 0 0"></div>
      <div style="font-size:11px;color:#64748b;padding:5px 8px;background:#f8fafc;display:flex;justify-content:space-between">
        <span id="ze-bbox-coords">–</span>
        <span style="color:#94a3b8">Sleep hoekpunten om de box aan te passen</span>
      </div>`;
    bboxMap = L.map('ze-bbox-map', { zoomControl: true, attributionControl: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(bboxMap);
    setTimeout(() => bboxMap.invalidateSize(), 100);
  }

  function _updateBboxMap() {
    const minLat = parseFloat(modal.querySelector('#ze-bmin-lat').value);
    const minLon = parseFloat(modal.querySelector('#ze-bmin-lon').value);
    const maxLat = parseFloat(modal.querySelector('#ze-bmax-lat').value);
    const maxLon = parseFloat(modal.querySelector('#ze-bmax-lon').value);
    if (isNaN(minLat)||isNaN(minLon)||isNaN(maxLat)||isNaN(maxLon)) return;

    _initBboxMap();

    // Verwijder bestaande rechthoek en hoekmarkers
    if (bboxRect) { bboxMap.removeLayer(bboxRect); bboxRect = null; }
    if (bboxMap._cornerMarkers) { bboxMap._cornerMarkers.forEach(m => bboxMap.removeLayer(m)); }
    bboxMap._cornerMarkers = [];

    // Teken rechthoek
    bboxRect = L.rectangle([[minLat, minLon],[maxLat, maxLon]], {
      color: '#0aa879', weight: 2, fillOpacity: 0.15
    }).addTo(bboxMap);
    bboxMap.fitBounds([[minLat, minLon],[maxLat, maxLon]], { padding: [20,20] });

    // Label bijwerken
    const lbl = modal.querySelector('#ze-bbox-coords');
    if (lbl) lbl.textContent = `${minLat.toFixed(3)},${minLon.toFixed(3)} → ${maxLat.toFixed(3)},${maxLon.toFixed(3)}`;

    // Hoekmarkers toevoegen voor aanpassen
    const corners = [
      { lat: minLat, lon: minLon, updateMinLat: true,  updateMinLon: true  },
      { lat: maxLat, lon: minLon, updateMinLat: false, updateMinLon: true  },
      { lat: maxLat, lon: maxLon, updateMinLat: false, updateMinLon: false },
      { lat: minLat, lon: maxLon, updateMinLat: true,  updateMinLon: false },
    ];
    const cornerIcon = L.divIcon({ html:'<div style="width:12px;height:12px;background:#0aa879;border:2px solid #fff;border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>', iconSize:[12,12], iconAnchor:[6,6], className:'' });

    corners.forEach(c => {
      const m = L.marker([c.lat, c.lon], { icon: cornerIcon, draggable: true }).addTo(bboxMap);
      m.on('drag', e => {
        const { lat, lng } = e.latlng;
        if (c.updateMinLat) modal.querySelector('#ze-bmin-lat').value = lat.toFixed(4);
        else                modal.querySelector('#ze-bmax-lat').value = lat.toFixed(4);
        if (c.updateMinLon) modal.querySelector('#ze-bmin-lon').value = lng.toFixed(4);
        else                modal.querySelector('#ze-bmax-lon').value = lng.toFixed(4);
        // Rechthoek live updaten
        const nMinLat = parseFloat(modal.querySelector('#ze-bmin-lat').value);
        const nMinLon = parseFloat(modal.querySelector('#ze-bmin-lon').value);
        const nMaxLat = parseFloat(modal.querySelector('#ze-bmax-lat').value);
        const nMaxLon = parseFloat(modal.querySelector('#ze-bmax-lon').value);
        bboxRect?.setBounds([[nMinLat,nMinLon],[nMaxLat,nMaxLon]]);
        const lbl2 = modal.querySelector('#ze-bbox-coords');
        if (lbl2) lbl2.textContent = `${nMinLat.toFixed(3)},${nMinLon.toFixed(3)} → ${nMaxLat.toFixed(3)},${nMaxLon.toFixed(3)}`;
      });
      m.on('dragend', () => _updateBboxMap()); // herrender alle hoekmarkers
      bboxMap._cornerMarkers.push(m);
    });
  }

  // Bbox opzoeken via Nominatim bij lat/lon
  // Handmatige invoer lat/lon → marker op kaart bijwerken
  ['ze-lat','ze-lon'].forEach(id => {
    modal.querySelector('#'+id).addEventListener('change', () => {
      const lat = parseFloat(modal.querySelector('#ze-lat').value);
      const lon = parseFloat(modal.querySelector('#ze-lon').value);
      if (!isNaN(lat) && !isNaN(lon)) {
        if (pickerMarker) pickerMarker.setLatLng([lat, lon]);
        else pickerMarker = L.marker([lat, lon]).addTo(pickerMap);
        pickerMap.setView([lat, lon], pickerMap.getZoom());
      }
    });
  });

  modal.querySelector('#ze-lookup').addEventListener('click', async () => {
    const lat = parseFloat(modal.querySelector('#ze-lat').value);
    const lon = parseFloat(modal.querySelector('#ze-lon').value);
    const btn = modal.querySelector('#ze-lookup');
    const src = modal.querySelector('#ze-bbox-src');
    if (isNaN(lat)||isNaN(lon)) { modal.querySelector('#ze-error').textContent='Vul eerst een coördinaat in'; return; }
    btn.textContent = '⏳'; btn.disabled = true;
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=12`, {headers:{'Accept-Language':'nl'}});
      const d = await r.json();
      const bb = d.boundingbox; // [minLat, maxLat, minLon, maxLon] — Nominatim volgorde!
      if (bb && bb.length === 4) {
        const minLat = parseFloat(bb[0]), maxLat = parseFloat(bb[1]);
        const minLon = parseFloat(bb[2]), maxLon = parseFloat(bb[3]);
        modal.querySelector('#ze-bmin-lat').value = minLat.toFixed(4);
        modal.querySelector('#ze-bmin-lon').value = minLon.toFixed(4);
        modal.querySelector('#ze-bmax-lat').value = maxLat.toFixed(4);
        modal.querySelector('#ze-bmax-lon').value = maxLon.toFixed(4);
        if (src) src.textContent = `📍 ${d.display_name?.split(',').slice(0,2).join(',')||'Nominatim'}`;
        _updateBboxMap();
      } else {
        modal.querySelector('#ze-error').textContent = 'Geen bbox gevonden voor deze coördinaat';
      }
    } catch(e) {
      modal.querySelector('#ze-error').textContent = 'Fout: ' + e.message;
    } finally {
      btn.textContent = '🔍 Zoek bbox'; btn.disabled = false;
    }
  });

  // Preview updaten bij handmatige bbox-aanpassing
  ['ze-bmin-lat','ze-bmin-lon','ze-bmax-lat','ze-bmax-lon'].forEach(id => {
    modal.querySelector('#'+id).addEventListener('change', _updateBboxMap);
  });

  // Direct preview tonen als bbox al ingevuld is
  if (zone.bbox) _updateBboxMap();

  modal.querySelector('#ze-cancel').onclick = () => { pickerMap.remove(); if(bboxMap) bboxMap.remove(); modal.remove(); };
  modal.querySelector('#ze-save').onclick = () => {
    const label = modal.querySelector('#ze-label').value.trim();
    const key   = modal.querySelector('#ze-key').value.trim();
    const lat   = parseFloat(modal.querySelector('#ze-lat').value);
    const lon   = parseFloat(modal.querySelector('#ze-lon').value);
    const zoom  = parseInt(modal.querySelector('#ze-zoom').value) || 13;
    const bMinLat = parseFloat(modal.querySelector('#ze-bmin-lat').value);
    const bMinLon = parseFloat(modal.querySelector('#ze-bmin-lon').value);
    const bMaxLat = parseFloat(modal.querySelector('#ze-bmax-lat').value);
    const bMaxLon = parseFloat(modal.querySelector('#ze-bmax-lon').value);
    const errEl = modal.querySelector('#ze-error');

    if (!label) { errEl.textContent = 'Naam is verplicht'; return; }
    if (!key || !/^[a-zA-Z0-9_]+$/.test(key)) { errEl.textContent = 'Sleutel mag alleen letters, cijfers en _ bevatten'; return; }
    if (isNaN(lat) || isNaN(lon)) { errEl.textContent = 'Vul geldige coördinaten in'; return; }

    const bbox = [bMinLat, bMinLon, bMaxLat, bMaxLon];
    const wkt = `POLYGON((${bMinLon} ${bMinLat},${bMaxLon} ${bMinLat},${bMaxLon} ${bMaxLat},${bMinLon} ${bMaxLat},${bMinLon} ${bMinLat}))`;

    onSave({ key, label, lat, lon, zoom, bbox, wkt });
    pickerMap.remove(); if(bboxMap) bboxMap.remove(); modal.remove();
  };
}

// ZONE_WKT wordt dynamisch geladen via _loadZonesAdmin()

function openGbifTab() {
  const lastSync = localStorage.getItem('gbif_last_sync') || '';
  const defaultDate = lastSync
    ? lastSync.slice(0, 10)
    : new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);

  setAdminBody(
    '<div style="padding:16px;max-width:620px">' +
    '<h3 style="margin:0 0 4px;font-size:15px">&#x1F30D; GBIF Synchronisatie</h3>' +
    '<p style="color:#64748b;font-size:13px;margin:0 0 14px;line-height:1.6">' +
    'Haalt waarnemingen van <strong>Aziatische hoornaar</strong> (Vespa velutina) op via de ' +
    'gratis publieke GBIF API — geen account of token nodig.' +
    '</p>' +
    '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:12px;color:#1e40af">' +
    '&#x2139;&#xFE0F; GBIF ontvangt zijn data van waarneming.nl (observation.org) via automatische nachtelijke synchronisatie. ' +
    'Recente waarnemingen van vandaag zijn mogelijk nog niet beschikbaar.' +
    '</div>' +
    '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:14px;flex-wrap:wrap">' +
    '<div>' +
    '<label style="font-size:12px;font-weight:600;color:#475569;display:block;margin-bottom:4px">Synchroniseren vanaf</label>' +
    '<input type="date" id="gbif-date" class="adm-sync-input" style="max-width:170px" value="' + defaultDate + '"/>' +
    '</div>' +
    '<button class="adm-sync-btn" id="gbif-sync-btn">&#9654; Synchroniseren</button>' +
    '<button id="gbif-clean-btn" style="padding:7px 12px;border-radius:6px;border:1px solid #fca5a5;background:#fff;color:#dc2626;font-size:13px;font-weight:600;cursor:pointer">🗑️ Alle GBIF verwijderen</button>' +
    '<button id="gbif-debug-btn" style="padding:7px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:13px;cursor:pointer">🔍 Toon ruwe velden</button>' +
    '</div>' +
    (lastSync ? '<p style="font-size:11px;color:#94a3b8;margin:0 0 12px">Laatste sync: ' + new Date(lastSync).toLocaleString('nl-NL') + '</p>' : '') +
    '<div id="gbif-log" class="adm-sync-log" style="min-height:80px">' +
    '<span style="color:#94a3b8">Klik op Synchroniseren om GBIF te bevragen.</span>' +
    '</div>' +
    '</div>'
  );

  document.getElementById('gbif-sync-btn')?.addEventListener('click', runGbifSync);
  document.getElementById('gbif-clean-btn')?.addEventListener('click', runGbifCleanup);
  document.getElementById('gbif-debug-btn')?.addEventListener('click', runGbifDebug);
}

function logGbif(msg, color) {
  color = color || '#334155';
  const log = document.getElementById('gbif-log');
  if (!log) return;
  if (log.querySelector('span')) log.innerHTML = '';
  const line = document.createElement('div');
  line.style.cssText = 'padding:2px 0;color:' + color;
  line.textContent = new Date().toLocaleTimeString('nl-NL') + ' \u2014 ' + msg;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

async function runGbifDebug() {
  const log = document.getElementById('gbif-log');
  if(log) log.innerHTML = '<span style="color:#94a3b8">Eerste waarneming ophalen…</span>';
  try {
    const zone = Object.keys(ZONE_WKT)[0];
    const wkt = ZONE_WKT[zone];
    const url = GBIF_API + '?taxonKey=' + GBIF_TAXON_KEY +
      '&geometry=' + encodeURIComponent(wkt) +
      '&hasCoordinate=true&limit=1';
    const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
    const data = await resp.json();
    const o = data.results?.[0];
    if(!o){ logGbif('Geen resultaten gevonden.', '#f59e0b'); return; }

    // Toon alle velden gesorteerd
    const relevant = {
      gbifID: o.gbifID,
      decimalLatitude: o.decimalLatitude,
      decimalLongitude: o.decimalLongitude,
      verbatimLatitude: o.verbatimLatitude,
      verbatimLongitude: o.verbatimLongitude,
      coordinateUncertaintyInMeters: o.coordinateUncertaintyInMeters,
      coordinatePrecision: o.coordinatePrecision,
      eventDate: o.eventDate,
      year: o.year, month: o.month, day: o.day,
      recordedBy: o.recordedBy,
      identifiedBy: o.identifiedBy,
      individualCount: o.individualCount,
      occurrenceRemarks: o.occurrenceRemarks,
      behavior: o.behavior,
      lifeStage: o.lifeStage,
      sex: o.sex,
      locality: o.locality,
      municipality: o.municipality,
      county: o.county,
      stateProvince: o.stateProvince,
      country: o.country,
      basisOfRecord: o.basisOfRecord,
      datasetName: o.datasetName,
      collectionCode: o.collectionCode,
      institutionCode: o.institutionCode,
      occurrenceID: o.occurrenceID,
      taxonMatchType: o.taxonMatchType,
      issues: o.issues,
      establishmentMeans: o.establishmentMeans,
    };

    // Toon in log als tabel
    if(log){
      let html = '<div style="font-size:11px;font-family:monospace">';
      html += `<div style="font-weight:700;margin-bottom:6px;color:#0f172a">GBIF occurrence #${o.gbifID} (${zone})</div>`;
      html += '<table style="border-collapse:collapse;width:100%">';
      for(const [k,v] of Object.entries(relevant)){
        const val = v == null ? '<span style="color:#cbd5e1">null</span>' :
          Array.isArray(v) ? v.join(', ') : String(v);
        const highlight = ['decimalLatitude','decimalLongitude','verbatimLatitude','verbatimLongitude','coordinateUncertaintyInMeters'].includes(k)
          ? 'background:#fef3c7' : '';
        html += `<tr style="${highlight}">
          <td style="padding:2px 6px;color:#64748b;white-space:nowrap">${k}</td>
          <td style="padding:2px 6px;color:#1e293b;word-break:break-all">${val}</td>
        </tr>`;
      }
      html += '</table></div>';
      log.innerHTML = html;
    }
  } catch(e) {
    logGbif('Fout: ' + e.message, '#ef4444');
  }
}

async function runGbifCleanup() {
  if (!confirm('Alle GBIF waarnemingen verwijderen uit alle jaren en zones?\nDit kan niet ongedaan worden gemaakt.')) return;
  const btn = document.getElementById('gbif-clean-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Bezig…'; }
  logGbif('Start verwijderen van alle GBIF markers…', '#f59e0b');

  let total = 0;
  try {
    // Loop door alle bekende zones en jaren (haal jaren dynamisch op)
    const zoneNames = Object.keys(ZONE_WKT);
    // Jaren: haal alle subcollecties op via maps/{year} — we proberen 2020-huidig jaar
    const currentYear = new Date().getFullYear();
    const years = [];
    for (let y = 2020; y <= currentYear; y++) years.push(String(y));

    for (const year of years) {
      for (const zone of zoneNames) {
        const colRef = collection(db, 'maps', year, zone, 'data', 'markers');
        const snap = await getDocs(query(colRef, where('source', '==', 'GBIF')));
        if (snap.empty) continue;
        logGbif(`${year}/${zone}: ${snap.size} GBIF markers gevonden`, '#64748b');
        for (const d of snap.docs) {
          await deleteDoc(doc(db, 'maps', year, zone, 'data', 'markers', d.id));
          total++;
        }
      }
    }
    logGbif(`✅ Klaar — ${total} GBIF markers verwijderd.`, '#0aa879');
  } catch(e) {
    logGbif('Fout bij verwijderen: ' + e.message, '#ef4444');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🗑️ Alle GBIF verwijderen'; }
  }
}

async function runGbifSync() {
  const dateStr = document.getElementById('gbif-date')?.value;
  const btn     = document.getElementById('gbif-sync-btn');
  if (!dateStr) { alert('Stel een datum in.'); return; }

  btn.disabled = true;
  btn.textContent = '\u23F3 Bezig\u2026';
  logGbif('Start GBIF query voor Vespa velutina vanaf ' + dateStr + '\u2026');

  const year = new Date().getFullYear().toString();
  let totalImported = 0, totalDuplicates = 0, totalOutOfZone = 0;

  try {
    const zoneNames = Object.keys(ZONE_WKT);
    for (let zi = 0; zi < zoneNames.length; zi++) {
      const zone = zoneNames[zi];
      const wkt  = ZONE_WKT[zone];
      logGbif('Zone ' + zone + ' opvragen bij GBIF\u2026', '#64748b');

      let offset = 0, pageObs = [], endOfRecords = false;
      let pageNum = 0;

      while (!endOfRecords) {
        pageNum++;
        const url = GBIF_API +
          '?taxonKey=' + GBIF_TAXON_KEY +
          '&geometry=' + encodeURIComponent(wkt) +
          '&eventDate=' + dateStr + ',' + new Date().toISOString().slice(0,10) +
          '&hasCoordinate=true' +
          '&hasGeospatialIssue=false' +
          '&limit=300&offset=' + offset;

        const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
        if (!resp.ok) {
          logGbif('GBIF fout ' + resp.status + ' voor zone ' + zone, '#ef4444');
          break;
        }
        const data = await resp.json();
        const results = data.results || [];
        pageObs = pageObs.concat(results);
        endOfRecords = data.endOfRecords !== false ? true : (results.length < 300);
        offset += results.length;
        if (pageNum > 10) { logGbif('Max paginas bereikt voor ' + zone, '#f59e0b'); break; }
      }

      if (!pageObs.length) {
        logGbif(zone + ': geen waarnemingen gevonden', '#94a3b8');
        continue;
      }
      logGbif(zone + ': ' + pageObs.length + ' waarneming(en) ontvangen');

      for (let oi = 0; oi < pageObs.length; oi++) {
        const o = pageObs[oi];
        const rawLat = o.decimalLatitude;
        const rawLng = o.decimalLongitude;
        if (!rawLat || !rawLng) continue;

        // Gebruik verbatimLatitude/Longitude als die meer decimalen heeft dan decimalLatitude
        // GBIF rondt decimalLatitude soms af bij ingest; verbatim bevat de originele waarde van waarneming.nl
        function parseDeg(v) { if(v==null) return null; const n=parseFloat(String(v).replace(',','.')); return isNaN(n)?null:n; }
        function decimals(v) { return (String(v).split('.')[1]||'').length; }
        const verbLat = parseDeg(o.verbatimLatitude);
        const verbLng = parseDeg(o.verbatimLongitude);
        const useLat = (verbLat != null && decimals(verbLat) > decimals(rawLat)) ? verbLat : rawLat;
        const useLng = (verbLng != null && decimals(verbLng) > decimals(rawLng)) ? verbLng : rawLng;

        // Detecteer nog steeds afgeronde gridcoördinaten (≤2 decimalen = onnauwkeurig, ~1km+)
        const latDecimals = decimals(useLat);
        const lngDecimals = decimals(useLng);
        const isGridSnapped = latDecimals <= 2 || lngDecimals <= 2;
        // Jitter alleen als echt grid-snapped (verbatim had ook geen betere waarde)
        const jitter = () => (Math.random() - 0.5) * 0.004;
        const lat = isGridSnapped ? useLat + jitter() : useLat;
        const lng = isGridSnapped ? useLng + jitter() : useLng;

        const gbifId   = 'gbif_' + o.gbifID;

        // Datum opbouwen
        const date = o.eventDate
          ? o.eventDate.slice(0, 10)
          : (o.year
            ? o.year + '-' + String(o.month || 1).padStart(2, '0') + '-' + String(o.day || 1).padStart(2, '0')
            : new Date().toISOString().slice(0, 10));

        // Jaar uit datum halen voor Firestore pad — waarneming hoort onder het jaar van observatie
        const obsYear = date.slice(0, 4);
        const base    = 'maps/' + obsYear + '/' + zone + '/data';

        // Waarnemer — GBIF geeft soms meerdere namen gescheiden door |
        const observer = o.recordedBy || o.identifiedBy || o.institutionCode || 'GBIF';

        // Locatie opbouwen
        const locParts = [o.locality, o.municipality, o.county, o.stateProvince].filter(Boolean);
        const locName  = locParts.join(', ');

        const aantal = o.individualCount || 1;

        // Gedragsinfo
        const behavior    = o.behavior || '';
        const lifestage   = o.lifeStage || '';
        const sex         = o.sex && o.sex !== 'UNKNOWN' ? o.sex : '';
        const established = o.establishmentMeans || '';

        // Validatie
        const taxonMatch  = o.taxonMatchType || '';
        const issues      = (o.issues || []).join(', ');
        const basisOfRec  = o.basisOfRecord || '';

        // Opmerking voor notitieveld (zichtbaar in popup)
        const noteParts = [];
        if (o.occurrenceRemarks) noteParts.push(o.occurrenceRemarks);
        if (locName) noteParts.push('\uD83D\uDCCD ' + locName);

        // Bepaal marker type: nest of hoornaar (imago)
        const remarksLower = (o.occurrenceRemarks || '').toLowerCase();
        const behaviorLower = behavior.toLowerCase();
        const isNest = remarksLower.includes('nest') || behaviorLower.includes('nest')
          || lifestage === 'WORKER' && remarksLower.includes('nest')
          || (o.occurrenceRemarks || '').toLowerCase().includes('nid')   // Frans
          || (o.occurrenceRemarks || '').toLowerCase().includes('colony');
        const markerType = isNest ? 'nest' : 'hoornaar';

        // Duplicaat check
        const existing = await getDocs(query(collection(db, base, 'markers'), where('externalId', '==', gbifId)));
        if (!existing.empty) { totalDuplicates++; continue; }

        await setDoc(doc(db, base, 'markers', gbifId), {
          ..._importStamp(),
          id: gbifId, type: markerType,
          lat, lng, date,
          by: observer,
          aantal,
          note: noteParts.join('\n'),
          externalId: gbifId,
          source: 'GBIF',
          // Extra GBIF metadata — zichtbaar in detailweergave
          gbifKey:       String(o.gbifID || ''),
          gbifDataset:   o.datasetName || o.collectionCode || '',
          gbifLocality:  locName,
          gbifBehavior:  behavior,
          gbifLifestage: lifestage,
          gbifSex:       sex,
          gbifEstablishment: established,
          gbifBasis:     basisOfRec,
          gbifIssues:    issues,
          gbifUrl:       o.occurrenceID || ('https://www.gbif.org/occurrence/' + o.gbifID),
          gbifCoordPrec: o.coordinatePrecision != null ? String(o.coordinatePrecision) : '',
          gbifCoordUncertainty: o.coordinateUncertaintyInMeters != null ? String(o.coordinateUncertaintyInMeters) : '',
          gbifCoordJittered: isGridSnapped,
          gbifCountry:   o.country || '',
        });
        totalImported++;
        const coordNote = isGridSnapped
          ? ` ⚠️ grid±${o.coordinateUncertaintyInMeters||'?'}m (gespreide coördinaat)`
          : (verbLat && decimals(verbLat) > decimals(rawLat) ? ' 📍 verbatim coördinaat' : '');
        logGbif('\u2705 ' + date + ' | ' + (markerType==='nest'?'🪹 Nest':'🐝 Imago') + ' | ' + observer + ' | ' + zone + (locName ? ' | ' + locName : '') + coordNote, '#0aa879');
      }
    }

    localStorage.setItem('gbif_last_sync', new Date().toISOString());
    logGbif('\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500', '#e2e8f0');
    logGbif(
      'Klaar! ' + totalImported + ' ge\xEFmporteerd, ' +
      totalDuplicates + ' duplicaten overgeslagen.',
      totalImported > 0 ? '#0aa879' : '#f59e0b'
    );

  } catch (e) {
    logGbif('Fout: ' + e.message, '#ef4444');
    console.error('[gbif]', e);
  } finally {
    btn.disabled = false;
    btn.textContent = '\u25BA Synchroniseren';
  }
}

// ======================= Welkomst-email via EmailJS =======================
async function sendWelcomeEmail(email, displayName, role, zones) {
  if (!email) return;

  // EmailJS laden via CDN als het nog niet geladen is
  if (!window.emailjs) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      // Fix 295: vaste versie + SRI-hash
      script.src = 'https://cdn.jsdelivr.net/npm/@emailjs/browser@4.4.1/dist/email.min.js';
      script.integrity = 'sha384-SALc35EccAf6RzGw4iNsyj7kTPr33K7RoGzYu+7heZhT8s0GZouafRiCg1qy44AS';
      script.crossOrigin = 'anonymous';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    window.emailjs.init(EMAILJS_PUBLIC_KEY);
  }

  const roleLabels = { volunteer: 'Vrijwilliger', coordinator: 'Deelgebied-coördinator', manager: 'Gebiedsbeheerder', admin: 'Admin' }; // Fix 302
  const roleLabel  = roleLabels[role] || role;
  const name       = displayName || email;
  const zonesText  = zones.length
    ? zones.map(z => z.replace('Hoornaar_', '')).join(', ')
    : '(nog geen gebied toegewezen)';

  try {
    await window.emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
      to_email:    email,
      to_name:     name,
      user_role:   roleLabel,
      user_zones:  zonesText,
    });
    console.log('[admin] welkomstmail verstuurd');
  } catch (e) {
    console.error('[admin] welkomstmail mislukt:', e);
    alert('Let op: welkomstmail kon niet worden verstuurd.\n' + (e?.text || e?.message || e));
  }
}

// ======================= Naam bewerken =======================
window.adminEditName = async (uid, currentName) => {
  const newName = prompt('Weergavenaam:', currentName);
  if (newName === null) return;
  try {
    await setDoc(doc(db, 'roles', uid), { displayName: newName.trim() }, { merge: true });
  } catch (e) {
    alert(`Naam opslaan mislukt: ${e.message}`);
  }
};

// ======================= Rol wijzigen (al geaccepteerde gebruiker) =======================
window.adminSetRole = async (uid, newRole) => {
  try {
    await setDoc(doc(db, 'roles', uid), { role: newRole }, { merge: true });
  } catch (e) {
    alert(`Rol instellen mislukt: ${e.message}`);
  }
};

// Fix 209: eenvoudige modus (wizard) standaard aan/uit zetten voor een gebruiker
window.adminSetSimpleMode = async (uid, on) => {
  try {
    await setDoc(doc(db, 'roles', uid), { simpleMode: !!on }, { merge: true });
  } catch (e) {
    alert(`Eenvoudige modus instellen mislukt: ${e.message}`);
  }
};

// ======================= Verwijderen =======================
window.adminRejectUser = async (uid, name) => {
  if (!confirm(`Gebruiker "${name}" weigeren en verwijderen?`)) return;
  // Fix 286: Auth-account verwijderen via Cloud Function lukt niet altijd (functie niet
  // bereikbaar → CORS-fout). De aanvraag zelf moet daar niet van afhangen: roles-doc en
  // aanvraaggegevens worden hoe dan ook gewist.
  let authDeleted = true;
  try {
    const deleteAuthUser = httpsCallable(functions, 'deleteAuthUser');
    await deleteAuthUser({ uid });
  } catch (e) {
    authDeleted = false;
    console.warn('[admin] deleteAuthUser mislukt', e);
  }
  try {
    await deleteDoc(doc(db, 'roles', uid));
    try { await deleteDoc(doc(db, 'accessRequests', uid)); } catch {}  // Fix 285
    try { await deleteDoc(doc(db, 'userPrivate', uid)); } catch {}     // Fix 311
  } catch (e) {
    alert(`Weigeren mislukt: ${e.message}`);
    return;
  }
  if (!authDeleted) {
    alert('De aanvraag is geweigerd en de gegevens zijn gewist, maar het inlogaccount zelf kon niet worden verwijderd (Cloud Function "deleteAuthUser" is niet bereikbaar). Verwijder het account eventueel handmatig in Firebase Console → Authentication.');
  }
};

window.adminDeleteUser = async (uid, name) => {
  if (uid === _adminUid) { alert('Je kunt jezelf niet verwijderen.'); return; }
  if (!confirm(`Gebruiker "${name}" definitief verwijderen?\nDit verwijdert hun account volledig.`)) return;
  try {
    const deleteAuthUser = httpsCallable(functions, 'deleteAuthUser');
    await deleteAuthUser({ uid });
    await deleteDoc(doc(db, 'roles', uid));
    try { await deleteDoc(doc(db, 'userPrivate', uid)); } catch {} // Fix 311
  } catch (e) {
    alert(`Verwijderen mislukt: ${e.message}`);
  }
};

window.adminProcessDeletion = async (uid, name) => {
  const choice = confirm(
    `Verwijderverzoek van "${name}" verwerken.\n\n` +
    `• Klik OK om het account te verwijderen\n` +
    `• Klik Annuleren om het verzoek te annuleren (account blijft)\n\n` +
    `Let op: kaartdata (iconen, polygonen) blijft bewaard.`
  );
  if (choice) {
    // Account verwijderen — zelfde als adminDeleteUser maar zonder dubbele bevestiging
    try {
      try {
        const deleteAuthUser = httpsCallable(functions, 'deleteAuthUser');
        await deleteAuthUser({ uid });
      } catch(e) {
        // Auth verwijdering kan falen als Firebase Functions niet beschikbaar is — roles doc altijd verwijderen
        console.warn('[admin] Auth verwijdering mislukt, roles doc wordt wel verwijderd:', e.message);
      }
      await deleteDoc(doc(db, 'roles', uid));
      try { await deleteDoc(doc(db, 'userPrivate', uid)); } catch {} // Fix 311
      alert(`Account van "${name}" is verwijderd. Kaartdata blijft bewaard.`);
    } catch(e) {
      alert(`Verwijderen mislukt: ${e.message}`);
    }
  } else {
    // Verzoek annuleren — deletionRequested vlag verwijderen
    if (confirm(`Verwijderverzoek van "${name}" annuleren? Het account blijft actief.`)) {
      await setDoc(doc(db, 'roles', uid), { deletionRequested: false, deletionRequestedAt: null }, { merge: true });
      alert(`Verwijderverzoek geannuleerd. Account blijft actief.`);
    }
  }
};

// ======================= Zones =======================
window.adminAddZone = async (uid, zoneArg) => {
  const sel = document.getElementById(`zadd-${uid}`);
  if (!sel && !zoneArg) return;
  const zone = zoneArg || sel.value; // Fix 313: ook direct aan te roepen met een gebied
  try {
    // Controleer of dit gebied al aan een andere manager is toegewezen
    const thisSnap = await getDoc(doc(db, 'roles', uid));
    const thisRole = thisSnap.data()?.role || '';

    if (thisRole === 'manager') {
      // Zoek alle andere managers met dit gebied
      const allSnap = await getDocs(collection(db, 'roles'));
      const conflictManagers = [];
      allSnap.forEach(d => {
        if (d.id === uid) return; // skip zichzelf
        const data = d.data();
        if (data.role === 'manager' && Array.isArray(data.zones) && data.zones.includes(zone)) {
          conflictManagers.push(data.displayName || data.email || d.id);
        }
      });
      if (conflictManagers.length > 0) {
        const namen = conflictManagers.join(', ');
        const doorgaan = confirm(
          `⚠️ Gebied "${zone.replace('Hoornaar_','')}" is al toegewezen aan: ${namen}.

` +
          `Bij doorgaan wordt dit gebied bij hen verwijderd en alleen aan deze gebiedsbeheerder toegewezen.

Doorgaan?`
        );
        if (!doorgaan) return;
        // Verwijder zone bij conflicterende managers
        for (const d of allSnap.docs) {
          if (d.id === uid) continue;
          const data = d.data();
          if (data.role === 'manager' && Array.isArray(data.zones) && data.zones.includes(zone)) {
            const newZones = data.zones.filter(z => z !== zone);
            await setDoc(doc(db, 'roles', d.id), { zones: newZones }, { merge: true });
          }
        }
      }
    }

    // Zone toevoegen aan de huidige gebruiker
    const zones = Array.isArray(thisSnap.data()?.zones) ? thisSnap.data().zones : [];
    if (!zones.includes(zone))
      await setDoc(doc(db, 'roles', uid), { zones: [...zones, zone] }, { merge: true });
  } catch (e) {
    alert(`Gebied toevoegen mislukt: ${e.message}`);
  }
};

// Fix 306: staf zoekt een vrijwilliger op e-mailadres om aan zijn gebied toe te voegen
window.adminFindVolunteer = async () => {
  const inp = document.getElementById('adm-find-email');
  const say = (t) => { const m = document.getElementById('adm-find-msg'); if (m) m.textContent = t; };
  const email = (inp?.value || '').trim().toLowerCase();
  if (!email) { say('Vul een e-mailadres in.'); return; }
  const h = await _emailHash(email); // Fix 311: zoeken via hash, adressen zelf zijn afgeschermd
  const u = (_lastUsers || []).find(x => x.emailHash === h || (x.email || '').toLowerCase() === email);
  if (!u) { say('Geen gebruiker met dit e-mailadres. Laat de persoon zich eerst registreren in de app.'); return; }
  if (!u.role || u.role === 'pending') { say('Deze persoon wacht nog op acceptatie — zie de aanmeldingen in de lijst.'); return; }
  const ok = _adminRole === 'manager' ? ['volunteer', 'coordinator'] : ['volunteer'];
  if (!ok.includes(u.role)) { say('Deze persoon heeft een andere rol; dat regelt de admin.'); return; }
  _foundVolunteers.add(u.uid);
  renderTable((_lastUsers || []).map(x => ({ ...x, requestInfo: _requests[x.uid] })));
  say(`Gevonden: ${u.displayName || email}. Kies hieronder een gebied en klik op "+ Gebied".`);
};

// Fix 311: e-mailadressen uit roles verplaatsen naar userPrivate (alleen admin, eenmalig)
window.adminMigrateEmails = async () => {
  const legacy = (_lastUsers || []).filter(u => u.email);
  if (!legacy.length) return;
  if (!confirm(`E-mailadressen van ${legacy.length} gebruiker(s) afschermen?\n\nZe worden verplaatst naar een afgeschermd deel dat alleen de gebruiker zelf, de admin en de staf van zijn gebied kunnen lezen.`)) return;
  let ok = 0;
  for (const u of legacy) {
    try {
      await setDoc(doc(db, 'userPrivate', u.uid), { email: u.email }, { merge: true });
      await setDoc(doc(db, 'roles', u.uid), { email: deleteField(), emailHash: await _emailHash(u.email) }, { merge: true });
      ok++;
    } catch { /* volgende */ }
  }
  alert(`${ok} van ${legacy.length} afgeschermd.`);
};

window.adminRemoveZone = async (uid, zone) => {
  try {
    const snap  = await getDoc(doc(db, 'roles', uid));
    const zones = (snap.data()?.zones || []).filter(z => z !== zone);
    await setDoc(doc(db, 'roles', uid), { zones }, { merge: true });
  } catch (e) {
    alert(`Gebied verwijderen mislukt: ${e.message}`);
  }
};

// ======================= Overzicht tab =======================
// Fix 102: overzicht rapport vanuit app-core weergeven in beheer scherm
let _overzichtLoaded = false;

// ======================= Fix 312: niet-gekoppelde foto's opruimen (admin) =======================
function _pathFromPhoto(d) {
  if (d.photoPath) return String(d.photoPath);
  const u = String(d.photoUrl || '');
  const m = u.match(/\/o\/([^?]+)/);
  try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; }
}
async function _scanOrphanPhotos() {
  const out = document.getElementById('photo-scan-result');
  const btn = document.getElementById('photo-scan');
  const say = (t) => { if (out) out.textContent = t; };
  if (_adminRole !== 'admin') return;
  btn.disabled = true; say('Bezig met tellen…');
  try {
    const { listActionPhotos, deleteActionPhoto } = await import('./firebase.js');
    const files = await listActionPhotos();
    // alle gebruikte foto's verzamelen: meldingen en zichtlijnen, alle jaren en gebieden
    const used = new Set();
    const curY = new Date().getFullYear();
    const zones = [...new Set(KNOWN_ZONES.flatMap(z => [z, 'Hoornaar_' + _zNorm(z), _zNorm(z)]))];
    for (let y = 2020; y <= curY + 1; y++) {
      for (const z of zones) {
        for (const col of ['markers', 'lines']) {
          try {
            const snap = await getDocs(collection(db, 'maps', String(y), z, 'data', col));
            snap.forEach(d => { const p = _pathFromPhoto(d.data()); if (p) used.add(p); });
          } catch { /* geen data of geen toegang */ }
        }
      }
    }
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const orphans = files.filter(f => !used.has(f.path) && f.created && f.created < dayAgo);
    const mb = (orphans.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(1);
    out.replaceChildren();
    const p = document.createElement('div');
    p.textContent = `${files.length} foto's in de opslag, ${used.size} in gebruik. Niet meer gekoppeld: ${orphans.length} (${mb} MB).`;
    out.appendChild(p);
    if (orphans.length) {
      const del = document.createElement('button');
      del.textContent = `🗑️ ${orphans.length} foto's verwijderen`;
      del.style.cssText = 'margin-top:8px;padding:6px 12px;border-radius:6px;border:1px solid #dc2626;background:#fff;color:#dc2626;font-size:12px;cursor:pointer';
      del.addEventListener('click', async () => {
        if (!confirm(`${orphans.length} niet-gekoppelde foto's (${mb} MB) definitief verwijderen?\n\nDit kan niet ongedaan worden gemaakt.`)) return;
        del.disabled = true;
        let n = 0;
        for (const f of orphans) { try { await deleteActionPhoto(f.path); n++; del.textContent = `Bezig… ${n}/${orphans.length}`; } catch {} }
        say(`${n} van ${orphans.length} foto's verwijderd.`);
      });
      out.appendChild(del);
    }
  } catch (e) {
    say('Controleren mislukt. Zijn de nieuwe opslagregels al geplakt?');
  } finally { btn.disabled = false; }
}

// ======================= Fix 315: oude gebiedsnamen (Hoornaar_X) omzetten (admin) =======================
const _LEGACY = /^Hoornaar_/;
const _MAP_COLS = ['markers', 'lines', 'sectors', 'polygons', 'searchcircles', 'comments'];
async function _scanLegacyZones() {
  const out = document.getElementById('legacy-scan-result');
  const btn = document.getElementById('legacy-scan');
  const say = (t) => { if (out) out.textContent = t; };
  if (_adminRole !== 'admin') return;
  btn.disabled = true; say('Bezig met zoeken…');
  try {
    const roles = (await getDocs(collection(db, 'roles'))).docs
      .filter(d => (d.data().zones || []).some(z => _LEGACY.test(z)) || _LEGACY.test(d.data().requestedZone || ''));
    const curY = new Date().getFullYear();
    const shorts = [...new Set(KNOWN_ZONES.map(_zNorm))];
    const docsOld = []; // { from, to, data }
    for (let y = 2020; y <= curY + 1; y++) for (const z of shorts) for (const col of _MAP_COLS) {
      try {
        const snap = await getDocs(collection(db, 'maps', String(y), 'Hoornaar_' + z, 'data', col));
        snap.forEach(d => docsOld.push({ from: d.ref, to: doc(db, 'maps', String(y), z, 'data', col, d.id), data: d.data(), z }));
      } catch { /* geen toegang of leeg */ }
    }
    out.replaceChildren();
    out.appendChild(document.createTextNode(`Gebruikers met een oude naam: ${roles.length}. Kaartgegevens onder een oud pad: ${docsOld.length}.`));
    if (!roles.length && !docsOld.length) {
      out.appendChild(document.createElement('br'));
      out.appendChild(document.createTextNode('✅ Niets meer om te zetten. Je kunt de nieuwe beveiligingsregels (zonder oude namen) plakken.'));
      return;
    }
    const go = document.createElement('button');
    go.textContent = 'Omzetten';
    go.style.cssText = 'display:block;margin-top:8px;padding:6px 12px;border-radius:6px;border:0;background:#0aa879;color:#fff;font-size:12px;font-weight:600;cursor:pointer';
    go.addEventListener('click', async () => {
      if (!confirm(`${roles.length} gebruiker(s) en ${docsOld.length} kaart-item(s) omzetten naar de korte gebiedsnamen?`)) return;
      go.disabled = true;
      let r = 0, m = 0, fail = 0;
      for (const d of roles) {
        try {
          const x = d.data();
          const zones = [...new Set((x.zones || []).map(_zNorm))];
          const upd = { zones };
          if (_LEGACY.test(x.requestedZone || '')) upd.requestedZone = _zNorm(x.requestedZone);
          await setDoc(doc(db, 'roles', d.id), upd, { merge: true }); r++;
        } catch { fail++; }
      }
      for (const it of docsOld) {
        try {
          const data = { ...it.data };
          if (_LEGACY.test(data.zoneId || '')) data.zoneId = it.z;
          await setDoc(it.to, data, { merge: true }); // eerst kopie op het nieuwe pad …
          await deleteDoc(it.from);                    // … dan pas het oude weg
          m++;
        } catch { fail++; }
        go.textContent = `Bezig… ${m}/${docsOld.length}`;
      }
      say(`Omgezet: ${r} gebruiker(s), ${m} kaart-item(s).${fail ? ` Mislukt: ${fail}.` : ''} Klik nogmaals op Controleren.`);
    });
    out.appendChild(go);
  } catch { say('Controleren mislukt.'); }
  finally { btn.disabled = false; }
}

// ======================= Fix 316: hasLines op lokpotten goedzetten (admin) =======================
async function _scanPotFlags() {
  const out = document.getElementById('pot-scan-result');
  const btn = document.getElementById('pot-scan');
  const say = (t) => { if (out) out.textContent = t; };
  if (_adminRole !== 'admin') return;
  btn.disabled = true; say('Bezig met zoeken…');
  try {
    const curY = new Date().getFullYear();
    const zones = [...new Set(KNOWN_ZONES.map(_zNorm))];
    const fixes = []; // { ref, want, label }
    for (let y = 2020; y <= curY + 1; y++) for (const z of zones) {
      let pots, lines;
      try {
        pots = (await getDocs(collection(db, 'maps', String(y), z, 'data', 'markers'))).docs.filter(d => d.data().type === 'lokpot');
        if (!pots.length) continue;
        lines = (await getDocs(collection(db, 'maps', String(y), z, 'data', 'lines'))).docs.map(d => d.data());
      } catch { continue; }
      for (const p of pots) {
        const pd = p.data();
        const has = lines.some(l => l.potMarkerId === p.id || (pd.potId && l.potId === pd.potId));
        if ((pd.hasLines === true) !== has) fixes.push({ ref: p.ref, want: has, label: `${z} ${y}` });
      }
    }
    const on = fixes.filter(f => f.want).length, off = fixes.length - on;
    out.replaceChildren();
    out.appendChild(document.createTextNode(fixes.length
      ? `Te corrigeren: ${on} lokpot(ten) met zichtlijnen zonder vlag, ${off} lokpot(ten) met vlag maar zonder zichtlijnen.`
      : '✅ Alle lokpotten kloppen.'));
    if (!fixes.length) return;
    const go = document.createElement('button');
    go.textContent = 'Bijwerken';
    go.style.cssText = 'display:block;margin-top:8px;padding:6px 12px;border-radius:6px;border:0;background:#0aa879;color:#fff;font-size:12px;font-weight:600;cursor:pointer';
    go.addEventListener('click', async () => {
      if (!confirm(`${fixes.length} lokpot(ten) bijwerken?`)) return;
      go.disabled = true; let n = 0;
      for (const f of fixes) { try { await setDoc(f.ref, { hasLines: f.want }, { merge: true }); n++; } catch {} }
      say(`${n} van ${fixes.length} lokpotten bijgewerkt.`);
    });
    out.appendChild(go);
  } catch { say('Controleren mislukt.'); }
  finally { btn.disabled = false; }
}

// Fix 329: vlaggetjes, vrijwilliger-pins en zoekcirkels van vóór de opsporingsacties horen bij
// geen enkele actie en zijn nergens meer zichtbaar. Deze knop ruimt ze in één keer op.
async function _scanLooseSignals() {
  const out = document.getElementById('sig-scan-result');
  const btn = document.getElementById('sig-scan');
  const say = (t) => { if (out) out.textContent = t; };
  if (_adminRole !== 'admin') return;
  btn.disabled = true; say('Bezig met zoeken…');
  try {
    const curY = new Date().getFullYear();
    const zones = [...new Set(KNOWN_ZONES.map(_zNorm))];
    const refs = [];
    for (let y = 2020; y <= curY + 1; y++) for (const z of zones) {
      try {
        (await getDocs(collection(db, 'maps', String(y), z, 'data', 'markers'))).docs
          .filter(d => ['vlag', 'vpin'].includes(d.data().type) && !d.data().actieId).forEach(d => refs.push(d.ref));
        (await getDocs(collection(db, 'maps', String(y), z, 'data', 'searchcircles'))).docs
          .filter(d => !d.data().actieId).forEach(d => refs.push(d.ref));
      } catch {}
    }
    out.replaceChildren();
    out.appendChild(document.createTextNode(refs.length
      ? `${refs.length} vlaggetje(s), pin(s) of zoekcirkel(s) horen bij geen enkele opsporing.`
      : '✅ Geen losse signalen gevonden.'));
    if (!refs.length) return;
    const go = document.createElement('button');
    go.textContent = 'Verwijderen';
    go.style.cssText = 'display:block;margin-top:8px;padding:6px 12px;border-radius:6px;border:0;background:#dc2626;color:#fff;font-size:12px;font-weight:600;cursor:pointer';
    go.addEventListener('click', async () => {
      if (!confirm(`${refs.length} losse signalen definitief verwijderen?`)) return;
      go.disabled = true; let n = 0;
      for (const r of refs) { try { await deleteDoc(r); n++; } catch {} }
      say(`${n} van ${refs.length} verwijderd.`);
    });
    out.appendChild(go);
  } catch { say('Controleren mislukt.'); }
  finally { btn.disabled = false; }
}

// Fix 353: losse 'Nest geruimd'-meldingen (van vóór Fix 353) samenvoegen met het nest ernaast.
// Het nest wordt 'nest geruimd' met de gegevens van de ruiming; de losse melding verdwijnt.
const NEST_PAIR_M = 50;
function _distM(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Fix 374: oud veld 'sender' (zenderactie bij de lokpot, sinds Fix 362 vervallen) uit alle meldingen wissen
async function _cleanSenderField() {
  const out = document.getElementById('sender-clean-result'), btn = document.getElementById('sender-clean');
  if (_adminRole !== 'admin' || !out || !btn) return;
  const say = (t) => out.replaceChildren(document.createTextNode(t));
  btn.disabled = true; say('Bezig met zoeken…');
  try {
    const curY = new Date().getFullYear();
    const zones = [...new Set(KNOWN_ZONES.map(_zNorm))];
    const hits = [];
    for (let y = 2020; y <= curY + 1; y++) for (const z of zones) {
      let docs = [];
      try { docs = (await getDocs(collection(db, 'maps', String(y), z, 'data', 'markers'))).docs; } catch { continue; }
      docs.forEach(d => { if ('sender' in d.data()) hits.push(d); });
    }
    if (!hits.length) { say('✅ Er staat nergens meer een oud veld zenderactie.'); return; }
    if (!confirm(hits.length + ' melding(en) hebben nog het oude veld zenderactie. Wissen?')) { say(hits.length + ' gevonden, niet gewist.'); return; }
    let k = 0;
    for (const d of hits) { try { await setDoc(d.ref, { sender: deleteField() }, { merge: true }); k++; } catch {} }
    say('✅ ' + k + ' van ' + hits.length + ' opgeruimd.');
  } catch { say('Opruimen mislukt.'); }
  finally { btn.disabled = false; }
}

async function _scanNestPairs() {
  const out = document.getElementById('nest-scan-result');
  const btn = document.getElementById('nest-scan');
  if (_adminRole !== 'admin' || !out || !btn) return;
  const say = (t) => { out.replaceChildren(document.createTextNode(t)); };
  btn.disabled = true; say('Bezig met zoeken…');
  try {
    const curY = new Date().getFullYear();
    const zones = [...new Set(KNOWN_ZONES.map(_zNorm))];
    const pairs = [];
    for (let y = 2020; y <= curY + 1; y++) for (const z of zones) {
      let docs = [];
      try { docs = (await getDocs(collection(db, 'maps', String(y), z, 'data', 'markers'))).docs; } catch { continue; }
      const ok = (d) => Number.isFinite(d.data().lat) && Number.isFinite(d.data().lng);
      const nests = docs.filter(d => d.data().type === 'nest' && ok(d));
      const loose = docs.filter(d => d.data().type === 'nest_geruimd' && !d.data().ruimDate && ok(d));
      const used = new Set();
      for (const g of loose) {
        let best = null, bd = Infinity;
        for (const n of nests) { if (used.has(n.id)) continue; const dd = _distM(n.data(), g.data()); if (dd < bd) { bd = dd; best = n; } }
        if (best && bd <= NEST_PAIR_M) { used.add(best.id); pairs.push({ y, z, nest: best, ger: g, dist: Math.round(bd) }); }
      }
    }
    out.replaceChildren();
    if (!pairs.length) { say('✅ Geen losse geruimd-meldingen naast een nest gevonden.'); return; }
    out.appendChild(_el('div', 'margin-bottom:6px', `${pairs.length} paar gevonden (nest en losse geruimd-melding binnen ${NEST_PAIR_M} m):`));
    const merge = async (p) => {
      const n = p.nest.data(), g = p.ger.data();
      const f = { type: 'nest_geruimd', ruimDate: g.date || n.date || new Date().toISOString().slice(0, 10), ruimBy: g.by || '',
        ruimer: g.ruimer || '', methode: g.methode || '', succes: g.succes === 'nee' ? 'nee' : 'ja' };
      if (g.note && g.note !== n.note) f.note = (n.note ? n.note + '\n' : '') + 'Ruiming: ' + g.note;
      if (!n.photoUrl && g.photoUrl) { f.photoUrl = g.photoUrl; f.photoPath = g.photoPath || null; }
      await setDoc(p.nest.ref, f, { merge: true });
      await deleteDoc(p.ger.ref);
    };
    const list = _el('div', 'display:flex;flex-direction:column;gap:4px');
    pairs.forEach(p => {
      const n = p.nest.data(), g = p.ger.data();
      const r = _el('div', 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 0;border-top:1px solid #e2e8f0');
      r.appendChild(_el('span', 'flex:1;min-width:180px', `${p.z} ${p.y} · gevonden ${n.date || '?'}${n.by ? ' (' + n.by + ')' : ''} · geruimd ${g.date || '?'} · ${p.dist} m`));
      const b = _btn('Samenvoegen', 'padding:4px 10px;border-radius:6px;border:0;background:#1a7a40;color:#fff;font-size:12px;cursor:pointer', async () => {
        b.disabled = true;
        try { await merge(p); b.textContent = '✓ Samengevoegd'; p.done = true; } catch { b.disabled = false; alert('Samenvoegen mislukt.'); }
      });
      r.appendChild(b); list.appendChild(r);
    });
    out.appendChild(list);
    const all = _btn('Alles samenvoegen', 'display:block;margin-top:8px;padding:6px 12px;border-radius:6px;border:0;background:#1a7a40;color:#fff;font-size:12px;font-weight:600;cursor:pointer', async () => {
      const todo = pairs.filter(p => !p.done);
      if (!confirm(`${todo.length} paar samenvoegen? De losse geruimd-meldingen worden verwijderd.`)) return;
      all.disabled = true; let k = 0;
      for (const p of todo) { try { await merge(p); p.done = true; k++; } catch {} }
      say(`${k} van ${todo.length} samengevoegd.`);
    });
    out.appendChild(all);
  } catch { say('Controleren mislukt.'); }
  finally { btn.disabled = false; }
}

function openOverzichtTab() {
  const body = document.getElementById('admin-body');
  if (!body) return;

  const curY = new Date().getFullYear();
  const yearOpts = Array.from({length: curY - 2019}, (_, i) => curY - i)
    .map(y => `<option value="${y}"${y===curY?' selected':''}>${y}</option>`).join('');

  const isAdmin = _adminRole === 'admin';

  body.innerHTML = `
    <div style="padding:12px">
      <div style="margin-bottom:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <select id="rpt-year" style="padding:5px 8px;border-radius:5px;border:1px solid #cbd5e1;font-size:12px;cursor:pointer">${yearOpts}</select>
        <button class="adm-rpt-btn active" data-days="today" style="padding:5px 10px;border-radius:5px;border:1px solid #cbd5e1;background:#0aa879;color:#fff;font-size:12px;cursor:pointer">Vandaag</button>
        <button class="adm-rpt-btn" data-days="7"   style="padding:5px 10px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;font-size:12px;cursor:pointer">Week</button>
        <button class="adm-rpt-btn" data-days="14"  style="padding:5px 10px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;font-size:12px;cursor:pointer">2 weken</button>
        <button class="adm-rpt-btn" data-days="30"  style="padding:5px 10px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;font-size:12px;cursor:pointer">Maand</button>
        <button class="adm-rpt-btn" data-days="365" style="padding:5px 10px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;font-size:12px;cursor:pointer">Jaar</button>
        <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:#475569;margin-left:4px;cursor:pointer">
          <input type="checkbox" id="rpt-exclude-gbif"/> GBIF uitsluiten
        </label>
      </div>
      ${isAdmin ? `
      <div style="margin-bottom:10px;padding:8px 10px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span style="font-size:12px;color:#92400e">🧪 Testdata van het demo-account telt al niet mee hierboven, maar staat nog wel op de kaart.</span>
        <button id="rpt-wipe-demo" style="padding:5px 10px;border-radius:5px;border:1px solid #dc2626;background:#fff;color:#dc2626;font-size:12px;cursor:pointer">🗑️ Wis demo-data (jaar ${curY})</button>
      </div>` : ''}
      <div id="report-content-modal" style="font-size:12px">
        <span style="color:#94a3b8">Laden...</span>
      </div>
      ${(isAdmin || _adminRole === 'manager') ? `      <div style="margin-top:14px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🗂️ Deelgebieden: backup en import</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Backup downloaden, een backup terugzetten of de CBS-wijken/buurten van de gemeente inladen (gebied en jaar van de kaart).</div>
        <button id="poly-io" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Openen</button>
      </div>
      ` : ''}
      ${isAdmin ? `
      <div style="margin-top:14px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🧹 Opslag opruimen</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Foto's die bij geen enkele melding of zichtlijn meer horen (bijv. vervangen foto's). Foto's van de laatste 24 uur blijven altijd staan.</div>
        <button id="photo-scan" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren</button>
        <div id="photo-scan-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>
      <div style="margin-top:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🧭 Oude gebiedsnamen omzetten</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Zet namen als 'Hoornaar_Zeist' om naar 'Zeist' (bij gebruikers en kaartgegevens). Daarna kunnen de oude namen uit de beveiligingsregels.</div>
        <button id="legacy-scan" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren</button>
        <div id="legacy-scan-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>
      <div style="margin-top:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🍯 Lokpotten met zichtlijnen bijwerken</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Oude lokpotten weten soms niet dat er zichtlijnen aan hangen. Daardoor kunnen ze nog verplaatst worden. Dit zet het goed.</div>
        <button id="pot-scan" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren</button>
        <div id="pot-scan-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>
      <div style="margin-top:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🚩 Losse opsporingssignalen opruimen</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Vlaggetjes, pins en zoekcirkels van vóór de opsporingsacties horen bij geen enkele opsporing en zijn nergens meer zichtbaar.</div>
        <button id="sig-scan" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren</button>
        <div id="sig-scan-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>
      <div style="margin-top:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">🪹 Nest en nest geruimd samenvoegen</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Oude losse 'Nest geruimd'-meldingen naast een nest worden één melding: het nest krijgt de gegevens van de ruiming.</div>
        <button id="nest-scan" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren</button>
        <div id="nest-scan-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>
      <div style="margin-top:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">
        <div style="font-size:13px;font-weight:600;color:#1e293b;margin-bottom:4px">📡 Oud veld zenderactie opruimen</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:8px">Zenderactie staat sinds Fix 362 op de zichtlijn. Dit wist het oude veld bij lokpotten.</div>
        <button id="sender-clean" style="padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-size:12px;cursor:pointer">Controleren en wissen</button>
        <div id="sender-clean-result" style="font-size:12px;margin-top:8px;color:#334155"></div>
      </div>` : ''}
    </div>`;
  body.querySelector('#photo-scan')?.addEventListener('click', _scanOrphanPhotos); // Fix 312
  body.querySelector('#legacy-scan')?.addEventListener('click', _scanLegacyZones); // Fix 315
  body.querySelector('#pot-scan')?.addEventListener('click', _scanPotFlags); // Fix 316
  body.querySelector('#sig-scan')?.addEventListener('click', _scanLooseSignals); // Fix 329
  body.querySelector('#nest-scan')?.addEventListener('click', _scanNestPairs); // Fix 353
  body.querySelector('#sender-clean')?.addEventListener('click', _cleanSenderField); // Fix 374
  body.querySelector('#poly-io')?.addEventListener('click', () => { closeAdminOverlay(); window.__hzPolyIO?.(); }); // Fix 378
  if (_beheerNieuw()) _appendAccountLinks(body); // Fix 313

  body.querySelectorAll('.adm-rpt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      body.querySelectorAll('.adm-rpt-btn').forEach(b => {
        b.style.background = '#fff'; b.style.color = '#1e293b';
      });
      btn.style.background = '#0aa879'; btn.style.color = '#fff';
      const d = btn.dataset.days; _triggerReportLoad(d === 'today' ? 'today' : parseInt(d, 10));
    });
  });

  body.querySelector('#rpt-year')?.addEventListener('change', () => {
    const activeBtn = body.querySelector('.adm-rpt-btn[style*="#0aa879"]') || body.querySelector('.adm-rpt-btn');
    if (activeBtn) { const d = activeBtn.dataset.days; _triggerReportLoad(d === 'today' ? 'today' : parseInt(d, 10)); }
  });

  body.querySelector('#rpt-exclude-gbif')?.addEventListener('change', () => {
    const activeBtn = body.querySelector('.adm-rpt-btn[style*="#0aa879"]') || body.querySelector('.adm-rpt-btn');
    if (activeBtn) {
      const d = activeBtn.dataset.days;
      _triggerReportLoad(d === 'today' ? 'today' : parseInt(d, 10));
    }
  });

  body.querySelector('#rpt-wipe-demo')?.addEventListener('click', () => _wipeDemoData(curY));

  _triggerReportLoad('today');
}

// Fix 221: alle demo-account-data (demo:true) voor een jaar verwijderen, over alle
// gebieden heen. Alleen zichtbaar/uitvoerbaar voor admins.
async function _wipeDemoData(year) {
  if (!confirm(`Alle demo-data uit ${year} verwijderen (alle gebieden)? Dit kan niet ongedaan gemaakt worden.`)) return;
  const btn = document.getElementById('rpt-wipe-demo');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Bezig...'; }
  try {
    const zonesSnap = await getDoc(doc(db, 'config', 'zones'));
    const zones = zonesSnap.exists() ? (zonesSnap.data().zones || []).map(z => z.key || z) : [];
    let removed = 0;
    for (const zone of zones) {
      const base = 'maps/' + year + '/' + zone + '/data';
      for (const col of ['markers', 'lines', 'sectors', 'polygons']) {
        const q = query(collection(db, base, col), where('demo', '==', true));
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          await deleteDoc(doc(db, base, col, d.id));
          removed++;
        }
      }
    }
    alert(`Klaar — ${removed} demo-item(s) verwijderd uit ${year}.`);
  } catch (e) {
    alert('Opruimen mislukt: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = `🗑️ Wis demo-data (jaar ${year})`; }
  }
}

function _triggerReportLoad(days) {
  const excludeGbif = !!document.getElementById('rpt-exclude-gbif')?.checked;
  const year = document.getElementById('rpt-year')?.value || null;
  window.dispatchEvent(new CustomEvent('hornet:loadReport', {
    detail: { days, targetId: 'report-content-modal', excludeGbif, year }
  }));
}


// ======================= Fix 313: nieuw beheerscherm (testversie) =======================
// Aan met ?beheer=nieuw achter het adres. Kaartjes onder elkaar i.p.v. een tabel, zodat het
// op een telefoon past. Alles via DOM + textContent (geen gebruikersdata in HTML).
function _beheerNieuw() { return true; } // Fix 314: nieuw beheerscherm is de standaard
let _bnOpen = null, _bnFilter = 'alle', _bnSearch = '';
function _el(tag, css, text) { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
function _btn(text, css, fn) { const b = _el('button', css, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
const _BN = {
  sect: 'font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#64748b;margin:14px 0 6px',
  green: 'height:44px;padding:0 16px;border:0;border-radius:10px;background:#0aa879;color:#fff;font-weight:700;font-size:15px;cursor:pointer',
  ghost: 'height:44px;padding:0 14px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#475569;font-size:14px;cursor:pointer',
  chipOn: 'min-height:36px;padding:0 12px;border-radius:18px;border:0;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer',
  chipOff: 'min-height:36px;padding:0 12px;border-radius:18px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:13px;cursor:pointer',
  chipRo: 'min-height:30px;padding:0 10px;border-radius:15px;border:1px solid #e2e8f0;background:#f8fafc;color:#64748b;font-size:12px;display:inline-flex;align-items:center',
};
function _initials(n) { return String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'; }
// Fix 314: kleur en volgorde per rol
const _ROLE_ORDER = { admin: 0, manager: 1, coordinator: 2, volunteer: 3 };
const _ROLE_COL = {
  admin:       { bg: '#ede9fe', fg: '#5b21b6' },
  manager:     { bg: '#dbeafe', fg: '#1e40af' },
  coordinator: { bg: '#fef3c7', fg: '#92400e' },
  volunteer:   { bg: '#e6f7f1', fg: '#0e7c5b' },
};
const _byRoleThenName = (a, b) => ((_ROLE_ORDER[a.role] ?? 9) - (_ROLE_ORDER[b.role] ?? 9)) || (a.displayName || '').localeCompare(b.displayName || '');
function _roleTxt(r) { return { volunteer: 'Vrijwilliger', coordinator: 'Coördinator', manager: 'Gebiedsbeheerder', admin: 'Admin' }[r] || r || ''; }

function _renderCards(users) {
  const body = document.getElementById('admin-body'); if (!body) return;
  const isAdmin = _adminRole === 'admin', isMgr = _adminRole === 'manager', isCoord = _adminRole === 'coordinator';
  const myZones = isAdmin ? KNOWN_ZONES : _myZones();
  const myNorm = myZones.map(_zNorm);
  const me = window.__hzMyUid?.();
  const subs = window.__hzSubareasAll?.() || [];
  const inMine = (u) => (u.zones || []).some(z => myNorm.includes(_zNorm(z))) || _foundVolunteers.has(u.uid);
  let pend = users.filter(u => (!u.role || u.role === 'pending') && (isAdmin || myNorm.includes(_zNorm(u.requestedZone))));
  let people = users.filter(u => u.uid !== _adminUid && u.role && u.role !== 'pending' && (
    isAdmin || (isMgr ? ['volunteer', 'coordinator'].includes(u.role) : u.role === 'volunteer') && inMine(u)));
  const q = _bnSearch.trim().toLowerCase();
  const match = (u) => !q || (u.displayName || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
  pend = pend.filter(match); people = people.filter(match);
  // Fix 352: coördinator ziet als 'Mijn vrijwilligers' alleen wie in zijn eigen deelgebied(en) zit.
  // Wie nog in geen enkel deelgebied zit staat apart, zodat hij die kan koppelen. Vrijwilligers van
  // een ander deelgebied zie je alleen als je op naam zoekt.
  const inSubOf = (u, pred) => subs.some(s => pred(s) && (s.volunteerUids || []).includes(u.uid));
  // Fix 354: daarnaast vrijwilligers van andere deelgebieden, die hij ook mag koppelen
  let unlinked = [], others = [];
  const ownSubs = subs.filter(s => s.coordUid === me);
  if (isCoord) {
    const all = people;
    people = all.filter(u => inSubOf(u, s => s.coordUid === me) || _foundVolunteers.has(u.uid));
    others = all.filter(u => !people.includes(u) && inSubOf(u, () => true));
    unlinked = all.filter(u => !people.includes(u) && !inSubOf(u, () => true));
  }
  const coords = people.filter(u => u.role === 'coordinator');
  const sortN = (a, b) => (a.displayName || '').localeCompare(b.displayName || '');
  people.sort(_byRoleThenName); pend.sort(sortN); // Fix 314: gebiedsbeheerder, coördinator, vrijwilliger

  // tellertje op het tabblad
  const tab = document.querySelector('.adm-tab[data-tab="users"]');
  if (tab) { tab.querySelector('.hz-badge')?.remove(); const n = users.filter(u => (!u.role || u.role === 'pending') && (isAdmin || myNorm.includes(_zNorm(u.requestedZone)))).length; if (n) tab.appendChild(_el('span', null, String(n))).className = 'hz-badge'; }

  const ft = document.getElementById('admin-footer'); if (ft) ft.style.display = 'none'; // ruimte op kleine schermen
  const wrap = _el('div', 'padding:12px 14px;display:flex;flex-direction:column;gap:10px;max-width:640px;margin:0 auto');
  // Fix 311/314: eenmalige migratie e-mailadressen (admin)
  const legacy = isAdmin ? (_lastUsers || []).filter(u => u.email) : [];
  if (legacy.length) {
    const mb = _el('div', 'padding:10px 12px;background:#fef3c7;border:1px solid #fde68a;border-radius:10px;font-size:13px;color:#78350f;line-height:1.5');
    mb.append(document.createTextNode(`🔒 Bij ${legacy.length} gebruiker(s) staat het e-mailadres nog in de rollenlijst, die alle ingelogde gebruikers kunnen lezen. `),
      _btn('Afschermen', 'margin-top:6px;height:36px;padding:0 12px;border:0;border-radius:8px;background:#0aa879;color:#fff;font-weight:600;cursor:pointer', () => window.adminMigrateEmails()));
    wrap.appendChild(mb);
  }
  const info = _el('div', 'display:flex;align-items:center;gap:8px;font-size:13px;color:#475569');
  info.textContent = isAdmin ? 'Alle gebieden' : (myZones.map(_zNorm).join(', ') || 'Nog geen gebied toegewezen');
  const ib = _btn('ⓘ', 'border:1px solid #cbd5e1;background:#fff;border-radius:50%;width:26px;height:26px;font-size:13px;cursor:pointer;color:#0aa879', () => {
    alert(isCoord ? 'Onder "Mijn vrijwilligers" staan de vrijwilligers die ingezet zijn voor jouw deelgebied. Daaronder staan vrijwilligers zonder deelgebied en vrijwilligers van een ander deelgebied; die mag je ook koppelen (een vrijwilliger kan in meerdere deelgebieden staan).\n\nKoppelen of ontkoppelen: tik op de knop naast de naam, of open de vrijwilliger en tik jouw deelgebied aan.\n\nAanmeldingen accepteren kan als vrijwilliger. Iemand uit het gebied halen doet de gebiedsbeheerder. Je deelgebied zelf koppelt de gebiedsbeheerder aan jou.'
      : 'Tik op een persoon om rol, deelgebieden en gebied aan te passen. Zoek op e-mailadres om iemand uit een ander gebied toe te voegen.');
  });
  ib.setAttribute('aria-label', 'Uitleg'); info.appendChild(ib); wrap.appendChild(info);
  if (isCoord) { // Fix 354: wie ben ik en waarvoor
    const meU = users.find(u => u.uid === me);
    const card = _el('div', 'border:1px solid #fde68a;background:#fffbeb;border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:3px;font-size:13px;color:#78350f');
    const line = (k, v) => { const r = _el('div'); r.append(_el('span', 'color:#92400e', k + ': '), _el('strong', null, v)); return r; };
    card.append(line('🧭 Coördinator', meU?.displayName || '?'),
      line('Deelgebied', ownSubs.length ? ownSubs.map(s => s.label).join(', ') : 'nog geen. Vraag de gebiedsbeheerder om jou aan een deelgebied te koppelen.'),
      line('Gebied', myZones.map(_zNorm).join(', ') || '?'));
    wrap.appendChild(_el('div', _BN.sect, 'Wie ben ik')); // Fix 358
    wrap.appendChild(card);
  }

  // zoeken
  const sl = _el('label', 'display:flex;align-items:center;gap:8px;border:1px solid #cbd5e1;border-radius:10px;padding:0 12px;height:44px;background:#fff');
  const si = _el('input', 'border:0;outline:none;font-size:15px;flex:1;min-width:0;background:transparent');
  si.placeholder = 'Zoek op naam of e-mailadres'; si.value = _bnSearch; si.maxLength = 200; si.id = 'bn-search';
  si.addEventListener('input', () => { _bnSearch = si.value; _rerender(); });
  si.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !si.value.includes('@')) return;
    const h = await _emailHash(si.value);
    const u = (_lastUsers || []).find(x => x.emailHash === h || (x.email || '').toLowerCase() === si.value.trim().toLowerCase());
    const ok = isMgr ? ['volunteer', 'coordinator'] : ['volunteer'];
    if (!u) { alert('Geen gebruiker met dit e-mailadres. Laat de persoon zich eerst registreren.'); return; }
    if (!isAdmin && !ok.includes(u.role)) { alert('Deze persoon heeft een andere rol; dat regelt de admin.'); return; }
    _foundVolunteers.add(u.uid); _bnOpen = u.uid; _bnSearch = ''; _rerender();
  });
  sl.append(_el('span', 'color:#64748b', '🔎'), si); wrap.appendChild(sl);

  // filters (beheerder/admin)
  if (!isCoord) {
    const fr = _el('div', 'display:flex;gap:6px;flex-wrap:wrap');
    const mgrs = people.filter(u => u.role === 'manager');
    [['alle', `Alle (${people.length + pend.length})`], ['aanm', `Aanmeldingen (${pend.length})`]].concat(isAdmin ? [['mgr', `Gebiedsbeheerders (${mgrs.length})`]] : []).concat([['coord', `Coördinatoren (${coords.length})`]]).forEach(([k, t]) => {
      fr.appendChild(_btn(t, _bnFilter === k ? 'height:36px;padding:0 12px;border-radius:18px;border:0;background:#0f172a;color:#fff;font-size:13px;font-weight:600;cursor:pointer' : _BN.chipOff, () => { _bnFilter = k; _rerender(); }));
    });
    wrap.appendChild(fr);
  }
  const showPend = isCoord || !['coord', 'mgr'].includes(_bnFilter);
  const list = isCoord ? people : (_bnFilter === 'coord' ? coords : (_bnFilter === 'mgr' ? people.filter(u => u.role === 'manager') : (_bnFilter === 'aanm' ? [] : people)));

  if (showPend && pend.length) {
    wrap.appendChild(_el('div', _BN.sect, `Nieuwe aanmeldingen (${pend.length})`));
    pend.forEach(u => {
      const c = _el('div', 'border:1px solid #fde68a;background:#fffbeb;border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px');
      const top = _el('div', 'display:flex;justify-content:space-between;align-items:baseline;gap:8px');
      top.append(_el('strong', 'font-size:15px', u.displayName || u.email || 'Onbekend'), _el('span', 'font-size:12px;color:#92400e', u.requestedZone ? _zNorm(u.requestedZone) : 'gebied onbekend'));
      c.appendChild(top);
      const ri = u.requestInfo;
      if (ri) c.appendChild(_el('div', 'font-size:13px;color:#78350f;line-height:1.4', `${ri.place || ''} · "${ri.reason || ''}"`));
      const row = _el('div', 'display:flex;gap:8px;flex-wrap:wrap');
      row.appendChild(_btn('Accepteren', _BN.green + ';flex:1', () => window.adminOpenAcceptDialog(u.uid, u.email || '', u.displayName || '')));
      if (isAdmin) row.appendChild(_btn('Weigeren', _BN.ghost, () => window.adminRejectUser(u.uid, u.displayName || u.email || '')));
      c.appendChild(row); wrap.appendChild(c);
    });
  }

  const addSection = (title, arr, emptyTxt) => {
    wrap.appendChild(_el('div', _BN.sect, `${title} (${arr.length})`));
    const box = _el('div', 'display:flex;flex-direction:column;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#fff');
    if (!arr.length) box.appendChild(_el('div', 'padding:14px;font-size:13px;color:#64748b', emptyTxt));
    arr.forEach(u => {
      const open = _bnOpen === u.uid;
      const mySubs = subs.filter(s => (s.volunteerUids || []).includes(u.uid) || s.coordUid === u.uid).map(s => s.label);
      const head = _el('button', `display:flex;align-items:center;gap:10px;padding:0 12px;min-height:56px;border:0;border-bottom:1px solid #f1f5f9;background:${open ? '#f8fafc' : '#fff'};text-align:left;cursor:pointer;width:100%`);
      head.type = 'button'; head.setAttribute('aria-expanded', open ? 'true' : 'false');
      const rc = _ROLE_COL[u.role] || _ROLE_COL.volunteer; // Fix 314
      head.appendChild(_el('span', `width:34px;height:34px;border-radius:17px;flex:none;background:${rc.bg};color:${rc.fg};font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center`, _initials(u.displayName)));
      const t = _el('span', 'flex:1;min-width:0;display:flex;flex-direction:column');
      const sub = _el('span', 'font-size:12px;color:#64748b');
      if (u.role !== 'volunteer') sub.appendChild(_el('span', `color:${rc.fg};font-weight:600`, _roleTxt(u.role) + (mySubs.length ? ' · ' : '')));
      sub.appendChild(document.createTextNode(mySubs.length ? mySubs.join(' · ') : (u.role === 'volunteer' ? 'nog geen deelgebied' : '')));
      t.append(_el('span', 'font-size:15px;font-weight:600;color:#0f172a', u.displayName || u.email || 'Onbekend'), sub);
      head.append(t, _el('span', 'color:#94a3b8;font-size:16px', open ? '▾' : '›'));
      head.addEventListener('click', () => { _bnOpen = open ? null : u.uid; _rerender(); });
      // Fix 354: coördinator: direct koppelen of ontkoppelen (aan/van al zijn eigen deelgebieden)
      if (isCoord && ownSubs.length && u.role === 'volunteer') {
        const on = ownSubs.some(x => (x.volunteerUids || []).includes(u.uid));
        const os = { label: ownSubs.map(x => x.label).join(', ') };
        const rowW = _el('div', 'display:flex;align-items:center;border-bottom:1px solid #f1f5f9;background:' + (open ? '#f8fafc' : '#fff'));
        head.style.borderBottom = '0'; head.style.flex = '1'; head.style.width = 'auto'; head.style.minWidth = '0';
        const qb = _btn(on ? 'Ontkoppelen' : '+ Koppelen', on
          ? 'flex:none;margin-right:10px;height:34px;padding:0 10px;border:1px solid #fecaca;border-radius:8px;background:#fff;color:#b91c1c;font-size:13px;font-weight:600;cursor:pointer'
          : 'flex:none;margin-right:10px;height:34px;padding:0 10px;border:0;border-radius:8px;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer', async () => {
          if (on && !confirm(`${u.displayName || 'Deze vrijwilliger'} ontkoppelen van ${os.label}?`)) return;
          qb.disabled = true;
          try { for (const x of ownSubs) if (((x.volunteerUids || []).includes(u.uid)) === on) await window.__hzToggleVolunteer(x.id, u.uid, !on); }
          catch { alert('Koppelen mislukt.'); }
          _rerender();
        });
        qb.setAttribute('aria-label', (on ? 'Ontkoppelen van ' : 'Koppelen aan ') + os.label + ': ' + (u.displayName || ''));
        rowW.append(head, qb); box.appendChild(rowW);
      } else box.appendChild(head);
      if (open) box.appendChild(_detail(u, { isAdmin, isMgr, isCoord, myZones, subs, me }));
    });
    wrap.appendChild(box);
  };
  if (list.length || !pend.length || unlinked.length) {
    const ttl = isCoord ? 'Mijn vrijwilligers' : (_bnFilter === 'coord' ? 'Coördinatoren' : (_bnFilter === 'mgr' ? 'Gebiedsbeheerders' : (isAdmin ? 'Gebruikers' : 'Vrijwilligers en coördinatoren')));
    addSection(ttl, list, isCoord && !q ? 'Nog niemand ingezet in jouw deelgebied. Koppel hieronder een vrijwilliger.' : 'Niemand gevonden.');
  }
  if (isCoord && unlinked.length) addSection('Nog niet gekoppeld aan een deelgebied', unlinked, '');
  if (isCoord && others.length) addSection('Ingezet in een ander deelgebied', others, '');
  // Fix 357: uitnodigen onderaan — eerst je eigen vrijwilligers, dan kiezen uit de lijst, dan iemand nieuw uitnodigen
  const inv = _inviteCard(); inv.style.marginTop = '6px'; wrap.appendChild(inv);
  body.replaceChildren(wrap);
  const f = document.getElementById('bn-search'); if (f && q) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
}
function _rerender() { _renderCards((_lastUsers || []).map(u => ({ ...u, requestInfo: _requests[u.uid] })).map(_withEmail)); }

function _detail(u, o) {
  const d = _el('div', 'background:#f8fafc;border-bottom:1px solid #e2e8f0;padding:12px;display:flex;flex-direction:column;gap:12px');
  if (u.email) d.appendChild(_el('div', 'font-size:12px;color:#64748b;word-break:break-all', u.email));
  // Fix 346: naam corrigeren (admin: iedereen; gebiedsbeheerder: vrijwilligers en coördinatoren in zijn gebied)
  if (o.isAdmin || (o.isMgr && ['volunteer', 'coordinator'].includes(u.role) && u.uid !== o.me)) {
    const nw = _el('div'); nw.appendChild(_el('div', 'font-size:12px;font-weight:600;color:#475569;margin-bottom:6px', 'Naam'));
    const nr = _el('div', 'display:flex;gap:8px');
    const inp = _el('input', 'flex:1;min-width:0;height:40px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;padding:0 10px;background:#fff');
    inp.type = 'text'; inp.maxLength = 100; inp.value = u.displayName || ''; inp.setAttribute('aria-label', 'Naam');
    const sv = _btn('Opslaan', 'height:40px;padding:0 14px;border:0;border-radius:10px;background:#0aa879;color:#fff;font-weight:600;font-size:14px;cursor:pointer', async () => {
      const nm = inp.value.replace(/\s+/g, ' ').trim().slice(0, 100);
      if (!nm) { alert('Vul een naam in.'); return; }
      if (nm === (u.displayName || '')) return;
      sv.disabled = true;
      try {
        await setDoc(doc(db, 'roles', u.uid), { displayName: nm }, { merge: true });
        u.displayName = nm;
        const lu = (_lastUsers || []).find(x => x.uid === u.uid); if (lu) lu.displayName = nm;
        _rerender();
      } catch { syncBtn(); alert('Naam opslaan is niet gelukt.'); }
    });
    // Fix 348: Opslaan alleen actief als de naam echt gewijzigd is
    const clean = () => inp.value.replace(/\s+/g, ' ').trim();
    const syncBtn = () => { const ch = !!clean() && clean() !== (u.displayName || '');
      sv.disabled = !ch; sv.style.background = ch ? '#0aa879' : '#cbd5e1'; sv.style.cursor = ch ? 'pointer' : 'default'; };
    inp.addEventListener('input', syncBtn);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !sv.disabled) sv.click(); });
    syncBtn();
    nr.append(inp, sv); nw.appendChild(nr); d.appendChild(nw);
  }
  // rol
  const rl = _el('div'); rl.appendChild(_el('div', 'font-size:12px;font-weight:600;color:#475569;margin-bottom:6px', 'Rol'));
  if (o.isAdmin) {
    const sel = _el('select', 'width:100%;height:40px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;padding:0 8px;background:#fff');
    ['volunteer', 'coordinator', 'manager', 'admin'].forEach(r => { const op = _el('option', null, _roleTxt(r)); op.value = r; if (u.role === r) op.selected = true; sel.appendChild(op); });
    sel.disabled = u.uid === _adminUid;
    sel.addEventListener('change', () => window.adminSetRole(u.uid, sel.value));
    rl.appendChild(sel);
  } else if (o.isMgr) {
    const seg = _el('div', 'display:flex;border:1px solid #cbd5e1;border-radius:10px;overflow:hidden');
    ['volunteer', 'coordinator'].forEach(r => seg.appendChild(_btn(_roleTxt(r), `flex:1;height:40px;border:0;font-size:14px;cursor:pointer;${u.role === r ? 'background:#0aa879;color:#fff;font-weight:600' : 'background:#fff;color:#334155'}`, () => { if (u.role !== r) window.adminSetRole(u.uid, r); })));
    rl.appendChild(seg);
  } else rl.appendChild(_el('div', 'font-size:14px', _roleTxt(u.role)));
  d.appendChild(rl);
  // deelgebieden (alleen vrijwilligers; van het gebied dat op de kaart open staat)
  if (u.role === 'volunteer') {
    const sw = _el('div');
    sw.appendChild(_el('div', 'font-size:12px;font-weight:600;color:#475569;margin-bottom:6px', o.subs.length ? 'Deelgebieden (tik om te koppelen)' : 'Deelgebieden'));
    const chips = _el('div', 'display:flex;flex-wrap:wrap;gap:6px');
    if (!o.subs.length) chips.appendChild(_el('span', 'font-size:12px;color:#64748b', 'Geen deelgebieden in het gebied dat op de kaart open staat.'));
    o.subs.forEach(s => {
      const on = (s.volunteerUids || []).includes(u.uid);
      const may = o.isAdmin || o.isMgr || (o.isCoord && s.coordUid === o.me);
      if (!may) { chips.appendChild(_el('span', _BN.chipRo, (on ? '✓ ' : '') + s.label)); return; }
      const b = _btn((on ? '✓ ' : '') + s.label, on ? _BN.chipOn : _BN.chipOff, async () => {
        b.disabled = true;
        try { await window.__hzToggleVolunteer(s.id, u.uid, !on); } catch { alert('Koppelen mislukt.'); }
        _rerender();
      });
      chips.appendChild(b);
    });
    sw.appendChild(chips); d.appendChild(sw);
  }
  // gebieden
  const zw = _el('div');
  zw.appendChild(_el('div', 'font-size:12px;font-weight:600;color:#475569;margin-bottom:6px', 'Gebied'));
  const zc = _el('div', 'display:flex;flex-wrap:wrap;gap:6px');
  const has = (u.zones || []);
  if (o.isAdmin) {
    KNOWN_ZONES.forEach(z => { const on = has.includes(z); zc.appendChild(_btn((on ? '✓ ' : '') + _zNorm(z), on ? _BN.chipOn : _BN.chipOff, () => on ? window.adminRemoveZone(u.uid, z) : window.adminAddZone(u.uid, z))); });
  } else {
    has.forEach(z => zc.appendChild(_el('span', _BN.chipRo, _zNorm(z))));
    o.myZones.filter(z => !has.includes(z)).forEach(z => zc.appendChild(_btn('+ ' + _zNorm(z), _BN.chipOff, () => window.adminAddZone(u.uid, z))));
  }
  zw.appendChild(zc); d.appendChild(zw);
  d.appendChild(_el('div', 'font-size:12px;color:#64748b', `Start in eenvoudige modus: ${u.simpleMode ? 'ja' : 'nee'} (kiest de vrijwilliger zelf)`));
  if (o.isMgr) has.filter(z => o.myZones.includes(z)).forEach(z => d.appendChild(_btn(`Uit gebied ${_zNorm(z)} halen`, 'height:44px;border:1px solid #fecaca;border-radius:10px;background:#fff;color:#b91c1c;font-size:14px;font-weight:600;cursor:pointer', () => {
    if (confirm(`${u.displayName || 'Deze persoon'} uit gebied ${_zNorm(z)} halen?`)) window.adminRemoveZone(u.uid, z);
  })));
  if (o.isAdmin && u.deletionRequested) d.appendChild(_btn('⚠️ Verwijderverzoek verwerken', 'height:44px;border:1px solid #fca5a5;border-radius:10px;background:#fff;color:#dc2626;font-size:14px;cursor:pointer', () => window.adminProcessDeletion(u.uid, u.displayName || u.email || '')));
  if (o.isAdmin && u.uid !== _adminUid) d.appendChild(_btn('Account verwijderen', 'height:44px;border:1px solid #fecaca;border-radius:10px;background:#fff;color:#b91c1c;font-size:14px;cursor:pointer', () => window.adminDeleteUser(u.uid, u.displayName || u.email || '')));
  return d;
}

// Gebieden-tab voor de gebiedsbeheerder: per gebied één kaart met de instellingen
async function _renderGebiedenNieuw(body) {
  const wrap = _el('div', 'padding:14px;display:flex;flex-direction:column;gap:14px;max-width:560px;margin:0 auto');
  body.replaceChildren(wrap);
  for (const z of _myZones()) {
    const key = _zNorm(z);
    let d = {};
    try { const s = await getDoc(doc(db, 'config', `settings_${key}`)); d = s.exists() ? s.data() : {}; } catch {}
    let meters = Math.round(240 / (parseFloat(d.secondsPerMeter) || 0.6) / 20) * 20;
    let margin = Number.isFinite(Number(d.marginKm)) ? Number(d.marginKm) : 2;
    let gbif = d.showGbif !== false;
    const card = _el('div', 'border:1px solid #e2e8f0;border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:16px;background:#fff');
    const nSub = (window.__hzSubareasAll?.() || []).length;
    const hd = _el('div', 'display:flex;align-items:center;justify-content:space-between');
    hd.append(_el('div', 'font-size:18px;font-weight:700', key), _el('span', 'font-size:12px;color:#0e7c5b;background:#e6f7f1;border-radius:10px;padding:3px 9px', `${nSub} deelgebieden op de kaart`));
    card.appendChild(hd);
    // vliegtijd
    const vt = _el('div', 'display:flex;flex-direction:column;gap:6px');
    vt.append(_el('div', 'font-size:14px;font-weight:600', 'Vliegtijd'), _el('div', 'font-size:13px;color:#475569', 'Hoeveel meter vliegt een hoornaar in 4 minuten?'));
    const vr = _el('div', 'display:flex;align-items:center;gap:8px');
    const val = _el('div', 'flex:1;height:44px;border:1px solid #cbd5e1;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:600', `${meters} m`);
    const step = (dlt) => { meters = Math.max(100, Math.min(1000, meters + dlt)); val.textContent = `${meters} m`; };
    const minus = _btn('−', 'width:44px;height:44px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;font-size:20px;cursor:pointer', () => step(-20)); minus.setAttribute('aria-label', 'Minder');
    const plus = _btn('+', 'width:44px;height:44px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;font-size:20px;cursor:pointer', () => step(20)); plus.setAttribute('aria-label', 'Meer');
    vr.append(minus, val, plus); vt.appendChild(vr); card.appendChild(vt);
    // marge
    const mg = _el('div', 'display:flex;flex-direction:column;gap:6px');
    mg.append(_el('div', 'font-size:14px;font-weight:600', 'Marge rond het gebied'), _el('div', 'font-size:13px;color:#475569', 'Melden kan tot zo ver buiten de deelgebieden.'));
    const mr = _el('div', 'display:flex;gap:6px');
    const drawM = () => { mr.replaceChildren(); [0, 1, 2, 5].forEach(k => mr.appendChild(_btn(`${k} km`, `flex:1;height:40px;border-radius:10px;font-size:13px;white-space:nowrap;padding:0 4px;cursor:pointer;${margin === k ? 'border:0;background:#0aa879;color:#fff;font-weight:700' : 'border:1px solid #cbd5e1;background:#fff'}`, () => { margin = k; drawM(); })));
      const other = ![0, 1, 2, 5].includes(margin);
      mr.appendChild(_btn(other ? `${margin} km` : 'Anders', `flex:1.3;height:40px;border-radius:10px;font-size:13px;white-space:nowrap;padding:0 4px;cursor:pointer;${other ? 'border:0;background:#0aa879;color:#fff;font-weight:700' : 'border:1px solid #cbd5e1;background:#fff'}`, () => { const v = Number(String(prompt('Marge in km (0–25):', margin) ?? '').replace(',', '.')); if (Number.isFinite(v) && v >= 0 && v <= 25) { margin = v; drawM(); } })); };
    drawM(); mg.appendChild(mr); card.appendChild(mg);
    // GBIF
    const gl = _el('label', 'display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;cursor:pointer');
    const gt = _el('span'); gt.append(_el('span', 'display:block;font-size:14px;font-weight:600', 'GBIF-waarnemingen tonen'), _el('span', 'font-size:13px;color:#475569', `Externe meldingen op de kaart, voor iedereen in ${key}`));
    const gc = _el('input', 'width:22px;height:22px;accent-color:#0aa879'); gc.type = 'checkbox'; gc.checked = gbif; gc.addEventListener('change', () => { gbif = gc.checked; });
    gl.append(gt, gc); card.appendChild(gl);
    const msg = _el('div', 'font-size:12px;color:#0aa879;min-height:14px');
    card.appendChild(_btn('Opslaan', 'height:48px;border:0;border-radius:12px;background:#0aa879;color:#fff;font-size:16px;font-weight:700;cursor:pointer', async () => {
      try {
        await setDoc(doc(db, 'config', `settings_${key}`), { secondsPerMeter: Math.round(240 / meters * 1000) / 1000, marginKm: margin, showGbif: gbif }, { merge: true });
        msg.textContent = '✅ Opgeslagen';
        window.dispatchEvent(new CustomEvent('hz-area-settings', { detail: { zone: key } }));
      } catch { msg.style.color = '#b91c1c'; msg.textContent = 'Opslaan mislukt.'; }
    }));
    card.appendChild(msg);
    wrap.appendChild(card);
  }
  if (!_myZones().length) wrap.appendChild(_el('div', 'font-size:14px;color:#64748b', 'Je hebt nog geen gebied toegewezen gekregen. Dat doet de admin.'));
  wrap.appendChild(_el('div', 'font-size:13px;color:#64748b;line-height:1.45', 'Deelgebieden teken en koppel je op de kaart: lang drukken op een deelgebied.'));
}

// Privacy en Account verwijderen onderaan het Overzicht (i.p.v. in de kopregel)
// Fix 327: uitnodigen — link naar de registratiepagina. Eén plek voor het adres;
// komt de app in de Play Store, dan kan hier de Play Store-link bij.
function _inviteUrl() { return new URL('./#registreer', location.href.split('#')[0]).href; }
function _inviteCard() {
  const url = _inviteUrl();
  const card = _el('div', 'padding:12px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;display:flex;flex-direction:column;gap:8px');
  card.appendChild(_el('strong', 'font-size:14px;color:#065f46', '✉️ Iemand uitnodigen'));
  card.appendChild(_el('div', 'font-size:13px;color:#065f46;line-height:1.4', 'Stuur deze link. De ontvanger opent de app, maakt een account aan en verschijnt daarna hier als aanmelding.'));
  const inp = _el('input', 'font-size:13px;padding:8px 10px;border:1px solid #a7f3d0;border-radius:8px;background:#fff;color:#334155;min-width:0');
  inp.readOnly = true; inp.value = url; inp.setAttribute('aria-label', 'Uitnodigingslink');
  inp.addEventListener('focus', () => inp.select());
  card.appendChild(inp);
  const row = _el('div', 'display:flex;gap:8px;flex-wrap:wrap');
  const bcss = 'height:40px;padding:0 14px;border-radius:8px;font-weight:600;font-size:14px;cursor:pointer;';
  const msg = 'Doe mee met het opsporen van de Aziatische hoornaar! Meld je aan in de app HoornaarZoeken:';
  if (navigator.share) {
    row.appendChild(_btn('📤 Delen', bcss + 'border:0;background:#0aa879;color:#fff', async () => {
      try { await navigator.share({ title: 'HoornaarZoeken', text: msg, url }); } catch {}
    }));
  }
  const copyBtn = _btn('📋 Kopieer link', bcss + 'border:1px solid #0aa879;background:#fff;color:#047857', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch {}
    if (!ok) { inp.focus(); inp.select(); try { ok = document.execCommand('copy'); } catch {} }
    copyBtn.textContent = ok ? '✓ Gekopieerd' : 'Selecteer en kopieer de link';
    setTimeout(() => { copyBtn.textContent = '📋 Kopieer link'; }, 2500);
  });
  row.appendChild(copyBtn);
  card.appendChild(row);
  return card;
}
function _appendAccountLinks(body) {
  const row = _el('div', 'margin:6px 12px 14px;border-top:1px solid #e2e8f0;padding-top:12px;display:flex;gap:16px;font-size:14px;align-items:center');
  const a = _el('a', 'color:#0aa879', 'Privacybeleid'); a.href = '../privacy.html'; a.target = '_blank'; a.rel = 'noopener';
  row.appendChild(a);
  if (_adminRole !== 'admin') row.appendChild(_btn('Account verwijderen', 'background:none;border:0;color:#b91c1c;font-size:14px;cursor:pointer;padding:0', () => window._requestAccountDeletion?.()));
  body.appendChild(row);
}
