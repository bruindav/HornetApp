// app-core.js — Fix 383
// app.js — Hornet Mapper NL v6.1.0 (hybride realtime + veilige UI binding)
// ----------------------------------------------------------------------------
// Vereist (door index.html alléén app.js te laden):
// ./sync-engine.js → importeert ./firebase.js → importeert ./config.js
// Leaflet + Geoman (globaal L) moeten vóór app.js geladen zijn.
// 
// Belangrijk: alle DOM‑bindingen pas NA DOMContentLoaded.
// 
// ----------------------------------------------------------------------------
import { auth, uploadActionPhoto, deleteActionPhoto } from './firebase.js';
import { getFirestore, doc, getDoc, setDoc, collection, getDocs, addDoc, query, orderBy, where, limit, serverTimestamp, Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { app } from './firebase.js';
import { MAPBOX_TOKEN } from './config.js';
import { IMG, iconHtml, TYPE_LABEL, NEST_TYPE_IMG } from './icons.js';
import { escHtml, safeColor, safeUrl, emailHash } from './escape.js'; // Fix 295 / 311
const _db = getFirestore(app);

// displayName van ingelogde gebruiker (opgehaald uit roles/{uid})
let _currentDisplayName = '';
let _currentRole   = '';
let _currentZones  = [];   // genormaliseerde zones van ingelogde gebruiker
let _volunteers     = {};   // Fix 306: { uid: { name, zones } } — vrijwilligers (voor koppelen aan deelgebied)
let _coordinators   = {};   // Fix 303: { uid: { name, zones:[...] } } — deelgebied-coördinatoren
let _zoneManagers  = {};   // { 'Zeist': 'Jan de Vries', ... } — geladen bij boot
let _simpleModeDefault = false; // Fix 209: door beheer ingestelde standaard (roles/{uid}.simpleMode)
function canEdit()   { return _currentRole === 'admin' || _currentRole === 'manager'; }  // polygonen/gebieden
function getZoneManagerName(zoneId) {
  const z = normalizeZone(zoneId || '') || normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
  const name = _zoneManagers[z] || null;
  if(!name) console.log('[app] geen beheerder gevonden voor zone:', z);
  return name;
}
function canWrite()  { return ['admin', 'manager', 'coordinator', 'volunteer'].includes(_currentRole); }  // iconen (Fix 302: + coördinator)
// Fix 300: mag deze gebruiker dit object wijzigen/verwijderen? (zelfde regel als in firestore.rules)
// - admin, gebiedsbeheerder (manager) en deelgebied-coördinator: alles in hun gebied
// - vlaggetjes en vrijwilliger-pins: iedereen in het gebied
// - vrijwilliger: alleen eigen registraties, tot 1 week na plaatsen; vallen en lokpotten blijvend bijwerken
const _SHARED_TYPES = ['vlag', 'vpin'];
const _LONG_EDIT_TYPES = ['val', 'lokpot'];
const _WEEK_MS = 7 * 24 * 3600 * 1000;
function isStaff() { return ['admin', 'manager', 'coordinator'].includes(_currentRole); }
function _createdMs(meta) {
  const c = meta?.createdAt;
  if (!c) return null;
  if (typeof c.toMillis === 'function') return c.toMillis();
  if (typeof c.seconds === 'number') return c.seconds * 1000;
  return null;
}
function canModify(meta, action /* 'edit' | 'delete' */) {
  if (!canWrite()) return false;
  if (isStaff()) return true;
  if (_SHARED_TYPES.includes(meta?.type)) return true;
  if (!meta?.createdBy || meta.createdBy !== auth.currentUser?.uid) return false;
  const ms = _createdMs(meta);
  const withinWeek = ms == null || (Date.now() - ms) < _WEEK_MS; // net gemaakt: servertijd nog onbekend
  if (action === 'edit' && _LONG_EDIT_TYPES.includes(meta.type)) return true;
  return withinWeek;
}
const _NO_EDIT_MSG = '🔒 Je kunt alleen je eigen meldingen wijzigen of verwijderen, tot 1 week na het plaatsen (vallen en lokpotten mag je blijven bijwerken).';

import {
  setActiveScope,
  listenToCloudChanges,
  saveMarkerToCloud, deleteMarkerFromCloud, patchMarkerInCloud, patchLineInCloud, patchSectorInCloud, addValCatch, addLineMeting,
  saveLineToCloud, deleteLineFromCloud,
  saveSectorToCloud, deleteSectorFromCloud,
  savePolygonToCloud, deletePolygonFromCloud, patchPolygonInCloud,
  listComments, addComment, deleteComment, // Fix 310
  saveSearchCircleToCloud, deleteSearchCircleFromCloud,
  saveActieToCloud // Fix 329
} from "./sync-engine.js";
try { localStorage.removeItem('hz_beheer_nieuw'); } catch {} // Fix 314: testschakelaar vervallen
// ======================= Kleine helpers =======================
function $(id) { return document.getElementById(id); }
function on(el, ev, fn) { if (el) el.addEventListener(ev, fn, { passive: true }); }
function req(id) { const el = $(id); if (!el) console.warn(`[UI] Element met id="${id}" niet gevonden`); return el; }
function nowISODate() { return new Date().toISOString().slice(0,10); }
function genId(prefix) { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}`; }
function debounceEventGate(msGetter){
  let last = 0;
  return () => {
    const ms = msGetter();
    const t = Date.now();
    if (t - last < ms) return true;
    last = t;
    return false;
  };
}
// ======================= Status UI =======================
const statusSW = $('status-sw');
const statusGeo = $('status-geo');
function setStatus(el, text, cls){ if(!el) return; el.textContent=text; el.classList.remove('ok','warn','err'); if(cls) el.classList.add(cls); }
function updateSWStatus(){
  try{
    if(!('serviceWorker' in navigator)){ setStatus(statusSW,'SW: niet ondersteund','warn'); return; }
    const st = navigator.serviceWorker.controller ? 'actief' : 'geregistreerd';
    setStatus(statusSW, `SW: ${st}`, 'ok');
  }catch{}
}
// ======================= Debounce =======================
const SOFT_MS=150; let DEBOUNCE_MS=SOFT_MS;
const shouldDebounce = debounceEventGate(()=>DEBOUNCE_MS);
// ======================= Map & Layers =======================
let map; // maak globaal voor jouw tests (typeof map === "object")
const markersGroup = L.featureGroup();
const linesGroup = L.featureGroup();
const circlesGroup = L.featureGroup();
const handlesGroup = L.featureGroup();
const polygonsGroup = L.featureGroup();
// Fix 275: gedeelde, aanpasbare zoekcirkel(s) — alleen zichtbaar tijdens opsporingsmodus/
// potfocus (zie applyFilters()/_setTrackingMode()/_setPotFocus()), net als de vpin/vlag.
const searchCircleGroup = L.featureGroup();
let allSearchCircles = [];
// Fix 267: vlaggetjes om zendersignaal te markeren tijdens opsporingsmodus — bewust
// LOKAAL/sessie-gebonden (niet naar Firestore), want dit zijn tijdelijke veldnotities
// tijdens één zoekactie, geen permanente waarnemingsdata.
// Fix 275: vlaggetjes zijn nu een 'echt' gedeeld icoontype (vlag) i.p.v. lokale
// flagsGroup — ze gaan net als de vrijwilliger-pin (fix 274) mee via de bestaande
// Firestore-synchronisatie, zodat alle vrijwilligers dezelfde signaal-meldingen zien.
const FLAG_COLORS = { felgroen: '#00e600', lichtgroen: '#90ee90', oranje: '#ff8c00' };
function _makeFlagIcon(colorKey){
  const color = FLAG_COLORS[colorKey] || FLAG_COLORS.felgroen;
  return L.divIcon({
    className: '',
    html: `<svg width="22" height="26" viewBox="0 0 22 26" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))">
      <line x1="2" y1="2" x2="2" y2="25" stroke="#333" stroke-width="2"/>
      <path d="M2 2 L19 6 L2 12 Z" fill="${color}" stroke="#333" stroke-width="1"/>
    </svg>`,
    iconSize: [22, 26], iconAnchor: [2, 25]
  });
}
function _addSignalFlag(latlng, colorKey){
  const marker = createMarkerWithPropsAt(latlng, 'vlag', {
    colorKey,
    date: new Date().toISOString().slice(0,10),
    by: auth.currentUser?.displayName || auth.currentUser?.email || null
  });
  marker._meta.actieId = _actieId; // Fix 329
  persistMarker(marker);
  _logAction?.('vlag', { colorKey }, marker);
}
function _clearSignalFlags(){
  // Fix 275: verwijdert vlaggetjes voor iedereen (gedeeld). Fix 329: alleen die van deze opsporing.
  allMarkers.filter(m => m._meta?.type==='vlag' && _inActie(m._meta)).slice().forEach(m => {
    const id = m._meta?.id;
    deleteMarkerAndAssociations(m);
    if(id) deleteMarkerFromCloud(id);
  });
}

// Fix 275: zoekcirkel — gedeeld, aanpasbaar (verslepen + vergroten/verkleinen via
// Leaflet-Geoman, dezelfde bibliotheek die al voor polygonen gebruikt wordt), alleen
// zichtbaar tijdens opsporingsmodus/potfocus.
function persistSearchCircle(circle){
  const m = circle._meta || {}; if(!m.id) m.id = genId('circle'); circle._meta = m;
  const ll = circle.getLatLng();
  if(!_inArea(ll)){ // Fix 304
    _showAreaBlocked();
    if(circle._savedLL) circle.setLatLng(circle._savedLL);
    return;
  }
  circle._savedLL = L.latLng(ll.lat, ll.lng);
  const doc = {
    id: m.id, lat: ll.lat, lng: ll.lng, radius: circle.getRadius(),
    color: m.color || '#dc2626', by: m.by || null, date: m.date || null,
    actieId: m.actieId || null // Fix 329
  };
  if(_isDemoAccount()) doc.demo = true;
  saveSearchCircleToCloud(doc);
}
// Schakelt versleep/vergroot-handvatten in (Geoman) en zorgt dat wijzigingen opgeslagen
// worden. Meerdere event-namen gebonden voor robuustheid — niet alle Geoman-versies
// vuren exact hetzelfde event bij het loslaten van een cirkel-handvat.
function _enableSearchCircleEditing(circle){
  // Fix 279: 'soms blijft ie hangen' — een herhaalde enable() op een cirkel die al
  // (eventueel kapot) enabled staat, bleek soms een no-op te zijn i.p.v. de handvatten
  // schoon opnieuw op te bouwen. Nu altijd eerst expliciet disable(), dan pas enable().
  try{ circle.pm?.disable(); }catch{}
  try {
    circle.pm.enable({ draggable: true });
    if(!circle._pmEditingBound){
      ['pm:markerdragend','pm:centerplaced','pm:edit','pm:update','pm:dragend'].forEach(evt=>{
        circle.on(evt, () => persistSearchCircle(circle));
      });
      circle._pmEditingBound = true;
    }
  } catch(e) { console.warn('[zoekcirkel] editing niet beschikbaar:', e); }
}
function _bindSearchCircleContextMenu(circle){
  const showMenu = (x,y) => {
    closeContextMenu();
    const el=document.createElement('div'); el.className='ctx-menu';
    el.innerHTML = `<h4>Zoekcirkel</h4><button data-act="delete">🗑️ Verwijderen</button>`;
    el.addEventListener('click', ev=>{
      const b=ev.target.closest('button'); if(!b) return;
      closeContextMenu();
      if(b.dataset.act==='delete'){
        searchCircleGroup.removeLayer(circle);
        allSearchCircles = allSearchCircles.filter(x=>x!==circle);
        if(circle._meta?.id) deleteSearchCircleFromCloud(circle._meta.id);
      }
    });
    document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
    document.addEventListener('keydown',escClose); document.addEventListener('click',closeContextMenuOnce,true);
  };
  circle.on('contextmenu', e=>{
    e.originalEvent?.preventDefault(); e.originalEvent?.stopPropagation();
    showMenu(e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });
  let lpTimer=null;
  circle.on('touchstart', e=>{
    const t=e.originalEvent?.touches?.[0];
    lpTimer=setTimeout(()=>showMenu(t?.clientX||0,t?.clientY||0),600);
  }, {passive:true});
  circle.on('touchend touchmove', ()=>clearTimeout(lpTimer));
}
function _createSearchCircle(latlng){
  const circle = L.circle(latlng, { radius:150, color:'#dc2626', weight:3, fillOpacity:0.08, dashArray:'6 6' }).addTo(searchCircleGroup);
  circle._meta = {
    id: genId('circle'), color:'#dc2626',
    by: auth.currentUser?.displayName || auth.currentUser?.email || null,
    date: new Date().toISOString().slice(0,10),
    actieId: _actieId // Fix 329
  };
  allSearchCircles.push(circle);
  // Fix 278: op het moment van HANDMATIG aanmaken staat de laag altijd al op de kaart
  // (je kan de plaatsingsoptie alleen bereiken tijdens actieve opsporing), dus hier mag
  // editing wel meteen aan.
  _enableSearchCircleEditing(circle);
  _bindSearchCircleContextMenu(circle);
  persistSearchCircle(circle);
  _logAction?.('searchcircle', {}, null);
  return circle;
}
function upsertSearchCircleFromCloud(doc){
  let c = allSearchCircles.find(x => x._meta?.id === doc.id);
  if(!c){
    c = L.circle([doc.lat, doc.lng], { radius: doc.radius||150, color: doc.color||'#dc2626', weight:3, fillOpacity:0.08, dashArray:'6 6' }).addTo(searchCircleGroup);
    c._meta = { id: doc.id, color: doc.color||'#dc2626', by: doc.by||null, date: doc.date||null, demo: doc.demo===true, actieId: doc.actieId||null };
    allSearchCircles.push(c);
    _bindSearchCircleContextMenu(c);
    // Fix 278: editing NIET meteen hier inschakelen — bij het laden vanuit Firestore
    // (bv. direct na het opstarten van de app) staat de cirkel-laag vaak nog niet op de
    // kaart (opsporingsmodus/potfocus is dan nog niet actief). Geoman's .pm.enable() op
    // een laag die nog niet echt op de kaart hangt, resulteert in kapotte/onwerkzame
    // sleep-handvatten die ook later, als de laag wél zichtbaar wordt, niet meer goed
    // gaan werken. Editing wordt daarom pas ingeschakeld door
    // _updateSearchCircleGroupVisibility() hieronder, op het moment dat de laag
    // daadwerkelijk aan de kaart wordt toegevoegd.
  } else {
    // Fix 277: alleen ECHT gewijzigde waarden toepassen. Zonder deze check werd de cirkel
    // ook bijgewerkt bij een 'echo' van je eigen zojuist opgeslagen wijziging (Firestore's
    // onSnapshot geeft ook je eigen schrijfacties terug) — setLatLng()/setRadius() dan
    // opnieuw aanroepen, ook met identieke waarden, bleek Geoman's sleep/vergroot-
    // handvatten in de war te brengen zodat de cirkel daarna niet meer aan te passen was.
    const curLL = c.getLatLng();
    const newLL = L.latLng(doc.lat, doc.lng);
    const movedMeters = curLL.distanceTo(newLL);
    const radiusDiff = Math.abs(c.getRadius() - (doc.radius||150));
    const isActivelyDragging = !!c.pm?.dragging?.();
    if(!isActivelyDragging && (movedMeters > 0.5 || radiusDiff > 0.5)){
      c.setLatLng(newLL);
      c.setRadius(doc.radius||150);
    }
    c._meta.color = doc.color||'#dc2626';
    c._meta.demo = doc.demo===true;
    c._meta.actieId = doc.actieId||null; // Fix 329
  }
  _updateSearchCircleGroupVisibility();
}
function deleteSearchCircleFromCloudLocal(id){
  const c = allSearchCircles.find(x=>x._meta?.id===id);
  if(c){ searchCircleGroup.removeLayer(c); allSearchCircles = allSearchCircles.filter(x=>x!==c); }
}
function _updateSearchCircleGroupVisibility(){
  if(_actieId){ // Fix 329: alleen tijdens een opsporingsactie, en alleen de cirkels van die actie
    searchCircleGroup.addTo(map);
    // Fix 278: nu de laag zeker op de kaart staat, editing (opnieuw) inschakelen.
    allSearchCircles.forEach(c => {
      if(_inActie(c._meta)){ if(!searchCircleGroup.hasLayer(c)) searchCircleGroup.addLayer(c); _enableSearchCircleEditing(c); }
      else { try{ c.pm?.disable(); }catch{} searchCircleGroup.removeLayer(c); }
    });
  } else {
    allSearchCircles.forEach(c => { try{ c.pm?.disable(); }catch{} });
    map.removeLayer(searchCircleGroup);
  }
}

// ======================= Fix 329: opsporingsacties =======================
// Een opsporingsactie start vanuit een lokpot en krijgt een datum en tijd (op één dag
// kunnen er meerdere zijn). Vlaggetjes, vrijwilliger-pins en zoekcirkels horen bij één
// actie en zijn alleen binnen die actie zichtbaar. Extra lokpotten kunnen aan de actie
// worden toegevoegd. Afronden legt de uitkomst vast (voor de overzichten) en wist de
// signalen van de actie. De opsporingsmodus (filter) toont alle zichtlijnen, geen signalen.
const allActies = new Map();
let _actieId = null;
const ACTIE_MAX_POTS = 10;
const ACTIE_RESULTS = { nest: 'Nest gevonden', geen_nest: 'Geen nest gevonden', gestopt: 'Gestopt zonder resultaat' };
function _curActie(){ return _actieId ? (allActies.get(_actieId) || null) : null; }
function _actiePotIds(){ const a = _curActie(); return a?.potIds?.length ? a.potIds : (_potFocusId ? [_potFocusId] : []); }
function _inActie(meta){ return !!_actieId && meta?.actieId === _actieId; }
function _myName(){ return String(_currentDisplayName || auth.currentUser?.displayName || auth.currentUser?.email || '').slice(0, 100); }
function _fmtActieTime(iso){
  try { const d = new Date(iso); if (isNaN(d)) return '';
    return d.toLocaleDateString('nl-NL', { day:'numeric', month:'short' }) + ' ' + d.toLocaleTimeString('nl-NL', { hour:'2-digit', minute:'2-digit' });
  } catch { return ''; }
}
function _saveActie(a){
  const doc = { id: a.id, potIds: a.potIds.slice(0, ACTIE_MAX_POTS), startedAt: a.startedAt, startedBy: a.startedBy || '', open: a.open !== false };
  ['closedAt', 'closedBy', 'result', 'nFlags', 'nPins', 'nCircles'].forEach(k => { if (a[k] !== undefined) doc[k] = a[k]; });
  if (Array.isArray(a.zenderLog)) doc.zenderLog = a.zenderLog.slice(-200); // Fix 335
  if (Array.isArray(a.lineIds)) doc.lineIds = a.lineIds.filter(x => typeof x === 'string').slice(0, 20); // Fix 368
  if (_isDemoAccount()) doc.demo = true;
  saveActieToCloud(doc).catch(() => alert('Opslaan van de opsporing is mislukt. Controleer je verbinding en probeer het opnieuw.'));
}
function _openActieForPot(potId){
  return [...allActies.values()]
    .filter(a => a.open !== false && (a.potIds || []).includes(potId))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0] || null;
}
// Loopt er al een opsporing waar deze pot bij hoort? Dan doe je daaraan mee; anders start een nieuwe.
let _helpOpenSection = null; // Fix 371: help openen op een bepaald stuk (vanuit kaartjes)
function _helpBtn(section, dark){ // klein ?-knopje voor in een kaartje
  const b = document.createElement('button'); b.type = 'button'; b.textContent = '?'; b.setAttribute('aria-label', 'Uitleg');
  b.style.cssText = 'width:30px;height:30px;border-radius:50%;flex:none;cursor:pointer;font-weight:800;font-size:15px;line-height:1;'
    + (dark ? 'border:0;background:rgba(255,255,255,.2);color:#fff' : 'border:1px solid #cbd5e1;background:#fff;color:#0aa879');
  b.addEventListener('click', (e) => { e.stopPropagation(); _helpOpenSection?.(section); });
  return b;
}
let _pendingActieLineIds = null; // Fix 368: gekozen zichtlijnen voor een nieuwe actie
function _startOrJoinActie(potId){
  let a = _openActieForPot(potId);
  if (!a) {
    a = { id: genId('actie'), potIds: [potId], startedAt: new Date().toISOString(), startedBy: _myName(), open: true };
    if (Array.isArray(_pendingActieLineIds)) a.lineIds = _pendingActieLineIds.slice(0, 20);
    _pendingActieLineIds = null;
    allActies.set(a.id, a);
    if (canWrite()) _saveActie(a);
  }
  return a.id;
}
function upsertActieFromCloud(doc){
  allActies.set(doc.id, { ...doc, potIds: Array.isArray(doc.potIds) ? doc.potIds.filter(x => typeof x === 'string') : [],
    lineIds: Array.isArray(doc.lineIds) ? doc.lineIds.filter(x => typeof x === 'string') : [], // Fix 368
    zenderLog: Array.isArray(doc.zenderLog) ? doc.zenderLog : [] });
  refreshAllMarkerIcons(); // Fix 335: zenderstatus op de lokpot voor iedereen
  if (doc.id !== _actieId) return;
  if (doc.open === false) {
    _setPotFocus(null);
    alert('Deze opsporing is afgerond' + (doc.closedBy ? ' door ' + String(doc.closedBy).slice(0, 100) : '') + '.');
    return;
  }
  _refreshActieView();
}
function deleteActieFromCloudLocal(id){
  allActies.delete(id);
  if (id === _actieId) _setPotFocus(null);
}
function _refreshActieView(){
  applyFilters();
  refreshAllMarkerIcons(); // Fix 333: ster op de startpot
  _updatePotFocusBanner();
  _updateSearchCircleGroupVisibility();
}
function _actieSheet(title, intro, helpKey){
  document.getElementById('actie-sheet')?.remove();
  const ov = document.createElement('div'); ov.id = 'actie-sheet';
  ov.style.cssText = 'position:fixed;inset:0;z-index:3000;background:rgba(15,23,42,.45);display:flex;align-items:flex-end;justify-content:center';
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;width:100%;max-width:440px;max-height:80dvh;overflow:auto;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));font-family:inherit';
  const h = document.createElement('div'); h.style.cssText = 'font-weight:700;font-size:16px;margin-bottom:4px;color:#0f172a;display:flex;align-items:center;justify-content:space-between;gap:8px';
  const ht = document.createElement('span'); ht.textContent = title; h.appendChild(ht);
  if (helpKey !== null) h.appendChild(_helpBtn(helpKey || (title === 'Zichtlijn' ? 'help-k-zichtlijn' : 'help-k-opsporing'))); // Fix 371 (Fix 378: null = geen ?)
  const p = document.createElement('div'); p.style.cssText = 'font-size:13px;color:#64748b;margin-bottom:10px;line-height:1.4'; p.textContent = intro;
  card.append(h, p); ov.appendChild(card);
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  document.body.appendChild(ov);
  const btn = (label, primary, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.style.cssText = 'width:100%;margin-top:8px;height:46px;border-radius:10px;font-weight:700;font-size:15px;cursor:pointer;'
      + (primary ? 'border:0;background:#0aa879;color:#fff' : 'border:1px solid #cbd5e1;background:#fff;color:#334155');
    b.addEventListener('click', fn); card.appendChild(b); return b;
  };
  return { ov, card, btn };
}
// Fix 335: gezenderde hoornaar terug op de pot / weer vertrokken — per pot, in de actie
function _zenderButtons(){
  return `<button data-act="zender_terug">📡 Zenderhoornaar is terug op de pot</button>`
       + `<button data-act="zender_weg">🛫 Zenderhoornaar is vertrokken</button>`;
}
// laatste zendermelding voor deze pot in een lopende opsporing (of null)
function _zenderState(potId){
  let best = null;
  // Fix 337: alleen zichtbaar zolang jij in de opsporing zit (daarna verborgen)
  const cur = _curActie();
  for (const a of (cur ? [cur] : [])) {
    if (a.open === false || !(a.potIds || []).includes(potId)) continue;
    for (const e of (a.zenderLog || [])) {
      if (e && e.potId === potId && (e.state === 'terug' || e.state === 'weg') && (!best || String(e.at) > String(best.at))) best = e;
    }
  }
  return best;
}
function _zenderBadgeHtml(potId){
  const e = _zenderState(potId); if (!e) return '';
  const d = new Date(e.at); if (isNaN(d)) return '';
  const t = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  return e.state === 'terug'
    ? `<span class="hz-zender-sit" aria-hidden="true">${IMG.hoornaar_zit}</span><span class="hz-zender-badge hz-zender-terug">📡 terug ${t}</span>` // Fix 336: hoornaar zit op de pot
    : `<span class="hz-zender-badge hz-zender-weg">🛫 weg ${t}</span>`;
}
// Fix 336: wegvliegende hoornaar op de (nieuwste) zichtlijn van een pot waarvan de
// zenderhoornaar net vertrokken is. Eén laag, opnieuw opgebouwd bij elke wijziging.
const zenderFlyGroup = L.layerGroup();
function _latestLineOfPot(potId){
  const ls = allLines.filter(l => l._meta?.potId === potId && l.getLatLngs().length >= 2);
  const t = (l) => { const m = l._meta || {}; const c = _toMs(m.createdAt); return Number.isFinite(c) ? c : (Date.parse(m.date || '') || 0); };
  return ls.sort((a, b) => t(b) - t(a))[0] || null;
}
let _zenderFlyBound = false;
function _updateZenderFlyers(){
  if (!map) return;
  if (!_zenderFlyBound) { map.on('zoomend', () => { try { _updateZenderFlyers(); } catch {} }); _zenderFlyBound = true; }
  zenderFlyGroup.clearLayers();
  allMarkers.forEach(m => {
    const meta = m._meta || {};
    if (meta.type !== 'lokpot' || !meta.potId || !markersGroup.hasLayer(m)) return;
    const e = _zenderState(meta.potId);
    if (!e || e.state !== 'weg') return;
    const line = _latestLineOfPot(meta.potId); if (!line || !linesGroup.hasLayer(line)) return; // alleen als de zichtlijn zelf zichtbaar is
    const ll = line.getLatLngs(); const a = ll[0], b = ll[ll.length - 1];
    const f = 0.5; // halverwege de zichtlijn
    const pos = L.latLng(a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f);
    const y = Math.sin((b.lng - a.lng) * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180);
    const x = Math.cos(a.lat * Math.PI / 180) * Math.sin(b.lat * Math.PI / 180) - Math.sin(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.cos((b.lng - a.lng) * Math.PI / 180);
    const brg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    const icon = L.divIcon({ className: '', iconSize: [30, 36], iconAnchor: [15, 18],
      html: `<div class="hz-zender-fly" style="transform:rotate(${brg.toFixed(0)}deg)">${IMG.hoornaar_full}</div>` });
    L.marker(pos, { icon, interactive: false, keyboard: false }).addTo(zenderFlyGroup);
  });
  if (!map.hasLayer(zenderFlyGroup)) zenderFlyGroup.addTo(map);
}
function _logZender(potId, state){
  const cur = _curActie(); if (!cur || !potId) return;
  cur.zenderLog = [...(cur.zenderLog || []), { potId, state, at: new Date().toISOString(), by: _myName() }].slice(-200);
  _saveActie(cur); _refreshActieView();
}

// Fix 333: knoppen in het menu van een lokpot, afhankelijk van de lopende opsporing
function _potActieButtons(pid, isFocused){
  const a = _curActie();
  if(!_potFocusId || !a) return `<button data-act="pot_acties">🎯 Opsporing…</button>`; // Fix 368: één keuze — overzicht met 'Nieuwe opsporingsactie'
  if(pid === a.potIds[0]) return (canWrite() ? _zenderButtons() : '') + `<button data-act="pot_focus">🎯 Opsporing stoppen</button>`;
  if(a.potIds.includes(pid)) return canWrite() ? _zenderButtons() + `<button data-act="actie_remove">➖ Uit deze opsporing halen</button>` : '';
  const inOther = [...allActies.values()].some(x => x.id !== a.id && x.open !== false && (x.potIds || []).includes(pid));
  if(inOther) return `<div style="font-size:12px;color:#64748b;padding:6px 10px">Hoort bij een andere opsporing</div>`;
  return canWrite() ? `<button data-act="actie_add">➕ Toevoegen aan deze opsporing</button>` : '';
}

// Fix 332: adres per lokpot (Nominatim, max. 1 per seconde, onthouden in deze sessie)
const _potAddrCache = new Map();
let _addrQueue = Promise.resolve();
function _potAddress(potId, latlng){
  if (_potAddrCache.has(potId)) return Promise.resolve(_potAddrCache.get(potId));
  const job = _addrQueue.then(async () => {
    if (_potAddrCache.has(potId)) return _potAddrCache.get(potId);
    const a = await _swLookupAddress(latlng);
    _potAddrCache.set(potId, a || '');
    await new Promise(r => setTimeout(r, 1100));
    return a || '';
  });
  _addrQueue = job.catch(() => '');
  return job;
}
function _zoomToActiePots(){
  const ids = _actiePotIds();
  const lls = allMarkers.filter(m => m._meta?.type === 'lokpot' && ids.includes(m._meta.potId)).map(m => m.getLatLng());
  if (lls.length > 1) map.fitBounds(L.latLngBounds(lls), { padding: [60, 60], maxZoom: 16 });
  else if (lls.length === 1) map.setView(lls[0], Math.max(map.getZoom(), 15));
}
const ACTIE_POT_RADIUS_M = 5000;
function _openActiePotsModal(){
  const a = _curActie(); if (!a) return;
  const { ov, card, btn } = _actieSheet('Lokpotten in deze opsporing',
    'De opsporing loopt al. Wil je ook vanuit een andere lokpot zoeken? Vink die pot aan: hij komt dan op de kaart, met zijn zichtlijnen. Hieronder staan de potten binnen 5 km.');
  const startM = allMarkers.find(m => m._meta?.type === 'lokpot' && m._meta.potId === a.potIds[0]);
  const ref = startM ? startM.getLatLng() : null;
  const pots = allMarkers.filter(m => m._meta?.type === 'lokpot' && m._meta.potId)
    .map(m => ({ m, d: ref ? ref.distanceTo(m.getLatLng()) : 0 }))
    .filter(x => x.d <= ACTIE_POT_RADIUS_M || a.potIds.includes(x.m._meta.potId))
    .sort((x, y) => x.d - y.d).slice(0, 15);
  if (pots.length <= 1) {
    const e = document.createElement('div'); e.style.cssText = 'font-size:13px;color:#64748b;padding:8px 4px';
    e.textContent = 'Er zijn geen andere lokpotten binnen 5 km.'; card.appendChild(e);
  }
  pots.forEach(({ m, d }) => {
    const pid = m._meta.potId, isStart = pid === a.potIds[0];
    const inOther = !a.potIds.includes(pid) && [...allActies.values()].some(x => x.id !== a.id && x.open !== false && (x.potIds || []).includes(pid));
    const nLines = allLines.filter(l => l._meta?.potId === pid).length;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:12px;padding:10px 4px;border-top:1px solid #f1f5f9;cursor:pointer;color:#1e293b';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.style.cssText = 'width:24px;height:24px;flex:none';
    cb.checked = a.potIds.includes(pid); cb.disabled = isStart || inOther || !canWrite();
    const txt = document.createElement('div'); txt.style.cssText = 'display:flex;flex-direction:column;gap:2px;min-width:0';
    const dist = d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km';
    const l1 = document.createElement('div'); l1.style.cssText = 'font-size:15px;font-weight:600';
    l1.textContent = isStart ? 'Startpot' : 'Lokpot op ' + dist;
    const addr = document.createElement('div'); addr.style.cssText = 'font-size:13px;color:#334155';
    addr.textContent = 'Adres opzoeken…';
    const l3 = document.createElement('div'); l3.style.cssText = 'font-size:12px;color:#64748b';
    l3.textContent = (nLines ? nLines + (nLines === 1 ? ' zichtlijn' : ' zichtlijnen') : 'nog geen zichtlijnen')
      + (m._meta.date ? ' · ' + m._meta.date : '') + (m._meta.by ? ' · ' + m._meta.by : '')
      + (inOther ? ' · hoort bij een andere opsporing' : '');
    txt.append(l1, addr, l3);
    _potAddress(pid, m.getLatLng()).then(t => { addr.textContent = t || 'Adres onbekend'; });
    cb.addEventListener('change', () => {
      const cur = _curActie(); if (!cur) { ov.remove(); return; }
      if (cb.checked) {
        if (cur.potIds.length >= ACTIE_MAX_POTS) { cb.checked = false; alert('Er kunnen maximaal ' + ACTIE_MAX_POTS + ' lokpotten in één opsporing.'); return; }
        if (!cur.potIds.includes(pid)) cur.potIds = [...cur.potIds, pid];
      } else cur.potIds = cur.potIds.filter(x => x !== pid);
      _saveActie(cur); _refreshActieView();
    });
    row.append(cb, txt); card.appendChild(row);
  });
  btn('Klaar — toon op de kaart', true, () => { ov.remove(); _zoomToActiePots(); });
}
// Fix 337: overzicht van lopende en de laatst afgeronde opsporingsactie, met 'Actie vervolgen'
function _openActieOverview(potId){
  // Fix 338: met potId alleen de acties waar deze lokpot bij hoort(de)
  const all = [...allActies.values()].filter(a => a && a.startedAt && (!potId || (a.potIds || []).includes(potId)))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  const open = all.filter(a => a.open !== false);
  const lastClosed = all.find(a => a.open === false);
  const { ov, card, btn } = _actieSheet(potId ? 'Opsporing — deze lokpot' : 'Opsporingsacties',
    (potId && !all.length) ? 'Deze lokpot heeft dit jaar nog geen opsporingsacties.' :
    open.length ? 'Lopende acties staan bovenaan. Met "Actie vervolgen" doe je weer mee: je ziet dan de vlaggetjes, pins, cirkels en zenderhoornaar van die actie.'
                : (potId ? 'Er loopt nu geen opsporing bij deze pot.' : 'Er loopt nu geen opsporing. Kies een lokpot › Opsporing… › Nieuwe opsporingsactie.'));
  // Fix 368: nieuwe actie starten vanuit het overzicht (één tegelijk per pot)
  if (potId && canWrite()) {
    const nb = document.createElement('button'); nb.type = 'button'; nb.textContent = '➕ Nieuwe opsporingsactie';
    nb.style.cssText = 'width:100%;height:46px;border:0;border-radius:10px;background:#0aa879;color:#fff;font-weight:700;font-size:15px;cursor:pointer;margin-top:4px';
    nb.addEventListener('click', () => {
      ov.remove();
      const cur = _openActieForPot(potId);
      if (!cur) { _openNewActieModal(potId); return; }
      // Fix 369: er loopt al een actie bij deze pot — eerst die afronden (één tegelijk)
      if (!confirm('Bij deze pot loopt nog een opsporing (' + _fmtActieTime(cur.startedAt) + '). Die rond je eerst af; daarna start je de nieuwe. Doorgaan?')) return;
      if (_actieId !== cur.id) { _actieId = null; _potFocusId = null; _setPotFocus(cur.potIds?.[0] || potId); }
      _openActieCloseModal(() => _openNewActieModal(potId));
    });
    card.appendChild(nb);
  }
  const potExists = (pid) => allMarkers.some(m => m._meta?.type === 'lokpot' && m._meta.potId === pid);
  const cardFor = (a) => {
    const box = document.createElement('div');
    box.style.cssText = 'border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;margin-top:8px;display:flex;flex-direction:column;gap:4px';
    const h = document.createElement('div'); h.style.cssText = 'font-weight:700;font-size:14px;color:#0f172a';
    const n = (a.potIds || []).length;
    h.textContent = '🎯 ' + _fmtActieTime(a.startedAt) + ' · ' + n + (n === 1 ? ' pot' : ' potten');
    const l2 = document.createElement('div'); l2.style.cssText = 'font-size:12px;color:#64748b';
    l2.textContent = 'Gestart door ' + (a.startedBy || 'onbekend');
    const l3 = document.createElement('div'); l3.style.cssText = 'font-size:13px;font-weight:600;color:' + (a.open === false ? '#475569' : '#047857');
    l3.textContent = a.open === false
      ? 'Afgerond: ' + (ACTIE_RESULTS[a.result] || 'onbekend') + (a.closedAt ? ' (' + _fmtActieTime(a.closedAt) + ')' : '')
      : (a.id === _actieId ? 'Loopt — je doet mee' : 'Loopt nog');
    box.append(h, l2, l3);
    // Fix 368: gekozen zichtlijnen van deze actie
    const ls = (a.lineIds || []).map(id => allLines.find(l => l._meta?.id === id)).filter(Boolean);
    if (ls.length) {
      const lw = document.createElement('div'); lw.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px';
      ls.forEach(l => lw.appendChild(_lineChip(l._meta)));
      box.appendChild(lw);
    }
    const last = (a.zenderLog || []).filter(e => e && (e.state === 'terug' || e.state === 'weg'))
      .sort((x, y) => String(y.at).localeCompare(String(x.at)))[0];
    if (last) {
      const l4 = document.createElement('div'); l4.style.cssText = 'font-size:12px;color:#334155';
      const t = new Date(last.at); const tt = isNaN(t) ? '' : t.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
      l4.textContent = (last.state === 'terug' ? '📡 Zenderhoornaar terug op de pot ' : '🛫 Zenderhoornaar vertrokken ') + tt;
      box.appendChild(l4);
    }
    if (a.open !== false && a.id !== _actieId) {
      const pid = (a.potIds || []).find(potExists);
      const b = document.createElement('button'); b.type = 'button';
      b.textContent = pid ? 'Actie vervolgen' : 'Lokpotten van deze actie bestaan niet meer';
      b.disabled = !pid;
      b.style.cssText = 'margin-top:6px;height:42px;border:0;border-radius:8px;font-weight:700;font-size:14px;cursor:pointer;background:' + (pid ? '#0aa879' : '#cbd5e1') + ';color:#fff';
      b.addEventListener('click', () => {
        ov.remove();
        _actieId = null; _potFocusId = null;
        const start = (a.potIds || []).includes(a.potIds[0]) && potExists(a.potIds[0]) ? a.potIds[0] : pid;
        _setPotFocus(start);
        _zoomToActiePots();
      });
      box.appendChild(b);
    }
    card.appendChild(box);
  };
  open.forEach(cardFor);
  if (lastClosed) {
    const t = document.createElement('div'); t.style.cssText = 'font-size:12px;font-weight:700;color:#64748b;margin-top:14px';
    t.textContent = 'Laatst afgerond'; card.appendChild(t);
    cardFor(lastClosed);
  }
  btn('Sluiten', false, () => ov.remove());
}

// Fix 368: klein label voor een zichtlijn (kleur, naam, afstand) — alles via textContent
function _lineChip(meta){
  const c = document.createElement('span'); c.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#334155;border:1px solid #e2e8f0;border-radius:12px;padding:2px 8px;background:#f8fafc';
  const dot = document.createElement('span'); dot.style.cssText = 'width:10px;height:10px;border-radius:50%;border:1px solid #94a3b8;background:' + (/^#[0-9a-fA-F]{3,8}$/.test(meta?.color || '') ? meta.color : '#ffcc00');
  const t = document.createElement('span'); t.textContent = (meta?.markName ? meta.markName + ' · ' : '') + (Number(meta?.distance) || 0) + ' m';
  c.append(dot, t); return c;
}
// Fix 368: nieuwe opsporingsactie — kies de zichtlijnen (gemerkte hoornaars) waarmee je zoekt
function _openNewActieModal(potId, editActie){
  if (!canWrite() || !potId) return;
  if (!editActie && _openActieForPot(potId)) { _openActieOverview(potId); return; }
  const potSet = new Set(editActie ? (editActie.potIds || []) : [potId]); // Fix 369: bij wijzigen alle potten van de actie
  const lines = allLines.filter(l => potSet.has(l._meta?.potId))
    .sort((a, b) => ((b._meta?.zenderKandidaat === true) - (a._meta?.zenderKandidaat === true)) || (_lineScore(b._meta) - _lineScore(a._meta)));
  const { ov, card, btn } = _actieSheet(editActie ? 'Zichtlijnen van deze opsporing' : 'Nieuwe opsporingsactie',
    lines.length ? (editActie ? 'Alleen de aangevinkte zichtlijnen staan tijdens deze opsporing op de kaart. Niets aangevinkt = alle lijnen van de potten.'
                              : 'Kies de zichtlijnen (gemerkte hoornaars) waarmee je gaat zoeken. Kandidaten en betrouwbare lijnen staan bovenaan en zijn al aangevinkt.')
                 : 'Deze pot heeft nog geen zichtlijnen. Je kunt de opsporing toch starten.');
  const picks = new Set(editActie ? (editActie.lineIds || [])
    : lines.filter(l => l._meta?.zenderKandidaat === true || _lineScore(l._meta) > 0).map(l => l._meta.id));
  lines.forEach(l => {
    const m = l._meta || {};
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px 12px;margin-top:6px;border:1px solid #e2e8f0;border-radius:10px;cursor:pointer;background:#fff';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = picks.has(m.id); cb.style.cssText = 'width:22px;height:22px;accent-color:#0aa879;flex:none';
    cb.addEventListener('change', () => { if (cb.checked) picks.add(m.id); else picks.delete(m.id); });
    const dot = document.createElement('span'); dot.style.cssText = 'width:18px;height:18px;border-radius:50%;border:1px solid #94a3b8;flex:none;background:' + (/^#[0-9a-fA-F]{3,8}$/.test(m.color || '') ? m.color : '#ffcc00');
    const txt = document.createElement('div'); txt.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column';
    const t1 = document.createElement('span'); t1.style.cssText = 'font-size:14px;font-weight:700;color:#0f172a'; t1.textContent = m.markName || 'Zonder naam';
    const sc = _lineScore(m);
    const t2 = document.createElement('span'); t2.style.cssText = 'font-size:12px;color:#64748b';
    t2.textContent = (Number(m.distance) || 0) + ' m' + (sc ? ' · 👍' + sc : '') + (m.zenderKandidaat === true ? ' · 📡 kandidaat' : '') + (m.hornetSize ? ' · ' + (HORNET_SIZES[m.hornetSize] || '') : '');
    txt.append(t1, t2); row.append(cb, dot, txt); card.appendChild(row);
  });
  if (editActie) {
    btn('Opslaan', true, () => {
      ov.remove();
      editActie.lineIds = [...picks].filter(id => lines.some(l => l._meta?.id === id)).slice(0, 20);
      _saveActie(editActie); _refreshActieView();
    });
    btn('Annuleren', false, () => ov.remove());
    return;
  }
  btn('🎯 Start opsporing', true, () => {
    ov.remove();
    _pendingActieLineIds = [...picks];
    _setPotFocus(potId);
    _pendingActieLineIds = null;
  });
  btn('Terug', false, () => { ov.remove(); _openActieOverview(potId); });
}

function _openActieCloseModal(after){
  const a = _curActie(); if (!a) return;
  const { ov, btn } = _actieSheet('Opsporing afronden',
    'Wat is de uitkomst? Daarna worden de vlaggetjes, pins en zoekcirkels van deze opsporing gewist. De uitkomst komt in het overzicht.');
  Object.entries(ACTIE_RESULTS).forEach(([key, label], i) => btn(label, i === 0, () => {
    ov.remove();
    _askStillKandidaat(a, () => { _closeActie(key); if (typeof after === 'function') after(); }); // Fix 369
  }));
  btn('Terug', false, () => ov.remove());
}
// Fix 369: bij afronden per gekozen zichtlijn vragen of de hoornaar nog kandidaat is
function _askStillKandidaat(a, done){
  const lines = (a.lineIds || []).map(id => allLines.find(l => l._meta?.id === id)).filter(Boolean);
  if (!lines.length || !canWrite()) { done(); return; }
  const { ov, card, btn } = _actieSheet('Nog kandidaat voor een zenderactie?',
    'Vink aan welke gemerkte hoornaars nog kandidaat zijn. Dat kan als er meerdere richtingen zijn.');
  const want = new Map(lines.map(l => [l._meta.id, l._meta.zenderKandidaat === true]));
  lines.forEach(l => {
    const m = l._meta;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px 12px;margin-top:6px;border:1px solid #e2e8f0;border-radius:10px;cursor:pointer;background:#fff';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = want.get(m.id); cb.style.cssText = 'width:22px;height:22px;accent-color:#0aa879;flex:none';
    cb.addEventListener('change', () => want.set(m.id, cb.checked));
    row.append(cb, _lineChip(m), document.createTextNode(' 📡 nog kandidaat'));
    card.appendChild(row);
  });
  btn('Afronden', true, () => {
    ov.remove();
    const by = _myName();
    lines.forEach(l => {
      const m = l._meta, on = want.get(m.id);
      if ((m.zenderKandidaat === true) === on) return;
      Object.assign(m, { zenderKandidaat: on, kandidaatBy: by, kandidaatAt: new Date().toISOString() });
      _refreshLineLabel(l);
      patchLineInCloud(m.id, { zenderKandidaat: on, kandidaatBy: by, kandidaatAt: serverTimestamp() }).catch(() => {});
    });
    _schedulePotIconRefresh();
    done();
  });
  btn('Terug', false, () => ov.remove());
}
function _closeActie(result){
  const a = _curActie(); if (!a) return;
  const flags = allMarkers.filter(m => m._meta?.type === 'vlag' && m._meta.actieId === a.id);
  const pins  = allMarkers.filter(m => m._meta?.type === 'vpin' && m._meta.actieId === a.id);
  const circles = allSearchCircles.filter(c => c._meta?.actieId === a.id);
  Object.assign(a, { open: false, closedAt: new Date().toISOString(), closedBy: _myName(), result,
    nFlags: flags.length, nPins: pins.length, nCircles: circles.length });
  [...flags, ...pins].forEach(m => { const id = m._meta?.id; deleteMarkerAndAssociations(m); if (id) deleteMarkerFromCloud(id); });
  circles.forEach(c => {
    try { c.pm?.disable(); } catch {}
    searchCircleGroup.removeLayer(c);
    allSearchCircles = allSearchCircles.filter(x => x !== c);
    if (c._meta?.id) deleteSearchCircleFromCloud(c._meta.id);
  });
  _setPotFocus(null); // eerst de actie verlaten, dan pas opslaan (geen melding 'afgerond' aan jezelf)
  _saveActie(a);
  if (result === 'nest') alert('Opsporing afgerond. Vergeet niet het nest te melden met "' + TYPE_LABEL.nest + '".');
}

// ======================= Fix 340: val — type met icoon, koninginnen +1/−1 =======================
// Fix 342: glazen pot = hetzelfde icoon als in de pin van een val (pot op zijn kant, rode deksel).
// De iconen zijn vaste HTML uit de app zelf (geen gebruikersinvoer).
const VAL_TYPES = [['glazen pot', 'Glazen pot', iconHtml('val', 30)], ['ahembriox', 'Ahembriox', '🧪'], ['anders', 'Anders', '❓']];
// Fix 347: nesttype met iconen (embryonaal, primair, secundair, verlaten)
const NEST_TYPES = [['embryonaal', 'Embryonaal', NEST_TYPE_IMG.embryonaal], ['primair', 'Primair', NEST_TYPE_IMG.primair],
                    ['secundair', 'Secundair', NEST_TYPE_IMG.secundair], ['verlaten', 'Verlaten', NEST_TYPE_IMG.verlaten]];
function _renderValtypeIcons(readOnly){ _renderIconChoice('pm-valtype-icons', 'pm-valtype', VAL_TYPES, readOnly); }
// Algemene keuze met iconen; zet de waarde in het (verborgen) select. Iconen zijn vaste app-HTML.
function _renderIconChoice(boxId, selId, options, readOnly){
  const box = document.getElementById(boxId); const sel = document.getElementById(selId);
  if (!box || !sel) return;
  const VAL_TYPES = options;
  const draw = () => {
    box.replaceChildren();
    VAL_TYPES.forEach(([val, label, icon]) => {
      const on = sel.value === val;
      const b = document.createElement('button'); b.type = 'button'; b.disabled = !!readOnly;
      b.style.cssText = 'flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 4px;border-radius:10px;font-size:12px;font-weight:600;cursor:pointer;'
        + (on ? 'border:2px solid #0aa879;background:#ecfdf5;color:#047857' : 'border:2px solid #e2e8f0;background:#fff;color:#334155') + (readOnly && !on ? ';opacity:.45' : '');
      const i = document.createElement('span'); i.style.cssText = 'font-size:26px;height:38px;display:flex;align-items:center'; i.innerHTML = icon; // vaste app-HTML (Fix 342)
      const t = document.createElement('span'); t.textContent = label;
      b.append(i, t);
      b.addEventListener('click', () => { sel.value = on ? '' : val; draw(); });
      box.appendChild(b);
    });
  };
  draw();
}
function _renderValCatch(marker, slot){
  document.getElementById('pm-valcatch')?.remove();
  const m = marker?._meta; if (!m || m.type !== 'val' || !m.id || !slot) return;
  const box = document.createElement('section'); box.id = 'pm-valcatch'; box.className = 'pm-sec';
  const h = document.createElement('div'); h.className = 'pm-sec-h'; h.textContent = '👑 Koninginnen gevangen';
  const row = document.createElement('div'); row.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:18px;margin:6px 0';
  const plus = document.createElement('button'); plus.type = 'button'; plus.textContent = '+1';
  plus.style.cssText = 'width:72px;height:52px;border-radius:12px;border:2px solid #0aa879;background:#fff;color:#047857;font-size:20px;font-weight:800;cursor:pointer';
  const num = document.createElement('div'); num.style.cssText = 'font-size:40px;font-weight:800;min-width:60px;text-align:center;color:#0f172a';
  row.append(num, plus);
  const list = document.createElement('div'); list.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:150px;overflow:auto;margin-top:4px';
  const hint = document.createElement('div'); hint.className = 'pm-hint'; hint.textContent = 'Verkeerd geteld? Tik op ✕ achter de regel.';
  const myName = () => (_currentDisplayName || '').slice(0, 100);
  // Fix 344: een foute telling herstel je met ✕ achter de regel (logt een −1 die naar die regel verwijst)
  const draw = () => {
    const total = Number(m.koninginnen) || 0;
    num.textContent = String(total);
    plus.disabled = !canWrite();
    list.replaceChildren();
    const log = (Array.isArray(m.catchLog) ? m.catchLog : []).filter(e => e && (e.delta === 1 || e.delta === -1));
    const removed = new Set(log.filter(e => e.delta === -1 && typeof e.ref === 'string').map(e => e.ref));
    const shown = log.filter(e => e.delta === 1 || typeof e.ref !== 'string') // oude −1-regels zonder verwijzing tonen we als correctie
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (!shown.length) { const e = document.createElement('div'); e.className = 'pm-hint'; e.textContent = 'Nog geen vangsten gemeld.'; list.appendChild(e); }
    shown.forEach(e => {
      const gone = e.delta === 1 && removed.has(e.at);
      const r = document.createElement('div'); r.style.cssText = 'font-size:12px;display:flex;align-items:center;gap:8px;color:' + (gone ? '#94a3b8' : '#334155') + (gone ? ';text-decoration:line-through' : '');
      const d = document.createElement('span'); d.style.cssText = 'min-width:118px;color:' + (gone ? '#94a3b8' : '#64748b'); d.textContent = _fmtWhen(e.at) || '';
      const v = document.createElement('span'); v.style.cssText = 'font-weight:700;min-width:22px;color:' + (gone ? '#94a3b8' : e.delta > 0 ? '#047857' : '#b91c1c'); v.textContent = e.delta > 0 ? '+1' : '−1';
      const w = document.createElement('span'); w.style.flex = '1'; w.textContent = String(e.by || '').slice(0, 100) + (e.delta < 0 ? ' (correctie)' : '');
      r.append(d, v, w);
      if (e.delta === 1 && !gone && canWrite() && total > 0) {
        const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.title = 'Deze telling verwijderen';
        x.style.cssText = 'border:1px solid #fecaca;background:#fff;color:#b91c1c;border-radius:8px;width:30px;height:26px;font-weight:700;cursor:pointer';
        x.addEventListener('click', () => { if (confirm('Deze telling verwijderen?')) change(-1, e.at); });
        r.appendChild(x);
      }
      list.appendChild(r);
    });
  };
  const change = async (delta, ref) => {
    const total = Number(m.koninginnen) || 0;
    if (delta < 0 && total <= 0) return;
    const entry = { at: new Date().toISOString(), by: myName(), delta };
    if (ref) entry.ref = ref;
    const before = { koninginnen: m.koninginnen, catchLog: m.catchLog };
    m.koninginnen = total + delta; m.catchLog = [...(Array.isArray(m.catchLog) ? m.catchLog : []), entry];
    draw();
    try { await addValCatch(m.id, entry); _logAction('val', { note: delta > 0 ? '+1 koningin' : 'telling koningin verwijderd' }, marker); }
    catch { Object.assign(m, before); draw(); alert('Opslaan is niet gelukt. Probeer het later opnieuw.'); }
  };
  plus.addEventListener('click', () => change(1));
  draw();
  box.append(h, row, list, hint);
  slot.appendChild(box);
}

// ======================= Fix 339: gemerkte hoornaar op de zichtlijn =======================
// Iedereen in het gebied kan per zichtlijn stemmen of de gemerkte hoornaar betrouwbaar is
// (+1 / −1, één stem per persoon), de lijn kandidaat maken voor een zenderactie en de
// omvang van de hoornaar aangeven. De lokpot toont daarvan één icoontje.
const HORNET_SIZES = { groot: 'Groot', middel: 'Middel', klein: 'Klein' };
// Fix 341: 'betrouwbaar' = aantal betrouwbare metingen (met tijdstip en vliegtijd) op de lijn.
// Logboek met regels {id, at, by, sec, dist} (meting) en {id, at, by, del: <meting-id>} (vervallen).
function _lineMetingen(meta){
  const log = Array.isArray(meta?.metingLog) ? meta.metingLog : [];
  const gone = new Set(log.filter(e => e && typeof e.del === 'string').map(e => e.del));
  const all = log.filter(e => e && typeof e.id === 'string' && typeof e.del !== 'string' && Number.isFinite(e.sec));
  return { actief: all.filter(e => !gone.has(e.id)), vervallen: all.filter(e => gone.has(e.id)) };
}
function _lineScore(meta){ return _lineMetingen(meta).actief.length; }
function _lineReliable(meta){ return _lineScore(meta) >= 1; }
function _lineLabelText(meta){
  const sc = _lineScore(meta);
  // Fix 367: naam van de gemerkte hoornaar ervoor (ge-escaped: het label is HTML)
  const nm = String(meta?.markName || '').trim();
  return (nm ? escHtml(nm.slice(0, 40)) + ' · ' : '') + `${Number(meta?.distance) || 0} m` + (sc > 0 ? ` · 👍${sc}` : '') + (meta?.zenderKandidaat === true ? ' · 📡' : '');
}
function _refreshLineLabel(l){ if (l?._distLabel) l._distLabel.setContent(_lineLabelText(l._meta)); }
let _potIconTimer = null;
function _schedulePotIconRefresh(){ clearTimeout(_potIconTimer); _potIconTimer = setTimeout(() => { try { refreshAllMarkerIcons(); } catch {} }, 250); }
function _openLineHornetSheet(line){
  const m = line._meta || {}; if (!m.id) return;
  const uid = auth.currentUser?.uid;
  const myName = () => (_currentDisplayName || '').slice(0, 100);
  const { ov, card, btn } = _actieSheet('Zichtlijn', // Fix 363: één kaartje met alles
    'Metingen, kandidaat en omvang gaan over de gemerkte hoornaar van deze kleur; iedereen in het gebied kan dat bijwerken.');
  const body = document.createElement('div'); card.appendChild(body);
  const save = async (local, cloud) => {
    const before = {}; Object.keys(local).forEach(k => { before[k] = m[k]; });
    Object.assign(m, local); _refreshLineLabel(line); _schedulePotIconRefresh(); draw();
    try { await patchLineInCloud(m.id, cloud); }
    catch { Object.assign(m, before); _refreshLineLabel(line); _schedulePotIconRefresh(); draw(); alert('Opslaan is niet gelukt. Probeer het later opnieuw.'); }
  };
  const addMeting = async (entry) => { // Fix 341
    const before = m.metingLog;
    m.metingLog = [...(Array.isArray(m.metingLog) ? m.metingLog : []), entry];
    _refreshLineLabel(line); _schedulePotIconRefresh(); draw();
    try { await addLineMeting(m.id, entry); }
    catch { m.metingLog = before; _refreshLineLabel(line); _schedulePotIconRefresh(); draw(); alert('Opslaan is niet gelukt. Probeer het later opnieuw.'); }
  };
  const bstyle = (on, col) => 'flex:1;min-height:44px;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;'
    + (on ? `border:2px solid ${col};background:${col};color:#fff` : `border:2px solid ${col};background:#fff;color:${col}`);
  const sec = (title) => { const t = document.createElement('div'); t.style.cssText = 'font-size:13px;font-weight:700;color:#334155;margin:12px 0 6px'; t.textContent = title; body.appendChild(t); };
  const info = () => { const d = document.createElement('div'); d.style.cssText = 'font-size:12px;color:#64748b;margin-top:4px'; body.appendChild(d); return d; };
  function draw(){
    body.replaceChildren();
    const head = document.createElement('div'); head.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:14px;color:#0f172a';
    const sw = document.createElement('span'); sw.style.cssText = 'width:16px;height:16px;border-radius:50%;border:1px solid #94a3b8;flex:none;background:' + (/^#[0-9a-fA-F]{3,8}$/.test(m.color || '') ? m.color : '#ffcc00');
    const ht = document.createElement('span'); ht.textContent = 'Zichtlijn · ' + (Number(m.distance) || 0) + ' m';
    head.append(sw, ht); body.appendChild(head);
    if (m.markName) { const nmEl = document.createElement('div'); nmEl.style.cssText = 'font-size:15px;font-weight:700;color:#0f172a;margin-top:2px'; nmEl.textContent = '🐝 ' + m.markName; body.appendChild(nmEl); }
    // Fix 341: betrouwbare metingen
    const { actief, vervallen } = _lineMetingen(m);
    sec('👍 Betrouwbare metingen: ' + actief.length);
    const fmtSec = (x) => Math.floor(x / 60) + ':' + String(Math.round(x % 60)).padStart(2, '0') + ' min';
    const lst = document.createElement('div'); lst.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:140px;overflow:auto';
    const rowOf = (e, isGone) => {
      const r = document.createElement('div'); r.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;color:' + (isGone ? '#94a3b8' : '#334155') + (isGone ? ';text-decoration:line-through' : '');
      const t = document.createElement('span'); t.style.flex = '1';
      t.textContent = _fmtWhen(e.at) + ' · ' + fmtSec(e.sec) + ' · ≈ ' + (Number(e.dist) || 0) + ' m · ' + String(e.by || '').slice(0, 100);
      r.appendChild(t);
      if (!isGone && canWrite()) {
        const x = document.createElement('button'); x.type = 'button'; x.textContent = '−1'; x.title = 'Deze meting laten vervallen';
        x.style.cssText = 'border:1px solid #fecaca;background:#fff;color:#b91c1c;border-radius:8px;padding:3px 8px;font-weight:700;cursor:pointer';
        x.addEventListener('click', () => { if (confirm('Deze meting laten vervallen?')) addMeting({ id: genId('mt'), at: new Date().toISOString(), by: myName(), del: e.id }); });
        r.appendChild(x);
      }
      return r;
    };
    actief.slice().sort((p, q) => String(q.at).localeCompare(String(p.at))).forEach(e => lst.appendChild(rowOf(e, false)));
    vervallen.forEach(e => lst.appendChild(rowOf(e, true)));
    if (!actief.length && !vervallen.length) { const e = document.createElement('div'); e.className = 'pm-hint'; e.textContent = 'Nog geen metingen.'; lst.appendChild(e); }
    body.appendChild(lst);
    if (canWrite()) {
      const f = document.createElement('div'); f.style.cssText = 'display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;margin-top:8px;padding:8px;border:1px solid #e2e8f0;border-radius:10px';
      const lab = (txt, el) => { const l = document.createElement('label'); l.style.cssText = 'display:flex;flex-direction:column;font-size:11px;color:#64748b;gap:2px'; l.append(document.createTextNode(txt), el); return l; };
      const tIn = document.createElement('input'); tIn.type = 'time'; tIn.value = new Date().toTimeString().slice(0, 5); tIn.style.cssText = 'padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px';
      const mIn = document.createElement('input'); mIn.type = 'number'; mIn.min = '0'; mIn.max = '59'; mIn.inputMode = 'numeric'; mIn.placeholder = 'min'; mIn.style.cssText = 'width:58px;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px';
      const sIn = document.createElement('input'); sIn.type = 'number'; sIn.min = '0'; sIn.max = '59'; sIn.inputMode = 'numeric'; sIn.placeholder = 'sec'; sIn.style.cssText = mIn.style.cssText;
      const calc = document.createElement('div'); calc.style.cssText = 'font-size:12px;color:#047857;font-weight:600;min-width:70px';
      const secs = () => (Math.max(0, parseInt(mIn.value, 10) || 0) * 60) + Math.max(0, Math.min(59, parseInt(sIn.value, 10) || 0));
      const upd = () => { const x = secs(); calc.textContent = x ? '≈ ' + Math.round(x / _flightSecondsPerMeter) + ' m' : ''; };
      mIn.addEventListener('input', upd); sIn.addEventListener('input', upd);
      const add = document.createElement('button'); add.type = 'button'; add.textContent = '👍 +1 meting';
      add.style.cssText = 'height:40px;padding:0 12px;border:0;border-radius:8px;background:#0aa879;color:#fff;font-weight:700;cursor:pointer';
      add.addEventListener('click', () => {
        const x = secs(); if (!x) { alert('Vul de vliegtijd in (minuten en/of seconden).'); return; }
        const d = new Date(); const [hh, mm] = (tIn.value || '').split(':').map(n => parseInt(n, 10));
        if (Number.isFinite(hh) && Number.isFinite(mm)) d.setHours(hh, mm, 0, 0);
        addMeting({ id: genId('mt'), at: d.toISOString(), by: myName(), sec: x, dist: Math.round(x / _flightSecondsPerMeter) });
      });
      // Fix 367: minuten en seconden naast elkaar als één veld 'Vliegtijd'
      const vt = document.createElement('div'); vt.style.cssText = 'display:flex;align-items:center;gap:4px';
      const colon = document.createElement('span'); colon.textContent = ':'; colon.style.cssText = 'font-weight:700;color:#475569';
      vt.append(mIn, colon, sIn);
      f.append(lab('Tijdstip', tIn), lab('Vliegtijd (min : sec)', vt), calc, add);
      body.appendChild(f);
    }
    // kandidaat
    // Fix 362: één vinkje 'Kandidaat zenderactie' (rustiger dan Ja/Nee)
    const r2 = document.createElement('label'); r2.style.cssText = 'display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:10px;background:#fff;font-size:15px;font-weight:600;color:#1e293b;cursor:pointer';
    const kc = document.createElement('input'); kc.type = 'checkbox'; kc.checked = m.zenderKandidaat === true; kc.disabled = !canWrite();
    kc.style.cssText = 'width:22px;height:22px;accent-color:#0aa879;cursor:pointer';
    r2.append(kc, document.createTextNode('📡 Kandidaat zenderactie'));
    kc.addEventListener('change', () => { const on = kc.checked;
      save({ zenderKandidaat: on, kandidaatBy: myName(), kandidaatAt: new Date().toISOString() }, { zenderKandidaat: on, kandidaatBy: myName(), kandidaatAt: serverTimestamp() }); });
    body.appendChild(r2);
    if (m.kandidaatAt) info().textContent = (m.zenderKandidaat ? 'Aangezet' : 'Uitgezet') + ': ' + _fmtWhen(m.kandidaatAt) + (m.kandidaatBy ? ' door ' + m.kandidaatBy : '');
    // omvang
    sec('⚖️ Omvang hoornaar (kan hij een zender dragen?)');
    const r3 = document.createElement('div'); r3.style.cssText = 'display:flex;gap:8px';
    Object.entries(HORNET_SIZES).forEach(([k, lbl]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = lbl; b.style.cssText = bstyle(m.hornetSize === k, '#7c3aed');
      b.disabled = !canWrite();
      b.addEventListener('click', () => { if (m.hornetSize !== k) save({ hornetSize: k }, { hornetSize: k }); });
      r3.appendChild(b);
    });
    body.appendChild(r3);
    _drawMarkFields();
    _drawLineActions();
  }
  // Fix 367: kleur en naam van de gemerkte hoornaar — iedereen in het gebied
  function _setLineColor(hex){
    if (!/^#[0-9a-fA-F]{6}$/.test(hex) || String(m.color || '').toLowerCase() === hex.toLowerCase()) return;
    const before = m.color;
    setSightLineColor(line, hex, false); _refreshLineLabel(line); draw();
    const sid = line._sector?._meta?.id;
    Promise.all([patchLineInCloud(m.id, { color: hex }), sid ? patchSectorInCloud(sid, { color: hex }) : null])
      .catch(() => { setSightLineColor(line, before || '#ffcc00', false); draw(); alert('Kleur opslaan is niet gelukt.'); });
  }
  function _drawMarkFields(){
    if (!canWrite()) return;
    sec('🐝 Naam gemerkte hoornaar');
    const nr = document.createElement('div'); nr.style.cssText = 'display:flex;gap:8px';
    const ni = document.createElement('input'); ni.type = 'text'; ni.maxLength = 40; ni.value = m.markName || ''; ni.placeholder = 'Bijv. Groen 2 stippen';
    ni.style.cssText = 'flex:1;min-width:0;height:40px;border:1px solid #cbd5e1;border-radius:10px;padding:0 10px;font:inherit;font-size:15px';
    const nb = document.createElement('button'); nb.type = 'button'; nb.textContent = 'Opslaan'; nb.disabled = true; nb.style.opacity = '.5';
    nb.style.cssText += ';height:40px;padding:0 12px;border:0;border-radius:10px;background:#0aa879;color:#fff;font-weight:600;cursor:pointer';
    const clean = () => ni.value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    ni.addEventListener('input', () => { nb.disabled = clean() === (m.markName || ''); nb.style.opacity = nb.disabled ? '.5' : '1'; });
    const doSave = () => { const v = clean(); if (v === (m.markName || '')) return; save({ markName: v }, { markName: v }); };
    nb.addEventListener('click', doSave);
    ni.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !nb.disabled) { e.preventDefault(); doSave(); } });
    nr.append(ni, nb); body.appendChild(nr);
    sec('🎨 Kleur');
    const cr = document.createElement('div'); cr.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center';
    const cur = String(m.color || '').toLowerCase();
    SW_MARK_COLORS.forEach(([hex, lbl]) => {
      const d = document.createElement('button'); d.type = 'button'; d.title = lbl; d.setAttribute('aria-label', 'Kleur ' + lbl);
      const on = cur === hex.toLowerCase();
      d.style.cssText = `width:34px;height:34px;border-radius:50%;cursor:pointer;background:${hex};border:${on ? '3px solid #0f172a' : '2px solid #cbd5e1'};box-shadow:${on ? '0 0 0 2px #fff inset' : 'none'}`;
      d.addEventListener('click', () => _setLineColor(hex));
      cr.appendChild(d);
    });
    const more = document.createElement('button'); more.type = 'button'; more.textContent = 'Andere…';
    more.style.cssText = 'height:34px;padding:0 10px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;font-size:13px;cursor:pointer';
    more.addEventListener('click', () => openColorModal(m.color || '#ffcc00', (col) => _setLineColor(String(col).toLowerCase())));
    cr.appendChild(more); body.appendChild(cr);
  }
  // Fix 363: opmerking, verbergen, boog herstellen en verwijderen in hetzelfde kaartje
  function _drawLineActions(){
    const lEd = canModify(m, 'edit'), lDel = canModify(m, 'delete');
    if (lEd) {
      sec('📝 Opmerking');
      const ta = document.createElement('textarea'); ta.maxLength = 500; ta.rows = 2; ta.value = m.note || '';
      ta.style.cssText = 'width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:10px;padding:8px;font:inherit;font-size:14px';
      const sv = document.createElement('button'); sv.type = 'button'; sv.textContent = 'Opmerking opslaan'; sv.disabled = true;
      sv.style.cssText = 'margin-top:6px;height:36px;padding:0 12px;border-radius:10px;border:0;background:#0aa879;color:#fff;font-weight:600;cursor:pointer';
      ta.addEventListener('input', () => { sv.disabled = ta.value.trim() === (m.note || ''); sv.style.opacity = sv.disabled ? '.5' : '1'; });
      sv.style.opacity = '.5';
      sv.addEventListener('click', () => { m.note = ta.value.trim(); persistLine(line); sv.disabled = true; sv.style.opacity = '.5'; sv.textContent = '✓ Opgeslagen'; });
      body.append(ta, sv);
    } else if (canWrite()) {
      const d = document.createElement('div'); d.className = 'pm-hint'; d.style.marginTop = '10px';
      d.textContent = 'Opmerking en verwijderen kan alleen degene die de zichtlijn maakte (binnen een week) of de staf.';
      body.appendChild(d);
    }
    sec('⚙️ Overig');
    const ar = document.createElement('div'); ar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
    const ab = (txt, fn, danger) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
      b.style.cssText = 'flex:1;min-width:120px;min-height:40px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;background:#fff;'
        + (danger ? 'border:1px solid #fecaca;color:#b91c1c' : 'border:1px solid #cbd5e1;color:#334155');
      b.addEventListener('click', fn); ar.appendChild(b); };
    ab(_hiddenLineIds.has(m.id) ? '👁️ Weer tonen' : '🙈 Verbergen (alleen bij mij)', () => { ov.remove(); _toggleLineVisibility(line); });
    if (lEd) ab('🔧 Boog herstellen', () => { _fixLineSector(line); ov.remove(); });
    if (lDel) ab('🗑️ Verwijderen', () => { if (confirm('Deze zichtlijn verwijderen?')) { ov.remove(); deleteSightLine(line, true); } }, true);
    body.appendChild(ar);
  }
  draw();
  btn('Klaar', true, () => ov.remove());
}

// Fix 274: klein invoervenster voor het nummer — voor het plaatsen van een NIEUWE
// vrijwilliger-pin (existingMarker leeg), of het wijzigen van een bestaande
// (existingMarker meegegeven). Suggereert bij nieuw plaatsen automatisch het
// eerstvolgende vrije nummer.
function _openVpinNumberModal(latlng, existingMarker=null){
  const existing = document.getElementById('vpin-modal');
  if(existing) existing.remove();
  const existingNums = allMarkers.filter(m=>m._meta?.type==='vpin' && m!==existingMarker && _inActie(m._meta)).map(m=>m._meta.nummer).filter(n=>typeof n==='number');
  const suggested = existingMarker ? (existingMarker._meta?.nummer ?? 1) : (existingNums.length ? Math.max(...existingNums)+1 : 1);
  const modal = document.createElement('div');
  modal.id = 'vpin-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9300;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:22px 20px;width:300px;max-width:100%;box-shadow:0 12px 40px rgba(0,0,0,.3)">
      <h3 style="margin:0 0 10px;font-size:16px;color:#0f172a">📍 Vrijwilliger-pin</h3>
      <label style="font-size:13px;color:#475569;display:block;margin-bottom:6px">Nummer van de vrijwilliger:</label>
      <input id="vpin-num-input" type="number" min="1" value="${suggested}" style="width:100%;padding:10px;border-radius:8px;border:1px solid #cbd5e1;font-size:16px;text-align:center;margin-bottom:14px;box-sizing:border-box"/>
      <button id="vpin-place-btn" style="width:100%;padding:11px;border-radius:10px;border:none;background:#0aa879;color:#fff;font-size:14px;font-weight:700;cursor:pointer">${existingMarker?'Opslaan':'Plaatsen'}</button>
      <button id="vpin-cancel-btn" style="width:100%;margin-top:8px;padding:9px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;color:#64748b;font-size:13px;cursor:pointer">Annuleren</button>
    </div>`;
  document.body.appendChild(modal);
  const input = modal.querySelector('#vpin-num-input');
  input.focus(); input.select();
  function cleanup(){ modal.remove(); }
  modal.querySelector('#vpin-place-btn').addEventListener('click', () => {
    const nummer = parseInt(input.value, 10) || suggested;
    if(existingMarker){
      applyPropsToMarker(existingMarker, { nummer });
      persistMarker(existingMarker);
    } else {
      const marker = createMarkerWithPropsAt(latlng, 'vpin', {
        nummer,
        date: new Date().toISOString().slice(0,10),
        by: auth.currentUser?.displayName || auth.currentUser?.email || null
      });
      marker._meta.actieId = _actieId; // Fix 329
      persistMarker(marker);
      _logAction?.('vpin', { nummer }, marker);
    }
    cleanup();
  });
  modal.querySelector('#vpin-cancel-btn').addEventListener('click', cleanup);
  modal.addEventListener('click', e=>{ if(e.target===modal) cleanup(); });
}
let allMarkers=[], allLines=[], allSectors=[];
function initMap(){
  map = L.map('map', {
    zoomControl: true, rotate: true, rotateControl: false,
    zoomSnap: 0.25,          // was standaard 1 — nu ook tussenliggende zoomniveaus mogelijk (fijner, en exacter passend voor screenshots)
    zoomDelta: 0.5,          // stapgrootte van de +/- knoppen
    wheelPxPerZoomLevel: 120 // scrollwiel/trackpad reageert geleidelijker i.p.v. in sprongen
  }).setView([52.1, 5.3], 8);
  // Fix 284: Geoman (het teken-/bewerk-gereedschap voor polygonen) toont standaard
  // Engelse teksten ("Finish", "Cancel", "Remove Last Vertex", "Click to place first
  // vertex" enz.) — hier volledig naar het Nederlands vertaald.
  map.pm.setLang('nl', {
    tooltips: {
      placeMarker: 'Klik om een punt te plaatsen',
      firstVertex: 'Klik om het eerste punt te plaatsen',
      continueLine: 'Klik om door te gaan met tekenen',
      finishLine: 'Klik op een willekeurig punt om te voltooien',
      finishPoly: 'Tik op het rode punt of op ✓ Klaar', // Fix 303: kort, past op telefoon
      finishRect: 'Klik om te voltooien',
      startCircle: 'Klik om het middelpunt van de cirkel te plaatsen',
      finishCircle: 'Klik om de cirkel te voltooien',
      placeCircleMarker: 'Klik om een cirkelmarkering te plaatsen',
      placeText: 'Klik om tekst te plaatsen',
    },
    actions: {
      finish: '✓ Klaar',            // Fix 303: korte knoppen onderin het scherm
      finishMode: '✓ Klaar',
      cancel: '✕ Stop',
      removeLastVertex: '↶ Punt terug',
      drawingALine: 'Lijn tekenen',
      editingALayer: 'Laag bewerken',
      draggingALayer: 'Laag verslepen',
      removingALayer: 'Laag verwijderen',
      cuttingALayer: 'Laag knippen',
      placingAMarker: 'Marker plaatsen',
      rotatingALayer: 'Laag roteren',
    },
    buttonTitles: {
      drawMarkerButton: 'Marker tekenen',
      drawPolyButton: 'Polygoon tekenen',
      drawLineButton: 'Lijn tekenen',
      drawCircleButton: 'Cirkel tekenen',
      drawCircleMarkerButton: 'Cirkelmarkering tekenen',
      editButton: 'Lagen bewerken',
      dragButton: 'Lagen verslepen',
      cutButton: 'Lagen knippen',
      deleteButton: 'Lagen verwijderen',
      drawRectButton: 'Rechthoek tekenen',
      rotateButton: 'Lagen roteren',
      drawTextButton: 'Tekst tekenen',
    },
  }, 'en');
  // Fix 253: eigen pane voor het startballetje van zichtlijnen.
  // Fix 266: teruggedraaid naar ONDER de standaard markerPane (600) — het balletje bleek
  // anders klikken/tikken op het potje-icoon zelf te blokkeren.
  // Fix 270: bleek zelfs zo nog klikken te blokkeren (én zichtbaar over het icoon te staan) —
  // ondanks interactive:false + expliciete pointer-events op het individuele balletje
  // (fix 269, bleek onbetrouwbaar, vermoedelijk door timing van getElement()). Nu
  // definitief opgelost: pointer-events:none op de HELE pane in één keer, zodat NIETS
  // in deze laag ooit nog een klik/tik kan onderscheppen, ongeacht individuele elementen.
  map.createPane('startBallPane');
  const startBallPaneEl = map.getPane('startBallPane');
  startBallPaneEl.style.zIndex = 550;
  startBallPaneEl.style.pointerEvents = 'none';
  const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
    maxZoom:19, attribution:'© OpenStreetMap-bijdragers'
  });
  const satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{
    maxZoom:19, attribution:'© Esri — satelliet'
  });
  // Fix 245: Mapbox Streets i.p.v. CARTO Voyager — CARTO's basemaps zijn bewust ingetogen
  // ("zachte" achtergrond voor datalagen), niet vergelijkbaar met een volwaardige,
  // levendige navigatiekaart. Mapbox Streets geeft wél die Google-Maps-achtige uitstraling.
  const mapboxLayer = L.tileLayer('https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/256/{z}/{x}/{y}{r}?access_token=' + MAPBOX_TOKEN, {
    maxZoom:22, tileSize:256, attribution:'© <a href="https://www.mapbox.com/about/maps/">Mapbox</a> © OpenStreetMap-bijdragers'
  });
  // Fix 259: laatst gekozen kaartlaag onthouden (lokaal per toestel) en meteen toepassen.
  const MAP_MODE_KEY = 'hornetapp_map_mode';
  const _layersByMode = { osm: osmLayer, mapbox: mapboxLayer, sat: satLayer };
  let _mapMode = 'osm';
  try {
    const savedMode = localStorage.getItem(MAP_MODE_KEY);
    if (savedMode && _layersByMode[savedMode]) _mapMode = savedMode;
  } catch {}
  _layersByMode[_mapMode].addTo(map);

  // ── Schaal onderaan de kaart ──────────────────────────────────────────────
  L.control.scale({ position: 'bottomleft', imperial: false }).addTo(map);

  // ── Locatie knop ─────────────────────────────────────────────────────────
  let _locMarker = null;
  const locBtn = L.control({ position: 'topleft' });
  let _locBtnEl = null; // directe referentie naar de knop
  locBtn.onAdd = function() {
    const btn = L.DomUtil.create('button', 'leaflet-bar leaflet-control');
    btn.innerHTML = '📍';
    btn.title = 'Zoom naar mijn locatie';
    btn.style.cssText = 'width:34px;height:34px;line-height:34px;text-align:center;font-size:16px;cursor:pointer;background:#fff;border:none;display:block';
    L.DomEvent.disableClickPropagation(btn);
    L.DomEvent.on(btn, 'click', () => {
      btn.innerHTML = '⏳';
      map.locate({ setView: true, maxZoom: 16, enableHighAccuracy: true });
    });
    _locBtnEl = btn;
    return btn;
  };
  locBtn.addTo(map);
  map.on('locationfound', e => {
    if (_locMarker) map.removeLayer(_locMarker);
    _locMarker = L.circleMarker(e.latlng, {
      radius: 8, color: '#0aa879', fillColor: '#0aa879', fillOpacity: 0.8, weight: 2
    }).addTo(map).bindPopup('Jouw locatie').openPopup();
    if (_locBtnEl) _locBtnEl.innerHTML = '📍';
  });
  map.on('locationerror', () => {
    if (_locBtnEl) _locBtnEl.innerHTML = '📍';
    alert('Locatie niet beschikbaar. Controleer je browserinstellingen.');
  });

  // ── Kompas + rotatie ─────────────────────────────────────────────────────
  let _bearing = 0; // graden, 0 = noord
  const compassCtrl = L.control({ position: 'topleft' });
  compassCtrl.onAdd = () => {
    const div = L.DomUtil.create('div', 'leaflet-bar leaflet-control compass-control');
    div.title = 'Kompas — sleep om kaart te draaien, klik om naar het noorden te resetten';
    div.style.cssText = 'width:34px;height:34px;background:#fff;display:flex;align-items:center;justify-content:center;user-select:none;pointer-events:none;cursor:default';
    div.innerHTML = '<svg id="compass-svg" width="26" height="26" viewBox="0 0 26 26">'
      + '<circle cx="13" cy="13" r="12" fill="#fff" stroke="#cbd5e1" stroke-width="1.5"/>'
      + '<polygon id="compass-n" points="13,3 10,13 13,11 16,13" fill="#e53e3e"/>'
      + '<polygon id="compass-s" points="13,23 10,13 13,15 16,13" fill="#94a3b8"/>'
      + '<text x="13" y="8" text-anchor="middle" font-size="5" font-weight="bold" fill="#e53e3e">N</text>'
      + '</svg>';
    return div;
  };
  compassCtrl.addTo(map);

  // Kompas volgt deviceorientation op mobiel
  function updateCompassSvg(bearing) {
    const svg = document.getElementById('compass-svg');
    if (svg) svg.style.transform = 'rotate(' + bearing + 'deg)';
  }

  // Kompas op mobiel: volg het kompas van het apparaat (Fix 206: robuuste bronkeuze via _startLiveHeading)
  let _stopHeaderCompass = null;
  if (window.DeviceOrientationEvent) {
    const requestCompass = () => {
      if (_stopHeaderCompass) return; // al actief
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        // iOS 13+ vereist expliciete toestemming
        DeviceOrientationEvent.requestPermission().then(state => {
          if (state === 'granted') _stopHeaderCompass = _startLiveHeading(updateCompassSvg);
        }).catch(() => {});
      } else {
        _stopHeaderCompass = _startLiveHeading(updateCompassSvg);
      }
    };
    // Aktiveer kompas zodra locatieknop aangeklikt wordt
    document.addEventListener('click', e => {
      if (_locBtnEl && _locBtnEl.contains(e.target)) requestCompass(); // Fix 327
    }, { once: false });
  }

  // ── Fix 206: statische Noord/Zuid-indicatie op de kaart ────────────────
  // Gebruikt GEEN sensor: de kaart draait nooit (bearing altijd 0), dus "boven = noord"
  // is altijd waar. Dient ook als vaste referentie om de kompasmeting tegen te checken.
  const nsCtrl = L.control({ position: 'topright' });
  nsCtrl.onAdd = () => {
    const div = L.DomUtil.create('div');
    div.title = 'De kaart draait niet: boven is altijd noord';
    div.style.cssText = 'background:#fff;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.35);'
      + 'padding:3px 7px;display:flex;flex-direction:column;align-items:center;font-size:10px;'
      + 'font-weight:700;color:#334155;user-select:none;pointer-events:none;line-height:1.05;gap:1px';
    div.innerHTML = '<span style="color:#dc2626">N</span>'
      + '<span style="font-size:11px;color:#cbd5e1;line-height:0.7">│</span>'
      + '<span style="font-size:11px;color:#cbd5e1;line-height:0.7">│</span>'
      + '<span style="color:#475569">Z</span>';
    return div;
  };
  nsCtrl.addTo(map);

  function _onOrientation(e) {
    const heading = e.webkitCompassHeading ?? (e.alpha != null ? (360 - e.alpha) : null);
    if (heading == null) return;
    updateCompassSvg(heading);
  }

  // Kaartlaag-keuze — via kaart contextmenu, geen losse knop. Fix 244: 3 opties. Fix 259:
  // _mapMode + _layersByMode zijn al hierboven gedefinieerd bij het laden van de lagen.
  markersGroup.addTo(map);
  linesGroup.addTo(map);
  circlesGroup.addTo(map);
  handlesGroup.addTo(map);
  polygonsGroup.addTo(map);
  // Geoman toolbar
  map.pm.addControls({
    position:'topleft',
    drawMarker:false, drawPolyline:false, drawRectangle:false, drawPolygon:true,
    drawCircle:false, drawCircleMarker:false, drawText:false,
    editMode:false, dragMode:false, cutPolygon:false, removalMode:false, rotateMode:false
  });
  map.pm.setGlobalOptions({
    finishOn: 'dblclick', allowSelfIntersection: false,
    tooltips: false,      // Fix 305: zwevende hulptekst zat in de weg; vaste regel boven de knoppen
    snappable: true,
    snapDistance: 30,     // was standaard 20px — groter vangbereik, makkelijker exact aan laten sluiten
    snapSegment: true,    // snap ook naar lijnstukken van andere polygonen, niet alleen hoekpunten
    snapMiddle: true,      // snap ook naar het midden van bestaande lijnstukken
    pathOptions: { weight: 2 } // Fix 324: dunnere lijn tijdens tekenen
  });

  // Kaartlaag-knop als custom Geoman control in de toolbar (topleft)
  map.pm.Toolbar.createCustomControl({
    name: 'toggleSat',
    block: 'custom',
    title: 'Kaartstijl wisselen (OpenStreetMap / Mapbox Streets / Satelliet)',
    className: 'pm-icon-sat pm-icon-sat-' + _mapMode,
    onClick: () => {
      const layers = { osm: osmLayer, mapbox: mapboxLayer, sat: satLayer };
      const order = ['osm', 'mapbox', 'sat'];
      map.removeLayer(layers[_mapMode]);
      _mapMode = order[(order.indexOf(_mapMode) + 1) % order.length];
      layers[_mapMode].addTo(map);
      try { localStorage.setItem(MAP_MODE_KEY, _mapMode); } catch {}
      const btn = document.querySelector('.pm-icon-sat');
      if (btn) {
        btn.classList.remove('pm-icon-sat-osm', 'pm-icon-sat-mapbox', 'pm-icon-sat-sat');
        btn.classList.add('pm-icon-sat-' + _mapMode);
      }
    },
    toggle: false,
  });

  // Filter-knop in Geoman toolbar
  map.pm.Toolbar.createCustomControl({
    name: 'openFilter',
    block: 'custom',
    title: 'Filter',
    className: 'pm-icon-filter',
    onClick: () => openFilterModal(),
    toggle: false,
  });
  // SVG direct in de knop injecteren — CSS ::after werkt niet betrouwbaar in Geoman
  setTimeout(() => {
    const filterBtn = document.querySelector('.pm-icon-filter a, .pm-icon-filter button');
    if (filterBtn) {
      filterBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" style="display:block;margin:auto"><path fill="#d97706" d="M3 4h18l-7 9v6l-4-2v-4Z"/></svg>`;
      filterBtn.style.cssText += ';display:flex;align-items:center;justify-content:center;';
    }
  }, 200);

  map.on('zoomend', () => {
    refreshAllMarkerIcons();
    refreshZoomVisibility();
    refreshAllHandleIcons();
  });
  map.on('moveend zoomend', _saveLastView); // Fix 256: laatste positie/zoom onthouden

  // Eerste punt markeren bij starten polygoon tekenen
  // Fix 284: dit werkte in de praktijk nooit — Geoman bewaart de vertex-markers genest
  // per ring (workingLayer._markers = [[marker0, marker1, ...]]), dus markers[0] was de
  // hele ring (een array), niet de eerste marker zelf. markers[0].getElement is dan
  // undefined en de rode kleur werd nooit toegepast. Nu via _markers[0][0].
  // Fix 303: de vorige aanpak zocht workingLayer._markers, maar die bestaat alleen in de
  // bewerk-modus; tijdens tekenen geeft Geoman het nieuwe hoekpunt mee als ev.marker.
  // Het eerste punt wordt rood en krijgt een rode rand, zodat je ziet waar je moet tikken.
  // Fix 322: een geplaatst punt (niet het rode eerste punt) haal je weg door er twee keer op te tikken.
  map.on('pm:drawstart', ({ workingLayer, shape }) => {
    if (!workingLayer || (shape && shape !== 'Polygon')) return;
    const d = map.pm.Draw.Polygon;
    let first = null;
    const paintFirst = (mk) => {
      first = mk || null;
      const paint = () => {
        const el = first?.getElement?.();
        if (!el) return;
        el.classList.add('hz-first-vertex');
        el.title = 'Eerste punt — tik hier om de vorm te sluiten';
      };
      paint(); setTimeout(paint, 0);
    };
    const removeVertex = (mk) => {
      try {
        const markers = d._markers || [];
        const mi = markers.indexOf(mk);
        if (mi <= 0) return;                               // eerste punt: tikken = vorm sluiten
        if (mi === markers.length - 1) { d._removeLastVertex(); return; }
        const coords = d._layer.getLatLngs();
        const ci = coords.indexOf(mk.getLatLng());
        if (ci < 0) return;
        coords.splice(ci, 1);
        d._layer._latlngInfo?.splice(ci, 1);
        d._layer.setLatLngs(coords);
        markers.splice(mi, 1);
        d._layerGroup.removeLayer(mk);
        d._syncHintLine?.();
        d._setTooltipText?.();
        d._change?.(d._layer.getLatLngs());
      } catch (err) { console.warn('[draw] punt weghalen mislukt'); }
    };
    workingLayer.on('pm:vertexadded', (ev) => {
      const mk = ev.marker; if (!mk) return;
      if (!first) { paintFirst(mk); return; }
      let lastTap = 0;
      mk.on('click', (e) => {
        if (e?.originalEvent) L.DomEvent.stop(e.originalEvent);
        const now = Date.now();
        if (now - lastTap < 450) { lastTap = 0; removeVertex(mk); }
        else lastTap = now;
      });
      const el = mk.getElement?.(); if (el) el.title = 'Tik twee keer om dit punt weg te halen';
    });
  });
  // Create polygonen → initialiseren + opslaan naar cloud
  map.on('pm:create', (e)=>{
    const layer=e.layer;
    if(e.shape==='Polygon' || e.shape==='Rectangle'){
      // Fix 322: naam en kleur die al tijdens het tekenen gekozen zijn
      layer._props = { id: genId('poly'), label: (_drawPending.label || '').slice(0, 100), color: _drawPending.color || '#0aa879' };
      polygonsGroup.addLayer(layer);
      initPolygon(layer);
      persistPolygon(layer);
      _onPolygonsChanged(); // Fix 304
      _logPoly(layer, 'Getekend'); // Fix 317
      _drawPending = {};
      // Fix 322: direct daarna punten verschuiven en kenmerken invullen
      // (de cloud-snapshot kan de laag intussen vervangen hebben → de actuele laag met dit id pakken)
      const newId = layer._props.id;
      setTimeout(() => _startPolyEdit(polygonsGroup.getLayers().find(x => x._props?.id === newId) || layer), 0);
    } else if (e.shape === 'Line' && _splitTarget) { // Fix 383: snijlijn
      const t = _splitTarget; _splitTarget = null;
      layer.remove(); _doPolySplit(t, layer);
    } else {
      layer.remove();
    }
  });
  // Kaart‑click/contextmenu → nieuw‑icoon menu (alleen wanneer niet aan het tekenen)
  let drawing=false;
  map.on('pm:drawstart',({ workingLayer, shape })=>{ drawing=true; if(_editingPoly) _endPolyEdit(true);
    _setShapeMode(true); // Fix 322: al het andere uit tijdens tekenen
    _drawPending = {};
    if(shape === 'Polygon' || shape === 'Rectangle') _showPolyTop(null, workingLayer);
    // Fix 305: vaste hulpregel boven de Geoman-knoppen (pointer-events uit, zit nooit in de weg)
    document.getElementById('hz-draw-hint')?.remove();
    const h=document.createElement('div'); h.id='hz-draw-hint'; h.className='hz-poly-hint';
    h.textContent='Tik punten aan · 2× tikken = punt weg · sluit op het rode punt';
    document.body.appendChild(h);
  });
  map.on('pm:drawend', ()=>{ drawing=false; document.getElementById('hz-draw-hint')?.remove(); document.getElementById('hz-split-bar')?.remove(); // Fix 383
    setTimeout(() => { if(!_editingPoly){ _setShapeMode(false); _hidePolyTop(); } }, 0); });
  // Desktop: contextmenu (rechtermuisknop)
  map.on('contextmenu', e=>{
    if(shouldDebounce()) return;
    if(drawing || _inShapeMode()) return;
    openMapContextMenu(e.latlng, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });

  // Mobiel: long press (600ms zonder beweging) → contextmenu
  let _lpTimer = null, _lpMoved = false, _lpLatLng = null, _lpXY = null;
  map.on('mousedown touchstart', e => {
    // Fix 350: alleen een gewone (linker)muisklik of aanraking telt als lang indrukken. Een
    // rechtermuisklik (Mac: ctrl-klik of twee vingers) opent zelf al een menu; daarna kwam de
    // muis-loslaten op dat menu terecht, zodat de timer bleef lopen en 'Nieuw icoon' opende.
    const oe = e.originalEvent;
    if (oe && oe.type === 'mousedown' && (oe.button !== 0 || oe.ctrlKey)) { clearTimeout(_lpTimer); return; }
    _lpMoved = false;
    _lpLatLng = e.latlng;
    _lpXY = { x: e.originalEvent?.touches?.[0]?.clientX ?? e.originalEvent?.clientX ?? 0,
               y: e.originalEvent?.touches?.[0]?.clientY ?? e.originalEvent?.clientY ?? 0 };
    clearTimeout(_lpTimer);
    _lpTimer = setTimeout(() => {
      if (!_lpMoved && !drawing && !_inShapeMode() && !shouldDebounce()) {
        openMapContextMenu(_lpLatLng, _lpXY.x, _lpXY.y);
      }
    }, 600);
  });
  map.on('mousemove touchmove', e => {
    // Als er >10px bewogen is, annuleer long press
    const t = e.originalEvent?.touches?.[0];
    const cx = t?.clientX ?? e.originalEvent?.clientX ?? 0;
    const cy = t?.clientY ?? e.originalEvent?.clientY ?? 0;
    if (_lpXY && (Math.abs(cx - _lpXY.x) > 10 || Math.abs(cy - _lpXY.y) > 10)) {
      _lpMoved = true; clearTimeout(_lpTimer);
    }
  });
  map.on('mouseup touchend', () => { clearTimeout(_lpTimer); });
  // Fix 350: elk ander contextmenu (bv. van een melding) of loslaten buiten de kaart stopt de timer
  document.addEventListener('contextmenu', () => clearTimeout(_lpTimer), true);
  document.addEventListener('mouseup', () => clearTimeout(_lpTimer), true);
  document.addEventListener('touchend', () => clearTimeout(_lpTimer), true);
}
// ======================= Wake Lock (scherm niet laten vergrendelen) =======================
// Fix 200: optionele Wake Lock zodat het scherm niet op slot gaat tijdens gebruik van de app.
let _wakeLock = null;
const WAKE_LOCK_PREF_KEY = 'hornetapp_wakelock_enabled';

function isWakeLockPreferred() {
  const v = localStorage.getItem(WAKE_LOCK_PREF_KEY);
  return v === null ? true : v === '1'; // standaard AAN
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  if (!isWakeLockPreferred()) return;
  if (document.visibilityState !== 'visible') return;
  try {
    _wakeLock = await navigator.wakeLock.request('screen');
    _wakeLock.addEventListener('release', () => { _wakeLock = null; });
  } catch (err) {
    // Kan falen bij bv. lage batterij of geen toestemming — stil negeren
    _wakeLock = null;
  }
}
function releaseWakeLock() {
  if (_wakeLock) { try { _wakeLock.release(); } catch {} _wakeLock = null; }
}
function initWakeLock() {
  if (!('wakeLock' in navigator)) {
    const toggle = document.getElementById('wakelock-toggle');
    const row = document.getElementById('wakelock-row');
    if (row) row.title = 'Niet ondersteund op dit apparaat/deze browser';
    if (toggle) toggle.disabled = true;
    return;
  }
  const toggle = document.getElementById('wakelock-toggle');
  if (toggle) {
    toggle.checked = isWakeLockPreferred();
    toggle.addEventListener('change', () => {
      localStorage.setItem(WAKE_LOCK_PREF_KEY, toggle.checked ? '1' : '0');
      if (toggle.checked) requestWakeLock(); else releaseWakeLock();
    });
  }
  requestWakeLock();
  // Scherm gaat na tab-wissel/vergrendeling automatisch los; opnieuw aanvragen bij terugkeer.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWakeLock();
  });
}

// ======================= UI‑bindingen =======================
function updateHeaderHeightVar(){
  try{
    const h = document.querySelector('header')?.offsetHeight || 58;
    document.documentElement.style.setProperty('--header-h', h + 'px');
  }catch{}
}
function initUIBindings(){
  // Sidebar toggle + mobiel backdrop
  const backdrop = req('sidebar-backdrop');
  const sidebarEl = document.querySelector('.sidebar');
  try{ sidebarEl && sidebarEl.addEventListener('transitionend', () => { try{ map?.invalidateSize(); }catch{} }); }catch{}
  function setSidebar(open){
    document.body.classList.toggle('sidebar-collapsed', !open);
    document.body.classList.toggle('sidebar-open', !!open);
    if(backdrop){ if(open){ backdrop.style.display='block'; backdrop.removeAttribute('hidden'); } else { backdrop.style.display='none'; backdrop.setAttribute('hidden',''); } }
    // Leaflet invalidate
    setTimeout(()=>{ try{ map?.invalidateSize(); }catch{} }, 150);
  }
  window._setSidebar = setSidebar;
  on(req('toggle-sidebar'), 'click', ()=>{
    const willOpen = document.body.classList.contains('sidebar-collapsed');
    setSidebar(willOpen); // als dicht → open; als open → dicht
  });
  // Fix 249: dubbeltik-om-te-sluiten (fix 248) weer verwijderd — werkte niet prettig.
  // Vervangen door een klein pijl-knopje aan de rand van de zijbalk.
  on(document.getElementById('sidebar-collapse-btn'), 'click', ()=> setSidebar(false));
  on(backdrop, 'click', ()=> setSidebar(false));
  // Init: op mobiel standaard dicht
  if (window.matchMedia('(max-width: 900px)').matches) setSidebar(false);

  // Filters
  on(req('apply-filters'), 'click', applyFilters);
  // Live update bij checkbox wijziging
  ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot','f_type_val','f_poly_outline'].forEach(id => {
    const el = $(id); if(el) el.addEventListener('change', applyFilters);
  });
  on(req('reset-filters'), 'click', ()=>{
    ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot','f_type_val']
      .forEach(id => { const el = $(id); if(el) el.checked = true; });
    const sl = $('f_period_slider'); if(sl){ sl.value='0'; updatePeriodLabel(0); }
    const fo = $('f_poly_outline'); if(fo) fo.checked = false;
    if (_grensMode !== 'uit') _setGrensMode('uit'); // Fix 377
    applyFilters();
  });
  // Slider: live label bijwerken bij schuiven
  const periodSlider = $('f_period_slider');
  if(periodSlider){
    periodSlider.addEventListener('input', ()=>{
      updatePeriodLabel(parseInt(periodSlider.value,10));
    });
  }
  // Cache reset
  // Beheer knop — altijd binden (knop is hidden maar bestaat in DOM)
  const _btnAdmin = document.getElementById('btn-admin');
  // [debug removed]
  if (_btnAdmin) {
    _btnAdmin.addEventListener('click', async () => {
      // [debug removed]
      try {
        const { openAdminOverlay } = await import('./admin.js');
        await openAdminOverlay(_currentRole);
      } catch(e) {
        console.error('[app] admin overlay fout:', e);
        alert('Beheer kon niet worden geopend: ' + e.message);
      }
    });
  } else {
    // [debug removed]
  }
  // ── Help overlay ─────────────────────────────────────────────────────────
  const helpOverlay = document.getElementById('help-overlay');
  // Fix 370: help in expert-modus opent altijd op 'Dit scherm' (knoppen en iconen)
  // Fix 371: met zijbalk open springt de help naar de uitleg van het menu
  const helpOpen = (section) => {
    if(!helpOverlay) return;
    helpOverlay.classList.add('open');
    try { _helpTab('scherm'); } catch {}
    const sec = typeof section === 'string' ? section : (document.body.classList.contains('sidebar-open') ? 'help-sec-menu' : null);
    if (sec) setTimeout(() => {
      const el = document.getElementById(sec), hb = document.getElementById('help-body');
      if (el && hb) { hb.scrollTop = el.offsetTop - hb.offsetTop - 8; el.style.background = '#fef9c3'; setTimeout(() => { el.style.background = ''; }, 1600); }
    }, 30);
  };
  _helpOpenSection = helpOpen;
  const helpClose = () => { if(helpOverlay) helpOverlay.classList.remove('open'); };
  document.getElementById('btn-help')?.addEventListener('click', () => helpOpen());
  document.getElementById('btn-menu-help')?.addEventListener('click', () => { helpOpen('help-sec-menu'); _fillHelpPersonal(); }); // Fix 371
  document.getElementById('pm-help')?.addEventListener('click', () => helpOpen('help-k-melding')); // Fix 371
  document.getElementById('help-close')?.addEventListener('click', helpClose);
  document.getElementById('help-close-btn')?.addEventListener('click', helpClose);
  helpOverlay?.addEventListener('click', e => { if(e.target === helpOverlay) helpClose(); });
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && helpOverlay?.classList.contains('open')) helpClose(); });
  // Fix 280: help direct openen met #help achter het adres (bijv. vanuit DigidaveStore)
  const _helpFromHash = () => {
    if (location.hash !== '#help') return;
    history.replaceState(history.state, '', location.pathname + location.search);
    helpOpen();
  };
  _helpFromHash();
  window.addEventListener('hashchange', _helpFromHash);
  // Tab wisselen
  // Fix 319: vier tabbladen (Aan de slag, Zo werkt het, Hoe doe ik…, Beheer)
  const _helpTab = (tab) => {
    helpOverlay?.querySelectorAll('.help-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    ['scherm', 'start', 'proces', 'howto', 'admin'].forEach(t => { const pg = document.getElementById('help-' + t); if (pg) pg.style.display = t === tab ? '' : 'none'; });
    const hb = document.getElementById('help-body'); if (hb) hb.scrollTop = 0;
  };
  helpOverlay?.querySelectorAll('.help-tab').forEach(btn => btn.addEventListener('click', () => _helpTab(btn.dataset.tab)));
  // zoeken in "Hoe doe ik…"
  document.getElementById('help-search')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    let n = 0;
    document.querySelectorAll('#help-qa-list .hz-qa').forEach(d => {
      const hit = !q || d.textContent.toLowerCase().includes(q);
      d.style.display = hit ? '' : 'none'; if (hit) n++;
      if (q && hit) d.open = true; if (!q) d.open = false;
    });
    const none = document.getElementById('help-qa-none'); if (none) none.style.display = n ? 'none' : '';
  });
  document.getElementById('help-tour-again')?.addEventListener('click', () => { helpClose(); _showTour(true); });
  document.getElementById('help-tour-again2')?.addEventListener('click', () => { helpClose(); _showTour(true); }); // Fix 370
  // bij openen: eigen gebied en coördinator invullen; Beheer-tab alleen voor staf
  helpOverlay && document.getElementById('btn-help')?.addEventListener('click', _fillHelpPersonal);
  updateSWStatus();
  updateHeaderHeightVar();
  window.addEventListener('resize', updateHeaderHeightVar, {passive:true});
  document.getElementById('btn-changelog')?.addEventListener('click', openChangelog);
  document.getElementById('btn-simple-mode')?.addEventListener('click', () => _swShowFromSidebar());
  document.getElementById('chk-simple-default')?.addEventListener('change', (e) => _setOwnSimpleDefault(e.target.checked)); // Fix 309
  // Fix 251: opsporingsmodus-knop verhuisd naar het filtermenu, zie openFilterModal()
  const lineWeightSlider = document.getElementById('line-weight-slider');
  const lineWeightVal = document.getElementById('line-weight-val');
  if (lineWeightSlider) {
    const initW = _getLineWeight();
    lineWeightSlider.value = initW;
    if (lineWeightVal) lineWeightVal.textContent = initW.toFixed(1);
    lineWeightSlider.addEventListener('input', () => {
      const v = parseFloat(lineWeightSlider.value);
      if (lineWeightVal) lineWeightVal.textContent = v.toFixed(1);
      _setLineWeight(v);
    });
  }
  const sectorOpacitySlider = document.getElementById('sector-opacity-slider');
  const sectorOpacityVal = document.getElementById('sector-opacity-val');
  if (sectorOpacitySlider) {
    const initO = _getSectorOpacity();
    sectorOpacitySlider.value = initO;
    if (sectorOpacityVal) sectorOpacityVal.textContent = initO.toFixed(2);
    sectorOpacitySlider.addEventListener('input', () => {
      const v = parseFloat(sectorOpacitySlider.value);
      if (sectorOpacityVal) sectorOpacityVal.textContent = v.toFixed(2);
      _setSectorOpacity(v);
    });
  }
  window.addEventListener('resize', _updateStatusbar, {passive:true});
  window.addEventListener('orientationchange', ()=>{ setTimeout(()=>{ updateHeaderHeightVar(); _updateStatusbar(); }, 250); }, {passive:true});
  setTimeout(()=>{ updateHeaderHeightVar(); try{ map?.invalidateSize(); }catch{} }, 200);

  // ── Android back button: sluit modals/sidebar i.p.v. app verlaten ──
  history.pushState({ app: 'hoornaarzoeken' }, '');
  window.addEventListener('popstate', () => {
    const modals = ['sightline-modal','demo-welcome-modal','delete-account-modal','changelog-modal','zone-edit-modal'];
    let closed = false;
    for (const id of modals) {
      const el = document.getElementById(id);
      if (el) { el.remove(); closed = true; break; }
    }
    if (!closed) {
      const ao = document.getElementById('admin-overlay');
      if (ao?.classList.contains('open')) { ao.classList.remove('open'); closed = true; }
    }
    if (!closed) {
      const pm = document.getElementById('prop-modal');
      if (pm && !pm.classList.contains('hidden')) { pm.classList.add('hidden'); closed = true; }
    }
    if (!closed && window.innerWidth <= 768) {
      window._setSidebar?.(false); closed = true;
    }
    history.pushState({ app: 'hoornaarzoeken' }, '');
  });
}
// ======================= Geocoder =======================
async function geocodePhoton(q){
  const r=await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1`,
    {headers:{'Accept':'application/json'}});
  if(!r.ok) throw 0;
  const j=await r.json(); const f=j?.features?.[0]; if(!f) throw 0;
  return {lat:f.geometry.coordinates[1], lon:f.geometry.coordinates[0], provider:'photon'};
}
async function geocodeMapsCo(q,key){
  const apiPart = key ? '&api_key='+encodeURIComponent(key) : '';
  const r=await fetch('https://geocode.maps.co/search?q='+encodeURIComponent(q)+apiPart,
    {headers:{'Accept':'application/json'}});
  if(!r.ok) throw 0;
  const j=await r.json(); if(!Array.isArray(j)||j.length===0) throw 0;
  const b=j[0]; return {lat:parseFloat(b.lat), lon:parseFloat(b.lon), provider:'maps.co'};
}
async function searchPlaceNL(){
  const placeInput = $('place-input'); const q=placeInput?.value?.trim(); if(!q) return;
  setStatus(statusGeo,'Geocoder: zoeken…','warn');
  const geocoder = $('geocoder-select')?.value || 'auto';
  const key = $('mapsco-key')?.value?.trim() || '';
  try{
    let res;
    if(geocoder==='photon'){ res=await geocodePhoton(q); }
    else if(geocoder==='mapsco'){ res=await geocodeMapsCo(q,key); }
    else { try{ res=await geocodePhoton(q);}catch{ res=await geocodeMapsCo(q,key);} }
    map.setView([res.lat,res.lon], 13);
    setStatus(statusGeo,`Geocoder: ${res.provider} OK`,'ok');
    const searchOverlay = $('search-overlay');
    if(searchOverlay){ searchOverlay.classList.remove('active'); searchOverlay.setAttribute('aria-hidden','true'); }
  }catch{
    alert('Geen resultaat.');
    setStatus(statusGeo,'Geocoder: fout','err');
  }
}
// ======================= Iconen =======================
// Zoom drempels:
//   >= 15 : volledig icoon met emoji + tekst
//   13–14 : klein icoon, alleen emoji
//   11–12 : gekleurde stip met letter
//   <= 10 : kleine stip, geen tekst
// Periode-slider stappen (index 0 = alles, 1 = vandaag, 2..7 = steeds verder terug)
const PERIOD_STEPS = [
  { label: 'Alles',         days: null    },
  { label: 'Vandaag',       days: 'today' },
  // Fix 345: duidelijkere namen ('laatste …')
  { label: 'Laatste week',     days: 7       },
  { label: 'Laatste 2 weken',  days: 14      },
  { label: 'Laatste 3 weken',  days: 21      },
  { label: 'Laatste maand',    days: 30      },
  { label: 'Laatste half jaar',days: 183     },
  { label: 'Laatste jaar',     days: 365     },
];
function getDateFrom(days){
  if(!days) return null;
  if(days === 'today') return new Date().toISOString().slice(0,10); // alleen vandaag
  const d = new Date(); d.setDate(d.getDate() - days);
  return d.toISOString().slice(0,10); // 'YYYY-MM-DD'
}

const ZOOM_FULL  = 15;  // volledig icoon + tekst (straatniveau)
const ZOOM_SMALL = 13;  // middelgroot icoon, alleen emoji
const ZOOM_DOT   = 12;  // stip met letter
const ZOOM_TINY  = 10;  // kleine stip zonder letter (< 10 = onzichtbaar)
// Labels en zichtlijnen/sectoren alleen op straatniveau
const ZOOM_LABELS = 15; // polygon labels tonen >= dit niveau
const LINES_MAX_SCALE_M = 500; // zichtlijnen/sectoren verbergen zodra de schaalbalk dit (of meer) toont

// Fix 241: exact dezelfde 'mooi afgeronde' berekening als Leaflet's eigen schaalbalk
// (L.Control.Scale), zodat "verberg boven 500m" precies overeenkomt met wat je op de
// schaalbalk zelf ziet staan, i.p.v. een los geschat zoomniveau.
function _currentScaleMeters(){ return _scaleMetersForMap(map); }
// Fix 283: generieke versie van bovenstaande, bruikbaar voor élke Leaflet-kaart
// (bijv. de meldingen-kaart in de eenvoudige modus), niet alleen de hoofdkaart —
// zodat de "verberg zichtlijnen boven 500m"-regel overal hetzelfde werkt.
function _scaleMetersForMap(targetMap){
  if(!targetMap) return 0;
  const bounds = targetMap.getBounds();
  const centerLat = bounds.getCenter().lat;
  const halfWorldMeters = 6378137 * Math.PI * Math.cos(centerLat * Math.PI / 180);
  const dist = halfWorldMeters * (bounds.getNorthEast().lng - bounds.getSouthWest().lng) / 180;
  const size = targetMap.getSize();
  const maxWidth = 100; // zelfde standaardbreedte als L.control.scale()
  const maxMeters = size.x > 0 ? dist * (maxWidth / size.x) : 0;
  if(maxMeters <= 0) return 0;
  const pow10 = Math.pow(10, (Math.floor(maxMeters) + '').length - 1);
  const d = maxMeters / pow10;
  const niceD = d >= 10 ? 10 : d >= 5 ? 5 : d >= 3 ? 3 : d >= 2 ? 2 : 1;
  return pow10 * niceD;
}


// Fix 296: vervangt de inline oncontextmenu="return false" (CSP zonder 'unsafe-inline').
// Capture-fase + alleen preventDefault: Leaflet krijgt het event nog steeds voor ons eigen contextmenu.
document.addEventListener('contextmenu', (e) => {
  if (e.target?.closest?.('[data-nocontext]')) e.preventDefault();
}, true);

function makeDivIcon(imgHtml, _bg, _border, size){
  // Voeg attrs toe aan img tags om browser "afbeelding opslaan" te blokkeren
  const safeHtml = imgHtml.replace(/<img /g,
    '<img draggable="false" data-nocontext="1" ');
  // Transparante overlay div over de img — vangt long-press events op
  // zodat de browser de onderliggende img niet als download-target ziet
  const overlay = '<div style="position:absolute;inset:0;z-index:1;-webkit-touch-callout:none;user-select:none;touch-action:none" data-nocontext="1"></div>';
  size = size || 'full';
  if(size === 'full'){
    return L.divIcon({
      className:'custom-div-icon',
      html:`<div style="position:relative;background:none;border:none;padding:0;display:flex;align-items:center;justify-content:center;gap:3px;-webkit-touch-callout:none;user-select:none;touch-action:none">${safeHtml}${overlay}</div>`,
      iconSize:[40,40], iconAnchor:[20,20]
    });
  } else {
    return L.divIcon({
      className:'custom-div-icon',
      html:`<div style="position:relative;background:none;border:none;padding:0;display:flex;align-items:center;justify-content:center;-webkit-touch-callout:none;user-select:none;touch-action:none">${safeHtml}${overlay}</div>`,
      iconSize:[26,26], iconAnchor:[13,13]
    });
  }
}
function makeDotIcon(color, letter, size){
  letter = letter || '';
  size   = size   || 12;
  const border = size <= 6 ? 1 : size <= 9 ? 1.5 : 2;
  const fs     = Math.max(6, Math.round(size * 0.55));
  const total  = size + border * 2;
  return L.divIcon({
    className: 'dot-icon',
    html: '<div style="width:' + size + 'px;height:' + size + 'px;background:' + color +
          ';border:' + border + 'px solid rgba(255,255,255,.8);border-radius:50%;' +
          'display:flex;align-items:center;justify-content:center;' +
          'font-size:' + fs + 'px;font-weight:700;color:#fff;' +
          'box-shadow:0 1px 3px rgba(0,0,0,.6);line-height:1">' + letter + '</div>',
    iconSize:   [total, total],
    iconAnchor: [total / 2, total / 2]
  });
}
// Fix 324: speld-iconen — de punt van de speld wijst de exacte plek aan
const PIN_COLORS = { hoornaar:'#cc2222', nest:'#334466', nest_geruimd:'#1a7a40', lokpot:'#ea7a00', val:'#8b6030', pending:'#888888' };
function makePinIcon(innerHtml, color, size, extraHtml, kind){
  const big = size === 'full';
  const W = big ? 38 : 28, H = big ? 48 : 36;
  const col = safeColor(color, '#888888');
  const safeInner = String(innerHtml).replace(/<img /g, '<img draggable="false" data-nocontext="1" ');
  const overlay = '<div class="hz-pin-hit" data-nocontext="1"></div>';
  return L.divIcon({
    className: 'custom-div-icon hz-pin ' + (big ? 'hz-pin-f' : 'hz-pin-s') + (kind ? ' hz-pin-' + kind : ''),
    html: `<svg class="hz-pin-svg" width="${W}" height="${H}" viewBox="0 0 30 38" aria-hidden="true"><path d="M15 0C6.7 0 0 6.7 0 15c0 11 15 23 15 23s15-12 15-23C30 6.7 23.3 0 15 0Z" fill="${col}" stroke="#fff" stroke-width="1.5"/></svg><div class="hz-pin-in">${safeInner}</div>${extraHtml || ''}${overlay}`,
    iconSize: [W, H], iconAnchor: [W / 2, H], popupAnchor: [0, -H], tooltipAnchor: [0, -H]
  });
}
const ICONS = {
  hoornaar:(a,sz='full')=>makePinIcon(
    sz==='full' ? IMG.hoornaar_full : IMG.hoornaar_small, PIN_COLORS.hoornaar, sz,
    (a && sz==='full') ? '<span class="hz-pin-count">\xD7'+(Number(a)||0)+'</span>' : ''),
  nest:(sz='full')=>makePinIcon(sz==='full' ? IMG.nest_full : IMG.nest_small, PIN_COLORS.nest, sz),
  nest_geruimd:(sz='full')=>makePinIcon(sz==='full' ? IMG.nest_geruimd_full : IMG.nest_geruimd_small, PIN_COLORS.nest_geruimd, sz),
  lokpot:(sz='full')=>makePinIcon(sz==='full' ? IMG.lokpot_full : IMG.lokpot_small, PIN_COLORS.lokpot, sz, '', 'lokpot'),
  val:(sz='full')=>makePinIcon(sz==='full' ? IMG.val_full : IMG.val_small, PIN_COLORS.val, sz, '', 'val'),
  pending:(sz='full')=>makePinIcon('<span class="hz-pin-emo">\u23F3</span>', PIN_COLORS.pending, sz),
  // Fix 274: genummerde vrijwilliger-pin — opstelplek voor iemand met richtpistool/Vespa
  // Finder-app. Alleen zichtbaar tijdens opsporingsmodus/potfocus, zie applyFilters().
  vpin:(nummer)=>L.divIcon({
    className: '',
    html: `<div style="position:relative;width:30px;height:38px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))">
      <svg width="30" height="38" viewBox="0 0 30 38">
        <path d="M15 0C6.7 0 0 6.7 0 15c0 11 15 23 15 23s15-12 15-23C30 6.7 23.3 0 15 0Z" fill="#2563eb" stroke="#fff" stroke-width="1.5"/>
      </svg>
      <div style="position:absolute;top:5px;left:0;width:30px;text-align:center;color:#fff;font-weight:800;font-size:14px;line-height:1">${nummer!=null?nummer:'?'}</div>
    </div>`,
    iconSize: [30, 38], iconAnchor: [15, 38]
  }),
  // Fix 275: signaal-vlaggetje — hergebruikt _makeFlagIcon() (zelfde vorm als voorheen).
  vlag:(colorKey)=>_makeFlagIcon(colorKey),
};


// Stip-iconen: kleur + één letter als herkenbaarheid
const DOTS = {
  hoornaar: (sz)=>makeDotIcon('#cc2222', (sz===true||sz==='micro')?'':'W', sz==='micro'?5:sz===true?8:13),
  nest:     (sz)=>makeDotIcon('#334466', (sz===true||sz==='micro')?'':'N', sz==='micro'?5:sz===true?8:13),
  nest_geruimd:(sz)=>makeDotIcon('#1a7a40',(sz===true||sz==='micro')?'':'G', sz==='micro'?5:sz===true?8:13),
  lokpot:   (sz)=>makeDotIcon('#ea7a00', (sz===true||sz==='micro')?'':'L', sz==='micro'?5:sz===true?8:13),
  val:      (sz)=>makeDotIcon('#8b6030', (sz===true||sz==='micro')?'':'V', sz==='micro'?5:sz===true?8:13),
  pending:  (sz)=>makeDotIcon('#888888', (sz===true||sz==='micro')?'':'?', sz==='micro'?5:sz===true?8:13),
};

// Geeft juist icoon terug op basis van huidig zoomniveau
// Fix 292: iconen zijn onveranderlijk — per (type, zoomband, extra's) één keer bouwen
// en hergebruiken i.p.v. bij elke herteken/zoom voor elke marker opnieuw.
const _iconCache = new Map();
// Fix 318: status van een lokpot — veel activiteit (met datum/tijd) en betrouwbare gemerkte hoornaar
const POT_ACTIVE_DAYS = 3;
// Fix 323: tijd kan een ISO-tekst (oud) of een Firestore-servertijd zijn
function _toMs(v){
  if (!v) return NaN;
  if (typeof v === 'string') return Date.parse(v);
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return NaN;
}
function _potActiveRecent(meta){
  const t = _toMs(meta?.activityAt);
  return Number.isFinite(t) && (Date.now() - t) < POT_ACTIVE_DAYS * 86400000;
}
function _potBadge(meta){
  if (meta?.type !== 'lokpot') return '';
  // Fix 339: altijd één icoontje — 📡 kandidaat zenderactie > 👍 betrouwbare zichtlijn > 🔥 veel vliegers
  const ls = meta.potId ? allLines.filter(l => l._meta?.potId === meta.potId) : [];
  if (ls.some(l => l._meta?.zenderKandidaat === true)) return '📡';
  if (ls.some(l => _lineReliable(l._meta))) return '👍';
  return _potActiveRecent(meta) ? '🔥' : '';
}
function _fmtWhen(iso){
  const t = _toMs(iso); if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString('nl-NL', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
}
// Blok in het meldingsvenster van een lokpot. Iedereen in het gebied mag dit bijwerken.
function _renderPotStatus(marker, beforeEl){
  document.getElementById('pm-potstatus')?.remove();
  const m = marker?._meta; if (!m || m.type !== 'lokpot' || !m.id || !beforeEl) return;
  // Fix 321: als eigen blok bovenaan het venster
  const box = document.createElement('section'); box.id = 'pm-potstatus'; box.className = 'pm-sec pm-pot';
  const h = document.createElement('div'); h.className = 'pm-sec-h'; h.textContent = '🍯 Hoe gaat het bij deze pot?';
  const act = document.createElement('button'); act.type = 'button'; act.id = 'pm-pot-active'; act.className = 'pm-pot-act';
  const actInfo = document.createElement('div'); actInfo.className = 'pm-hint';
  const rel = document.createElement('label'); rel.className = 'pm-pot-rel';
  const relCb = document.createElement('input'); relCb.type = 'checkbox'; relCb.id = 'pm-pot-reliable';
  const relTxt = document.createElement('span'); relTxt.textContent = '👍 Betrouwbare gemerkte hoornaar komt terug';
  rel.append(relCb, relTxt);
  const relInfo = document.createElement('div'); relInfo.className = 'pm-hint';
  const draw = () => {
    act.textContent = '🔥 Veel activiteit — nu melden';
    actInfo.textContent = m.activityAt ? `Laatst gemeld: ${_fmtWhen(m.activityAt)}${m.activityBy ? ' door ' + m.activityBy : ''}` : 'Nog niet gemeld.';
    relCb.checked = m.reliable === true;
    relInfo.textContent = m.reliableAt ? `${m.reliable ? 'Aangezet' : 'Uitgezet'}: ${_fmtWhen(m.reliableAt)}${m.reliableBy ? ' door ' + m.reliableBy : ''}` : '';
  };
  // Fix 323: naar de cloud gaan servertijd en de eigen naam uit de rollenlijst (de regels controleren beide);
  // lokaal tonen we meteen de tijd van het toestel tot de servertijd terugkomt.
  const save = async (fields, cloudFields, note) => {
    const before = {}; Object.keys(fields).forEach(k => { before[k] = m[k]; });
    Object.assign(m, fields);
    marker.setIcon(getIconForMarker(m));
    draw();
    try { await patchMarkerInCloud(m.id, cloudFields); _logAction('lokpot', { note }, marker); }
    catch { Object.assign(m, before); marker.setIcon(getIconForMarker(m)); draw(); alert('Opslaan is niet gelukt. Probeer het later opnieuw.'); }
  };
  const myName = () => (_currentDisplayName || '').slice(0, 100);
  const canSet = canWrite(); // iedereen in het gebied (de regels controleren het gebied)
  if (canSet) {
    act.addEventListener('click', () => save(
      { activityAt: new Date().toISOString(), activityBy: myName() },
      { activityAt: serverTimestamp(), activityBy: myName() }, 'Veel activiteit bij de pot'));
    relCb.addEventListener('change', () => save(
      { reliable: relCb.checked, reliableAt: new Date().toISOString(), reliableBy: myName() },
      { reliable: relCb.checked, reliableAt: serverTimestamp(), reliableBy: myName() },
      relCb.checked ? 'Betrouwbare gemerkte hoornaar' : 'Geen betrouwbare hoornaar meer'));
  } else { act.disabled = true; relCb.disabled = true; }
  draw();
  // Fix 339: 'betrouwbaar' zit nu op de zichtlijn (gemerkte hoornaar), niet meer op de pot
  const lineHint = document.createElement('div'); lineHint.className = 'pm-hint';
  lineHint.textContent = '👍 Betrouwbaar en 📡 kandidaat voor zenderactie stel je in bij de zichtlijn: houd de lijn ingedrukt › Gemerkte hoornaar.';
  box.append(h, act, actInfo, lineHint);
  // Fix 338: opsporingsacties van deze pot opvragen (en eventueel vervolgen)
  if (m.potId) {
    const n = [...allActies.values()].filter(a => (a.potIds || []).includes(m.potId)).length;
    const ab = document.createElement('button'); ab.type = 'button'; ab.className = 'pm-pot-act';
    ab.textContent = '🎯 Opsporing' + (n ? ' (' + n + ')' : '') + '…'; // Fix 368
    ab.style.cssText = 'margin-top:8px;border-color:#0aa879;color:#047857';
    ab.addEventListener('click', () => { document.getElementById('pm-cancel')?.click(); _openActieOverview(m.potId); });
    box.appendChild(ab);
  }
  beforeEl.appendChild(box); // Fix 321: beforeEl is het vak #pm-slot-status
}
function getIconForMarker(meta, zoomOverride){
  const zoom = zoomOverride ?? (map?.getZoom() || 14);
  const band = zoom >= ZOOM_FULL ? 'F' : zoom >= ZOOM_SMALL ? 'S' : zoom >= ZOOM_DOT ? 'D' : zoom >= ZOOM_TINY ? 'T' : 'M';
  const pb = _potBadge(meta); // Fix 318: 🔥 veel activiteit (laatste 3 dagen) · 👍 betrouwbare hoornaar
  // Fix 333: gouden ster op de lokpot van waaruit de opsporing loopt
  const isStart = meta?.type === 'lokpot' && !!_potFocusId && _curActie()?.potIds?.[0] === meta.potId;
  const zb = meta?.type === 'lokpot' && meta.potId ? _zenderBadgeHtml(meta.potId) : ''; // Fix 335
  const key = [meta?.type || 'pending', band, meta?.aantal, meta?.nummer, meta?.colorKey, meta?.demo ? 1 : 0, pb, isStart ? 'S' : '', zb].join('|');
  let ic = _iconCache.get(key);
  if (!ic) {
    ic = _buildIconForMarker(meta, zoom);
    if (pb && ic?.options?.html != null && band !== 'M' && band !== 'T') {
      ic = L.divIcon({ ...ic.options, html: ic.options.html + `<span class="hz-pot-badge" aria-hidden="true">${pb}</span>`, className: (ic.options.className || '') + ' hz-pot-has-badge' });
    }
    if (zb && ic?.options?.html != null && band !== 'M') {
      ic = L.divIcon({ ...ic.options, html: ic.options.html + zb });
    }
    if (isStart && ic?.options?.html != null) {
      ic = L.divIcon({ ...ic.options, html: ic.options.html + '<span class="hz-actie-star" title="Startpot van de opsporing">⭐</span>' });
    }
    if (_iconCache.size > 500) _iconCache.clear(); _iconCache.set(key, ic);
  }
  return ic;
}
function _buildIconForMarker(meta, zoomOverride){
  // Fix 283: optionele zoomOverride — zodat ook een andere kaart dan de hoofdkaart
  // (bijv. de meldingen-kaart in de eenvoudige modus) hetzelfde zoom-afhankelijke
  // icoon (vol/klein/stip) kan tonen, gebaseerd op zijn éigen zoomniveau.
  const zoom = zoomOverride ?? (map?.getZoom() || 14);
  const type = meta?.type || 'pending';
  let icon;
  if(type==='vpin'){
    // Fix 274: altijd hetzelfde, leesbare genummerde pinnetje — geen zoom-afhankelijke
    // stip nodig, dit icoon wordt toch alleen tijdens opsporing (dus dichtbij) gebruikt.
    icon = ICONS.vpin(meta.nummer);
  } else if(type==='vlag'){
    // Fix 275: zelfde reden — altijd hetzelfde vlaggetje, geen zoom-afhankelijke variant.
    icon = ICONS.vlag(meta.colorKey);
  } else if(zoom >= ZOOM_FULL){
    // Volledig icoon met emoji + label
    if(type==='hoornaar') icon = ICONS.hoornaar(meta.aantal,'full');
    else icon = ICONS[type]?.('full') || ICONS.pending('full');
  } else if(zoom >= ZOOM_SMALL){
    // Klein icoon: alleen emoji
    if(type==='hoornaar') icon = ICONS.hoornaar(meta.aantal,'small');
    else icon = ICONS[type]?.('small') || ICONS.pending('small');
  } else if(zoom >= ZOOM_DOT){
    // Stip met letter (size 13)
    icon = (DOTS[type]||DOTS.pending)(false);
  } else if(zoom >= ZOOM_TINY){
    // Kleine stip zonder letter (size 8)
    icon = (DOTS[type]||DOTS.pending)(true);
  } else {
    // Onder ZOOM_TINY: nog kleinere stip (size 5)
    icon = (DOTS[type]||DOTS.pending)('micro');
  }
  return meta?.demo ? _wrapDemoIcon(icon) : icon;
}
// Fix 221: demo-markers krijgen een stippelrand + 🧪-badge, zodat ze in de kaart en
// het overzicht altijd herkenbaar blijven als testdata en nooit met echte data kunnen
// worden verward — outline (i.p.v. border) wijzigt de afmetingen niet, dus iconSize/
// iconAnchor van het onderliggende icoon blijven kloppen.
function _wrapDemoIcon(icon){
  const opts = icon.options || {};
  const html = '<div style="position:relative;width:100%;height:100%;outline:2px dashed #f59e0b;'
    + 'outline-offset:2px;border-radius:50%">' + (opts.html || '')
    + '<span style="position:absolute;top:-9px;right:-9px;font-size:11px;line-height:1;'
    + 'filter:drop-shadow(0 1px 1px rgba(0,0,0,.6))">🧪</span></div>';
  return L.divIcon({ className: opts.className || '', html, iconSize: opts.iconSize, iconAnchor: opts.iconAnchor });
}
// Alle markers bijwerken bij zoom
function refreshAllMarkerIcons(){
  allMarkers.forEach(m => {
    if(markersGroup.hasLayer(m)) m.setIcon(getIconForMarker(m._meta||{}));
  });
  try { _updateZenderFlyers(); } catch {} // Fix 336
}
// Labels en lijnen tonen/verbergen op basis van zoom
function refreshZoomVisibility(){
  const zoom = map?.getZoom() || 14;
  const showLabels = zoom >= ZOOM_LABELS;
  const showLines  = _currentScaleMeters() < LINES_MAX_SCALE_M;

  // Polygon labels — via Leaflet add/remove (betrouwbaarder dan display:none op tooltip)
  polygonsGroup.getLayers().forEach(layer => {
    if(!layer._labelTooltip) return;
    const onMap = map.hasLayer(layer._labelTooltip);
    if(showLabels && !onMap) layer._labelTooltip.addTo(map);
    else if(!showLabels && onMap) map.removeLayer(layer._labelTooltip);
  });

  // Fix 250: zichtlijnen + balletje + label + sector via allLines i.p.v. ruwe groepsleden.
  // linesGroup bevat naast de lijn zelf ook het startballetje — die los itereren zorgde
  // ervoor dat het balletje nooit correct herkend/verborgen werd bij deze schaal-check.
  // Fix 272: balletje-zichtbaarheid gebruikt nu dezelfde _computeVisiblePotIds()-regel
  // als applyFilters() (fix 271) — anders verscheen het bij elke zoom weer boven op een
  // zichtbaar potje-icoon, ook al had applyFilters() het net correct verborgen.
  const visiblePotIds = _computeVisiblePotIds();
  allLines.forEach(line => {
    if(!linesGroup.hasLayer(line)) return; // al om andere reden verborgen (potje/hidden/opsporingsmodus) — hier niet aankomen
    line.setStyle({ opacity: showLines ? 1 : 0 });
    if(line._startBall){
      const potIconVisible = visiblePotIds.has(line._meta?.potId);
      const wantBall = showLines && !potIconVisible;
      const inB = linesGroup.hasLayer(line._startBall);
      if(wantBall && !inB) linesGroup.addLayer(line._startBall);
      if(!wantBall && inB) linesGroup.removeLayer(line._startBall);
    }
    if(line._distLabel){
      const onMap = map.hasLayer(line._distLabel);
      if(showLines && !onMap) line._distLabel.addTo(map);
      if(!showLines && onMap) map.removeLayer(line._distLabel);
    }
    if(line._handle){
      const he = line._handle.getElement?.();
      if(he) he.style.visibility = showLines ? '' : 'hidden';
    }
    if(line._sector){
      line._sector.setStyle({ opacity: showLines ? 1 : 0, fillOpacity: showLines ? _getSectorOpacity() : 0 });
    }
  });
}
// ======================= Contextmenu infra =======================
let contextMenuEl=null;
function closeContextMenu(){
  if(contextMenuEl){
    contextMenuEl.remove(); contextMenuEl=null;
    document.removeEventListener('keydown', escClose);
    document.removeEventListener('click', closeContextMenuOnce, true);
  }
}
function positionMenu(el, x, y){
  const isMobile = window.innerWidth <= 600;
  if (isMobile) {
    // Op mobiel: menu breed, gecentreerd onderin
    el.style.left     = '50%';
    el.style.transform= 'translateX(-50%)';
    el.style.bottom   = '12px';
    el.style.top      = 'auto';
    el.style.maxWidth = (window.innerWidth - 24) + 'px';
    el.style.width    = 'max-content';
  } else {
    const pad = 6, vw = window.innerWidth, vh = window.innerHeight;
    el.style.transform = '';
    el.style.bottom    = 'auto';
    el.style.left = Math.min(vw - el.offsetWidth  - pad, Math.max(pad, x)) + 'px';
    el.style.top  = Math.min(vh - el.offsetHeight - pad, Math.max(pad, y)) + 'px';
  }
}
function escClose(e){ if(e.key==='Escape') closeContextMenu(); }
function closeContextMenuOnce(){ closeContextMenu(); }
function openMapContextMenu(latlng, x, y){
  if (_inShapeMode()) return; // Fix 322
  if(!canWrite()) return;  // volunteer mag iconen plaatsen, pending/andere niet
  closeContextMenu();
  if(!_inArea(latlng)){ _showAreaBlocked(); return; } // Fix 304
  const el=document.createElement('div');
  el.className='ctx-menu';
  // Fix 267/268: tijdens opsporingsmodus ÉN opsporing-bij-één-potje tonen we ALLEEN de
  // vlaggetjes-opties (om zendersignaal te markeren) i.p.v. de normale iconen — die zijn
  // toch al verborgen in beide gevallen.
  if(_actieId){ // Fix 329: signalen alleen binnen een opsporingsactie
    const hasFlags = allMarkers.some(m => m._meta?.type==='vlag' && _inActie(m._meta));
    // Fix 279: 'Dichtstbijzijnde cirkel verwijderen' toevoegen — direct op de cirkel zelf
    // lang-indrukken botst vaak met Geoman's eigen sleep/vergroot-handvatten (elke kleine
    // vingerbeweging tijdens het indrukken wordt dan als 'verslepen' geïnterpreteerd,
    // waardoor het contextmenu op de cirkel zelf onbetrouwbaar is). Dit werkt wel altijd.
    let nearestCircle = null, nearestDist = Infinity;
    allSearchCircles.filter(c => _inActie(c._meta)).forEach(c => {
      const d = latlng.distanceTo(c.getLatLng());
      if(d < nearestDist){ nearestDist = d; nearestCircle = c; }
    });
    const circleDeleteBtn = nearestCircle
      ? '<button data-act="delete_circle">🗑️ Dichtstbijzijnde zoekcirkel verwijderen</button>' : '';
    el.innerHTML=`<h4>📡 Signaal markeren</h4>
    <button data-flag="felgroen">🟢 Vlag: fel groen</button>
    <button data-flag="lichtgroen">🟢 Vlag: licht groen</button>
    <button data-flag="oranje">🟠 Vlag: oranje</button>
    ${hasFlags ? '<button data-flag="clear">🗑️ Vlaggetjes van deze opsporing wissen</button>' : ''}
    <button data-act="vpin">📍 Vrijwilliger-pin plaatsen</button>
    <button data-act="circle">⭕ Zoekcirkel plaatsen</button>
    ${circleDeleteBtn}`;
    el.addEventListener('click', ev=>{
      const b=ev.target.closest('button'); if(!b) return;
      closeContextMenu();
      if(b.dataset.act==='vpin'){ _openVpinNumberModal(latlng); return; }
      if(b.dataset.act==='circle'){ _createSearchCircle(latlng); return; }
      if(b.dataset.act==='delete_circle' && nearestCircle){
        try{ nearestCircle.pm?.disable(); }catch{}
        searchCircleGroup.removeLayer(nearestCircle);
        allSearchCircles = allSearchCircles.filter(x=>x!==nearestCircle);
        if(nearestCircle._meta?.id) deleteSearchCircleFromCloud(nearestCircle._meta.id);
        return;
      }
      const key = b.dataset.flag;
      if(key==='clear') _clearSignalFlags();
      else _addSignalFlag(latlng, key);
    });
    document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
    document.addEventListener('keydown',escClose);
    document.addEventListener('click',closeContextMenuOnce,true);
    return;
  }
  el.innerHTML=`<h4>Nieuwe melding</h4>
  <button data-act="mk" data-type="hoornaar">${TYPE_LABEL.hoornaar}</button>
  <button data-act="mk" data-type="nest">${TYPE_LABEL.nest}</button>
    <button data-act="mk" data-type="lokpot">${TYPE_LABEL.lokpot}</button>
  <button data-act="mk" data-type="val">${TYPE_LABEL.val}</button>`;
  el.addEventListener('click',ev=>{
    const b=ev.target.closest('button'); if(!b) return;
    closeContextMenu();
    openPropModal({
      type:b.dataset.type,
      init:{ _latlng: latlng },
      onSave:(vals)=>{
        const m = createMarkerWithPropsAt(latlng, b.dataset.type, vals);
        persistMarker(m);
        _logAction(b.dataset.type, vals, m);
      }
    });
  });
  document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
  document.addEventListener('keydown',escClose);
  document.addEventListener('click',closeContextMenuOnce,true);
}
function openMarkerContextMenu(marker, x, y){
  if (_inShapeMode()) return; // Fix 322
  closeContextMenu(); const isLokpot=(marker._meta||{}).type==='lokpot';
  const isVpin=(marker._meta||{}).type==='vpin';
  const isFocused = isLokpot && _potFocusId === marker._meta?.potId;
  const el=document.createElement('div'); el.className='ctx-menu';
  // Fix 300: wijzigen/verwijderen volgens de rechten (eigen meldingen, 1 week)
  const _canEd  = canModify(marker._meta, 'edit');
  const _canDel = canModify(marker._meta, 'delete');
  // Fix 365: kop 'Kies een actie' met het soort melding (vaste app-tekst)
  const _ctxType = TYPE_LABEL[marker._meta?.type] || (isVpin ? 'Vrijwilliger' : '');
  el.innerHTML=`<h4>Kies een actie${_ctxType ? ' · ' + _ctxType : ''}</h4>
  ${_canEd && !isVpin && !(isLokpot && (_potHasLinesLocal(marker._meta?.potId) || marker._meta?.hasLines))?'<button data-act="move">✋ Verplaatsen</button>':''}
  ${isVpin?(_canEd?'<button data-act="renumber">🔢 Nummer wijzigen</button>':''):`<button data-act="edit">${_canEd?'✏️ Eigenschappen':'👁️ Eigenschappen bekijken'}</button>`}
  ${isLokpot && canWrite()?'<button data-act="new_line">📐 Zichtlijn toevoegen</button>':''}
  ${isLokpot ? _potActieButtons(marker._meta?.potId, isFocused) : ''}
  ${marker._meta?.type==='nest' && _canRuimNest(marker._meta) ? '<button data-act="ruim">🧹 Nest geruimd melden</button>' : ''}
  ${marker._meta?.type==='nest_geruimd' && isStaff() && canWrite() ? '<button data-act="unruim">↩️ Ruiming ongedaan maken</button>' : ''}
  ${_canDel?'<button data-act="delete">🗑️ Verwijderen</button>':''}
  ${canWrite() && !_canEd ? `<div style="font-size:11px;color:#64748b;padding:6px 10px;max-width:240px;line-height:1.4">${_NO_EDIT_MSG}</div>` : ''}`;
  el.addEventListener('click',ev=>{
    const b=ev.target.closest('button'); if(!b) return; const act=b.dataset.act;
    closeContextMenu();
    setTimeout(()=>{
      if(act==='move'){
        marker.options.draggable = true;
        marker.dragging?.enable();
        marker.once('dragend', () => {
          marker.options.draggable = false;
          marker.dragging?.disable();
          persistMarker(marker);
          if(marker._meta?.type==='lokpot' && marker._meta?.potId){
            const ll = marker.getLatLng();
            movePotLines(marker._meta.potId, ll);
            allLines.forEach(l=>{
              if(l._meta?.potId===marker._meta.potId){
                l._meta.pot={lat:ll.lat,lng:ll.lng,id:marker._meta.potId};
                persistLine(l);
              }
            });
          }
        });
      } else if(act==='renumber'){
        _openVpinNumberModal(marker.getLatLng(), marker); // Fix 274: bestaande pin doorgeven i.p.v. een nieuwe aan te maken
      } else if(act==='edit'){
        if(!_canEd){ openPropModal({ type: marker._meta.type, init: {...marker._meta, _latlng: marker.getLatLng()}, readOnly: true, onSave: null }); return; } // Fix 300
        openPropModal({ type: marker._meta.type, init: {...marker._meta, _latlng: marker.getLatLng()}, onSave:(vals)=>{ applyPropsToMarker(marker, vals); persistMarker(marker); }});
      } else if(act==='ruim'){ // Fix 353
        _openRuimModal(marker);
      } else if(act==='unruim'){ // Fix 353
        _undoRuim(marker);
      } else if(act==='new_line'){
        startSightLine(marker);
      } else if(act==='pot_acties'){ // Fix 338
        _openActieOverview(marker._meta?.potId);
      } else if(act==='zender_terug' || act==='zender_weg'){ // Fix 335
        _logZender(marker._meta?.potId, act==='zender_terug' ? 'terug' : 'weg');
      } else if(act==='actie_add' || act==='actie_remove'){ // Fix 333
        const cur = _curActie(); const pid = marker._meta?.potId;
        if(cur && pid){
          if(act==='actie_add'){
            if(cur.potIds.length >= ACTIE_MAX_POTS){ alert('Er kunnen maximaal ' + ACTIE_MAX_POTS + ' lokpotten in één opsporing.'); return; }
            if(!cur.potIds.includes(pid)) cur.potIds = [...cur.potIds, pid];
          } else cur.potIds = cur.potIds.filter(x => x !== pid);
          _saveActie(cur); _refreshActieView();
        }
      } else if(act==='pot_focus'){
        _setPotFocus((isFocused || (_potFocusId && _curActie()?.potIds?.[0] === marker._meta?.potId)) ? null : marker._meta?.potId); // Fix 333
      } else if(act==='delete'){
        // Fix 300: lokpot met zichtlijnen → waarschuwen; lijnen (ook van anderen) gaan mee
        if(isLokpot && marker._meta?.potId){
          const lines = allLines.filter(l => l._meta?.potId === marker._meta.potId);
          if(lines.length){
            const me = auth.currentUser?.uid;
            const others = lines.filter(l => l._meta?.createdBy && l._meta.createdBy !== me).length;
            const msg = `Bij deze lokpot ${lines.length === 1 ? 'hoort 1 zichtlijn' : `horen ${lines.length} zichtlijnen`}` +
              (others ? ` (waarvan ${others} van andere vrijwilligers)` : '') +
              `. Die worden ook verwijderd, met hun zoekbogen.\n\nLokpot en zichtlijnen verwijderen?`;
            if(!confirm(msg)) return;
          }
          _deleteLokpotWithLines(marker);
          return;
        }
        _warnIfNotMySubarea(marker.getLatLng()); // Fix 303
        deleteMarkerAndAssociations(marker);
        if(marker._meta?.id){ deleteMarkerFromCloud(marker._meta.id); }
      }
    },0);
  });
  document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
  document.addEventListener('keydown',escClose); document.addEventListener('click',closeContextMenuOnce,true);
}
// Fix 363: geen apart menu meer voor zichtlijnen — alles staat in het kaartje
function openLineContextMenu(line){ _openLineHornetSheet(line); }
function _fixLineSector(line){
  if(line._sector){ const sid=line._sector._meta?.id; if(sid) deleteSectorFromCloud(sid); circlesGroup.removeLayer(line._sector); line._sector=null; }
  const m=line._meta||{}; const ll=line.getLatLngs();
  if(ll.length>=2 && m.pot){
    const dist=Math.max(1,m.distance||50); const brg=((m.bearing||0)+360)%360;
    const rInner=Math.max(1,dist-25), rOuter=dist+25;
    const sector=createSectorLayer({id:genId('sect'),pot:m.pot,distance:dist,color:m.color||'#ffcc00',bearing:brg,rInner,rOuter,angleLeft:30,angleRight:30,steps:36,flightId:m.id}).addTo(circlesGroup);
    registerSector(sector); line._sector=sector; sector._line=line;
    persistSector(sector);
  }
}
function openLineNoteModal(line){
  const modal = document.getElementById('line-note-modal');
  const inp   = document.getElementById('lnm-note');
  const save  = document.getElementById('lnm-save');
  const cancel= document.getElementById('lnm-cancel');
  if(!modal) return;
  if(inp) inp.value = line._meta?.note || '';
  modal.classList.remove('hidden');
  function cleanup(){ if(save) save.onclick=null; if(cancel) cancel.onclick=null; modal.classList.add('hidden'); }
  if(cancel) cancel.onclick = ()=>cleanup();
  if(save) save.onclick = ()=>{
    line._meta = line._meta || {};
    line._meta.note = inp?.value?.trim() || '';
    persistLine(line);
    cleanup();
  };
}
// ======================= Modal (icon properties) =======================
// prop-modal elementen worden in openPropModal opgezocht
// ======================= Fix 310: reacties bij een melding =======================
// Iedereen in het gebied mag een regel toevoegen (max 100 tekens). Eerdere reacties kan niemand
// wijzigen; staf (gebiedsbeheerder, coördinator, admin) kan een ongepaste reactie wissen.
let _commentToken = 0, _lastCommentAt = 0;
function _fmtCommentTime(c){
  const s = c.createdAt?.seconds; if(!s) return 'zojuist';
  return new Date(s*1000).toLocaleString('nl-NL', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
}
async function _renderComments(markerId, beforeEl){
  let box = document.getElementById('pm-comments');
  if(!markerId){ box?.remove(); return; }
  if(!box){
    box = document.createElement('section'); box.id = 'pm-comments'; box.className = 'pm-sec'; // Fix 321
  }
  if(beforeEl && box.parentElement !== beforeEl) beforeEl.appendChild(box); // Fix 321: beforeEl is het vak #pm-slot-comments
  box.replaceChildren();
  const h = document.createElement('div'); h.className = 'pm-sec-h'; h.textContent = '💬 Reacties';
  const list = document.createElement('div'); list.id = 'pm-comment-list'; list.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:160px;overflow:auto';
  const loading = document.createElement('div'); loading.style.cssText = 'font-size:12px;color:#94a3b8'; loading.textContent = 'Laden…'; list.appendChild(loading);
  box.append(h, list);
  if(canWrite()){
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;margin-top:8px';
    const inp = document.createElement('input'); inp.id = 'pm-comment-input'; inp.type = 'text'; inp.maxLength = 100;
    inp.placeholder = 'Reactie toevoegen (max 100 tekens)';
    inp.style.cssText = 'flex:1;min-width:0;padding:7px 9px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px';
    const btn = document.createElement('button'); btn.id = 'pm-comment-add'; btn.type = 'button'; btn.textContent = 'Plaats';
    btn.style.cssText = 'padding:7px 12px;border:0;border-radius:6px;background:#0aa879;color:#fff;font-weight:600;cursor:pointer';
    const cnt = document.createElement('div'); cnt.style.cssText = 'font-size:11px;color:#94a3b8;margin-top:3px'; cnt.textContent = 'Een reactie kun je achteraf niet meer wijzigen.';
    inp.addEventListener('input', () => { cnt.textContent = `${inp.value.length}/100 — een reactie kun je achteraf niet meer wijzigen.`; });
    btn.addEventListener('click', async () => {
      const text = inp.value.trim().slice(0, 100);
      if(!text) return;
      if(Date.now() - _lastCommentAt < 10000){ cnt.textContent = 'Even wachten voor de volgende reactie…'; return; } // Fix 315: zelfde als de regels
      btn.disabled = true;
      try { await addComment(markerId, text, _currentDisplayName || ''); _lastCommentAt = Date.now(); inp.value = ''; cnt.textContent = 'Geplaatst.'; await load(); }
      catch { cnt.textContent = 'Plaatsen mislukt (te snel na je vorige reactie?).'; }
      finally { btn.disabled = false; }
    });
    row.append(inp, btn); box.append(row, cnt);
  }
  const my = ++_commentToken;
  async function load(){
    let items = [];
    try { items = await listComments(markerId); } catch { if(my === _commentToken){ list.replaceChildren(); const e=document.createElement('div'); e.style.cssText='font-size:12px;color:#94a3b8'; e.textContent='Reacties konden niet worden geladen.'; list.appendChild(e);} return; }
    if(my !== _commentToken) return; // intussen ander icoon geopend
    items.sort((a, b) => (a.createdAt?.seconds || 9e12) - (b.createdAt?.seconds || 9e12));
    list.replaceChildren();
    if(!items.length){ const e=document.createElement('div'); e.style.cssText='font-size:12px;color:#94a3b8'; e.textContent='Nog geen reacties.'; list.appendChild(e); return; }
    items.forEach(c => {
      const it = document.createElement('div'); it.style.cssText = 'background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;font-size:13px;color:#0f172a';
      const meta = document.createElement('div'); meta.style.cssText = 'font-size:11px;color:#64748b;margin-bottom:2px;display:flex;justify-content:space-between;gap:6px';
      const who = document.createElement('span'); who.textContent = `${c.by || 'Onbekend'} · ${_fmtCommentTime(c)}`;
      meta.appendChild(who);
      if(isStaff()){
        const del = document.createElement('button'); del.type = 'button'; del.textContent = '🗑️'; del.title = 'Reactie wissen';
        del.style.cssText = 'border:0;background:none;cursor:pointer;font-size:12px;padding:0';
        del.addEventListener('click', async () => { if(!confirm('Deze reactie wissen?')) return; try { await deleteComment(c.id); await load(); } catch { alert('Wissen mislukt.'); } });
        meta.appendChild(del);
      }
      const txt = document.createElement('div'); txt.textContent = c.text || '';
      it.append(meta, txt); list.appendChild(it);
    });
    list.scrollTop = list.scrollHeight;
  }
  load();
}
function openPropModal({type, init={}, onSave, readOnly=false}){
  if (_inShapeMode()) return; // Fix 322: niet tijdens tekenen of vorm bewerken
  const modalEl2 = document.getElementById('prop-modal');
  if(!modalEl2){ console.warn('[UI] prop-modal ontbreekt'); return; }
  const pmDate2   = document.getElementById('pm-date');
  const pmBy2     = document.getElementById('pm-by');
  const pmAmount2 = document.getElementById('pm-amount');
  const pmSave2   = document.getElementById('pm-save');
  if(pmSave2) pmSave2.disabled = false; // Fix 214: vangnet — nooit starten met een (per ongeluk) uitgeschakelde knop
  const pmCancel2 = document.getElementById('pm-cancel');
  const pmTitle   = document.getElementById('pm-title');
  const pmColorRow= document.getElementById('pm-color-row');
  // Titel
  const titles = { ...TYPE_LABEL };
  if(pmTitle) pmTitle.textContent = titles[type] || 'Icoon eigenschappen';
  // Velden vullen
  const pmNote2 = document.getElementById('pm-note');
  if(pmDate2) pmDate2.value = init.date || nowISODate();
  if(pmBy2) pmBy2.value = init.by || _currentDisplayName || '';
  if(pmNote2) pmNote2.value = init.note || '';
  // Foto — Fix 212
  const pmPhotoPreview = document.getElementById('pm-photo-preview');
  const pmPhotoImg     = document.getElementById('pm-photo-img');
  const pmPhotoInput   = document.getElementById('pm-photo-input');
  const pmPhotoRemove  = document.getElementById('pm-photo-remove');
  const pmPhotoStatus  = document.getElementById('pm-photo-status');
  let _pmPhotoNewFile = null, _pmPhotoRemoved = false;
  if (pmPhotoInput) pmPhotoInput.value = '';
  if (pmPhotoStatus) pmPhotoStatus.textContent = '';
  if (init.photoUrl) {
    if (pmPhotoImg) pmPhotoImg.src = init.photoUrl;
    if (pmPhotoPreview) pmPhotoPreview.style.display = 'block';
    if (pmPhotoRemove) pmPhotoRemove.style.display = 'inline-block';
  } else {
    if (pmPhotoPreview) pmPhotoPreview.style.display = 'none';
    if (pmPhotoRemove) pmPhotoRemove.style.display = 'none';
  }
  if (pmPhotoInput) pmPhotoInput.onchange = () => {
    const f = pmPhotoInput.files?.[0];
    if (!f) return;
    _pmPhotoNewFile = f; _pmPhotoRemoved = false;
    if (pmPhotoImg) pmPhotoImg.src = URL.createObjectURL(f);
    if (pmPhotoPreview) pmPhotoPreview.style.display = 'block';
    if (pmPhotoRemove) pmPhotoRemove.style.display = 'inline-block';
    if (pmPhotoStatus) pmPhotoStatus.textContent = '';
  };
  if (pmPhotoRemove) pmPhotoRemove.onclick = () => {
    _pmPhotoRemoved = true; _pmPhotoNewFile = null;
    if (pmPhotoInput) pmPhotoInput.value = '';
    if (pmPhotoPreview) pmPhotoPreview.style.display = 'none';
    if (pmPhotoRemove) pmPhotoRemove.style.display = 'none';
    if (pmPhotoStatus) pmPhotoStatus.textContent = '';
  };
  const onlyH = document.querySelector('.only-hoornaar');
  if(onlyH) onlyH.style.display = (type==='hoornaar' ? 'grid' : 'none');
  if(type==='hoornaar' && pmAmount2) pmAmount2.value = (init.aantal!=null ? init.aantal : '');
  // Fix 374: oud veld 'zenderactie' bij de lokpot verwijderd (hoort bij de zichtlijn)
  // Nesttype — alleen bij nest
  const pmNesttypeRow = document.getElementById('pm-nesttype-row');
  const _isNestish = (type==='nest' || type==='nest_geruimd'); // Fix 359: nesttype ook zichtbaar bij geruimd (ingeklapt)
  if(pmNesttypeRow) pmNesttypeRow.style.display = (_isNestish ? 'block' : 'none');
  _arrangeNestDetails(type, init); // Fix 359
  if(_isNestish){
    const pmNesttype = document.getElementById('pm-nesttype');
    if(pmNesttype) pmNesttype.value = init.nesttype || '';
    _renderIconChoice('pm-nesttype-icons', 'pm-nesttype', NEST_TYPES, readOnly); // Fix 347
  }
  // Ruiming — alleen bij nest_geruimd
  const pmRuimingRow = document.getElementById('pm-ruiming-row');
  if(pmRuimingRow) pmRuimingRow.style.display = (type==='nest_geruimd' ? 'block' : 'none');
  if(type==='nest_geruimd'){
    const pmRuimer  = document.getElementById('pm-ruimer');
    const pmMethode = document.getElementById('pm-methode');
    const pmSuccesJa = document.getElementById('pm-succes-ja');
    const pmSuccesNee= document.getElementById('pm-succes-nee');
    if(pmRuimer)   pmRuimer.value   = init.ruimer  || '';
    if(pmMethode)  pmMethode.value  = init.methode || '';
    if(pmSuccesJa)  pmSuccesJa.checked  = (init.succes === 'ja');
    if(pmSuccesNee) pmSuccesNee.checked = (init.succes !== 'ja');
    const pmRd = document.getElementById('pm-ruimdate'); // Fix 359
    if(pmRd){ pmRd.value = init.ruimDate || ''; pmRd.max = nowISODate(); pmRd.disabled = !!readOnly; }
    _renderIconChoice('pm-methode-icons', 'pm-methode', RUIM_METHODES, readOnly); // Fix 359
  }
  // Val-specifiek — alleen bij val
  const pmValRow = document.getElementById('pm-val-row');
  if(pmValRow) pmValRow.style.display = (type==='val' ? 'block' : 'none');
  if(type==='val'){
    const pmValtype      = document.getElementById('pm-valtype');
    const pmKoninginnen  = document.getElementById('pm-koninginnen');
    if(pmValtype)     pmValtype.value     = init.valtype     || '';
    if(pmKoninginnen) pmKoninginnen.value = init.koninginnen != null ? init.koninginnen : '';
    _renderValtypeIcons(readOnly); // Fix 340
  }
  // Kleur verbergen (is voor polygonen, niet iconen)
  if(pmColorRow) pmColorRow.classList.add('hidden');

  // ── Broninfo sectie (GBIF / waarneming.nl) ───────────────────────────────
  const srcBlock = document.getElementById('pm-source-block');
  const srcRows  = document.getElementById('pm-source-rows');
  if (srcBlock && srcRows) {
    const src = init.source || '';
    if (src === 'GBIF' || src === 'waarneming.nl') {
      srcRows.innerHTML = '';
      function srcRow(label, val, link) {
        if (!val && !link) return;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:6px;align-items:baseline';
        const lbl = document.createElement('span');
        lbl.style.cssText = 'color:#94a3b8;min-width:110px;flex-shrink:0';
        lbl.textContent = label;
        const val2 = document.createElement('span');
        val2.style.cssText = 'color:#334155;word-break:break-word';
        if (link) {
          const a = document.createElement('a');
          a.href = safeUrl(link); a.target = '_blank'; a.rel = 'noopener noreferrer'; // Fix 295
          a.style.cssText = 'color:#0aa879;text-decoration:none';
          a.textContent = val || link;
          val2.appendChild(a);
        } else {
          val2.textContent = val;
        }
        row.appendChild(lbl); row.appendChild(val2);
        srcRows.appendChild(row);
      }
      const LIFE = { 'ADULT':'Volwassen', 'JUVENILE':'Juveniel', 'LARVA':'Larve', 'PUPA':'Pop', 'EGG':'Ei', 'UNKNOWN':'' };
      const SEX  = { 'FEMALE':'Vrouwtje', 'MALE':'Mannetje', 'HERMAPHRODITE':'Hermafrodiet', 'UNKNOWN':'' };
      const BASIS= { 'HUMAN_OBSERVATION':'Menselijke observatie', 'MACHINE_OBSERVATION':'Sensor/camera', 'PRESERVED_SPECIMEN':'Specimen', 'LITERATURE':'Literatuur', 'MATERIAL_CITATION':'Materiaalcitaat', 'OCCURRENCE':'' };

      srcRow('Bron', src);
      if (src === 'GBIF') {
        srcRow('Dataset', init.gbifDataset);
        srcRow('Locatie', init.gbifLocality);
        srcRow('Levensstadium', LIFE[init.gbifLifestage] || init.gbifLifestage);
        srcRow('Geslacht', SEX[init.gbifSex] || init.gbifSex);
        srcRow('Gedrag', init.gbifBehavior);
        srcRow('Registratietype', BASIS[init.gbifBasis] || init.gbifBasis);
        srcRow('Land', init.gbifCountry);
        if (init.gbifCoordPrec) srcRow('Nauwkeurigheid', '±' + init.gbifCoordPrec + 'm');
        if (init.gbifCoordUncertainty) srcRow('Onzekerheid coord.', '±' + init.gbifCoordUncertainty + 'm');
        if (init.gbifCoordJittered) srcRow('Locatie', '⚠️ Afgeronde coördinaat — positie bij benadering');
        if (init.gbifIssues) srcRow('Opmerkingen', init.gbifIssues);
        if (init.gbifUrl) srcRow('GBIF link', 'Bekijk op gbif.org', init.gbifUrl);
      } else {
        srcRow('Locatie', init.location);
        srcRow('Validatiestatus', init.validationStatus);
        if (init.permalink) srcRow('Link', 'Bekijk op waarneming.nl', init.permalink);
      }
      srcBlock.style.display = 'block';
    } else {
      srcBlock.style.display = 'none';
    }
  }
  // Read-only modus (geïmporteerde waarnemingen)
  const ro = readOnly || !onSave;
  const fields = ['pm-date','pm-by','pm-amount','pm-note','pm-nesttype','pm-ruimer','pm-methode','pm-valtype','pm-koninginnen','pm-photo-input'];
  fields.forEach(id=>{ const el=document.getElementById(id); if(el){ el.disabled=ro; el.style.opacity=ro?'0.7':''; } });
  ['pm-succes-ja','pm-succes-nee'].forEach(id=>{ const el=document.getElementById(id); if(el) el.disabled=ro; });
  if (pmPhotoRemove) pmPhotoRemove.style.display = (ro || !init.photoUrl) ? 'none' : 'inline-block';
  // Fix 321: alleen-lezen → lege velden en foto-knoppen weglaten
  const _pick = modalEl2.querySelector('.pm-photo-pick'); if (_pick) _pick.style.display = ro ? 'none' : '';
  modalEl2.querySelectorAll('#pm-photo-row > .pm-hint:not(#pm-photo-status)').forEach(e => { e.style.display = ro ? 'none' : ''; });
  const _photoRow = document.getElementById('pm-photo-row'); if (_photoRow) _photoRow.style.display = (ro && !init.photoUrl) ? 'none' : '';
  const _noteRow = document.getElementById('pm-note-row'); if (_noteRow) _noteRow.style.display = (ro && !init.note) ? 'none' : '';
  if(pmSave2) pmSave2.style.display = ro ? 'none' : '';
  if(pmCancel2) pmCancel2.textContent = ro ? 'Sluiten' : 'Annuleren';
  // Hint tonen bij read-only eigen markers (niet bij GBIF/import)
  const isImportMarker = init.source === 'GBIF' || init.source === 'waarneming.nl';
  let hintEl = document.getElementById('pm-edit-hint');
  if (!hintEl) {
    hintEl = document.createElement('div');
    hintEl.id = 'pm-edit-hint';
    hintEl.className = 'pm-hint pm-edit-hint';
    modalEl2.querySelector('.pm-body')?.appendChild(hintEl); // Fix 321
  }
  hintEl.textContent = (ro && !isImportMarker && canWrite()) ? '✏️ Lang indrukken op het icoon om te wijzigen' : '';
  _renderPotStatus(type === 'lokpot' && init.id ? allMarkers.find(x => x._meta?.id === init.id) : null, document.getElementById('pm-slot-status')); // Fix 318/321
  _renderValCatch(type === 'val' && init.id ? allMarkers.find(x => x._meta?.id === init.id) : null, document.getElementById('pm-slot-status')); // Fix 340
  _renderComments(init.id && !isImportMarker ? init.id : null, document.getElementById('pm-slot-comments')); // Fix 310/321
  modalEl2.querySelector('.pm-body')?.scrollTo?.(0, 0);
  // Modal tonen
  modalEl2.classList.remove('hidden');
  // Adres ophalen via reverse geocode
  const pmAddr = document.getElementById('pm-address');
  if(pmAddr){
    pmAddr.textContent = '📍 adres ophalen…';
    const ll = init._latlng || init.latlng;
    const lat = ll?.lat ?? init.lat;
    const lng = ll?.lng ?? init.lng;
    if(lat != null && lng != null){
      fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&addressdetails=1`, {headers:{'Accept-Language':'nl'}})
        .then(r=>r.json())
        .then(d=>{
          const a = d.address || {};
          const road   = a.road || a.pedestrian || a.path || '';
          const nr     = a.house_number || '';
          const city   = a.city || a.town || a.village || a.hamlet || '';
          pmAddr.textContent = '📍 ' + [road + (nr ? ' ' + nr : ''), city].filter(Boolean).join(', ');
        })
        .catch(()=>{ pmAddr.textContent = ''; });
    } else {
      pmAddr.textContent = '';
    }
  }
  function cleanup(){
    if(pmCancel2) pmCancel2.onclick=null;
    if(pmSave2) { pmSave2.onclick=null; pmSave2.disabled=false; } // Fix 214: anders blijft de knop uit na een geslaagde foto-upload
    modalEl2.classList.add('hidden');
  }
  if(pmCancel2) pmCancel2.onclick = ()=>cleanup();
  if(pmSave2) pmSave2.onclick = async ()=>{
    const pmNote3 = document.getElementById('pm-note');
    const vals={ date: pmDate2?.value || nowISODate(), by: pmBy2?.value || '', note: pmNote3?.value?.trim()||'' };
    if(type==='hoornaar' && pmAmount2){ const a=parseInt(pmAmount2.value,10); if(!isNaN(a)) vals.aantal=a; }
    if(type==='lokpot'){
      // Fix 362: 'sender' wordt niet meer via de pot gezet (bestaande waarde blijft staan)
    }
    if(type==='nest' || type==='nest_geruimd'){ // Fix 359
      const v = document.getElementById('pm-nesttype')?.value;
      if(v) vals.nesttype = v;
    }
    if(type==='nest_geruimd'){
      const r = document.getElementById('pm-ruimer')?.value?.trim();
      const m = document.getElementById('pm-methode')?.value;
      const s = document.getElementById('pm-succes-ja')?.checked ? 'ja' : 'nee';
      if(r) vals.ruimer  = r;
      if(m) vals.methode = m;
      vals.succes = s;
      const rd = document.getElementById('pm-ruimdate')?.value; // Fix 359
      if(rd && /^\d{4}-\d{2}-\d{2}$/.test(rd)) vals.ruimDate = rd;
    }
    if(type==='val'){
      const vt = document.getElementById('pm-valtype')?.value;
      const kn = parseInt(document.getElementById('pm-koninginnen')?.value, 10);
      if(vt) vals.valtype = vt;
      if(!isNaN(kn)) vals.koninginnen = kn;
    }
    // Foto — Fix 212/213
    if (_pmPhotoNewFile) {
      pmSave2.disabled = true;
      if (pmPhotoStatus) { pmPhotoStatus.textContent = '📤 Foto uploaden…'; pmPhotoStatus.style.color = '#94a3b8'; }
      try {
        const photo = await _saveActionPhoto(_pmPhotoNewFile, genId('photo'));
        vals.photoUrl = photo.url; vals.photoPath = photo.path;
        if (init.photoPath) deleteActionPhoto(init.photoPath); // oude foto opruimen (hoeft niet af te wachten)
      } catch (e) {
        pmSave2.disabled = false;
        if (pmPhotoStatus) { pmPhotoStatus.textContent = '⚠️ Foto uploaden mislukt: ' + e.message; pmPhotoStatus.style.color = '#dc2626'; }
        return; // niet verder opslaan — gebruiker kan het nogmaals proberen zonder de rest van het formulier kwijt te raken
      }
    } else if (_pmPhotoRemoved) {
      vals.photoUrl = null; vals.photoPath = null;
      if (init.photoPath) deleteActionPhoto(init.photoPath);
    }
    onSave && onSave(vals); cleanup();
  };
}

// Kleur picker modal voor polygonen
function openColorModal(currentColor, onSave){
  const modal = document.getElementById('color-modal');
  const cmColor = document.getElementById('cm-color');
  const cmSave  = document.getElementById('cm-save');
  const cmCancel= document.getElementById('cm-cancel');
  if(!modal) return;
  if(cmColor) cmColor.value = currentColor || '#0aa879';
  modal.classList.remove('hidden');
  function cleanup(){ if(cmSave) cmSave.onclick=null; if(cmCancel) cmCancel.onclick=null; modal.classList.add('hidden'); }
  if(cmCancel) cmCancel.onclick = ()=>cleanup();
  if(cmSave) cmSave.onclick = ()=>{ onSave && onSave(cmColor?.value || '#0aa879'); cleanup(); };
}
// ======================= Filter modal =======================
function openFilterModal(){
  let modal = document.getElementById('filter-modal');
  if(!modal){
    modal = document.createElement('div');
    modal.id = 'filter-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9100;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)';
    modal.innerHTML = `
      <div style="background:#fff;border-radius:12px;padding:20px 24px;min-width:260px;max-width:90vw;box-shadow:0 8px 32px rgba(0,0,0,.25)">
        <h3 style="margin:0 0 14px;font-size:15px;color:#0f172a">🔽 Filter</h3>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:14px">
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_hoornaar" checked/> ${iconHtml('hoornaar',18)} ${TYPE_LABEL.hoornaar}</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_nest" checked/> ${iconHtml('nest',20)} ${TYPE_LABEL.nest}</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_nest_geruimd" checked/> ${iconHtml('nest_geruimd',16)} ${TYPE_LABEL.nest_geruimd}</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_lokpot" checked/> ${iconHtml('lokpot',18)} ${TYPE_LABEL.lokpot}</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_val" checked/> ${iconHtml('val',18)} ${TYPE_LABEL.val}</label>

          <div style="border-top:1px solid #e2e8f0;margin-top:4px;padding-top:10px;display:flex;flex-direction:column;gap:8px">
            <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_show_lines" checked/> 🧭 Zichtlijnen tonen</label>
            <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_show_polygons" checked/> ▭ Polygonen tonen</label>
            <label id="fm_poly_outline_row" style="display:flex;align-items:center;gap:8px;margin-left:28px;font-size:13px;color:#475569"><input type="checkbox" id="fm_poly_outline"/> Alleen de omtrek (geen vulkleur)</label>
            <label style="display:flex;align-items:center;gap:8px">🗺️ Grens tonen
              <select id="fm_grens" style="margin-left:auto;padding:5px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;background:#fff">
                <option value="uit">Uit</option><option value="gemeente">Gemeente</option><option value="wijk">Wijken</option>
              </select></label>
            <div style="font-size:10px;color:#94a3b8;margin-top:-4px">Bij tekenen van een deelgebied klikken de punten op de grens vast. Vanaf ingezoomd niveau.</div>
          </div>

          <button id="fm_tracking_mode_btn" type="button" style="margin-top:6px;width:100%;padding:9px 12px;border-radius:8px;border:1px solid #e2e8f0;background:#f8fafc;color:#475569;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px">
            <span>🎯</span><span>Opsporingsmodus (alleen zichtlijnen)</span>
          </button>
          <div style="font-size:10px;color:#94a3b8;margin-top:-2px">Verbergt alle iconen én polygonen, toont alleen zichtlijnen. Alleen bij jou (lokaal).</div>
          <button id="fm_actie_overview_btn" type="button" style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid #a7f3d0;background:#ecfdf5;color:#047857;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px">
            <span>🕓</span><span>Laatste opsporingsacties</span>
          </button>

          <div style="border-top:1px solid #e2e8f0;margin-top:4px;padding-top:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span style="font-size:13px;color:#475569">📅 Periode van de meldingen</span>
              <span id="fm_period_label" style="font-size:13px;font-weight:600;color:#0aa879">Alles</span>
            </div>
            <input type="range" id="fm_period_slider" min="0" max="7" value="0" style="width:100%;accent-color:#0aa879;cursor:pointer"/>
            <div style="display:flex;justify-content:space-between;margin-top:2px">
              <span style="font-size:10px;color:#94a3b8">Alles</span>
              <span style="font-size:10px;color:#94a3b8">Laatste jaar</span>
            </div>
            <div style="font-size:10px;color:#94a3b8;margin-top:4px">Toont alleen meldingen (iconen) met een datum in deze periode. Geldt niet voor de opsporingsacties.</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:16px">
          <button id="fm_reset" style="flex:1;padding:8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-size:13px">Reset</button>
          <button id="fm_apply" style="flex:2;padding:8px;border-radius:6px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-size:13px;font-weight:600">Toepassen</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    // Slider label
    const sl = modal.querySelector('#fm_period_slider');
    const lb = modal.querySelector('#fm_period_label');
    sl.addEventListener('input', ()=>{ lb.textContent = (PERIOD_STEPS[+sl.value]||PERIOD_STEPS[0]).label; });
    // Reset
    modal.querySelector('#fm_reset').addEventListener('click', ()=>{
      if(_trackingMode) _setTrackingMode(false); // eerst opsporingsmodus uit (herstelt oude stand)
      ['fm_hoornaar','fm_nest','fm_nest_geruimd','fm_lokpot','fm_val','fm_show_lines','fm_show_polygons'].forEach(id=>{ const el=modal.querySelector('#'+id); if(el) el.checked=true; });
      sl.value='0'; lb.textContent='Alles';
      modal.querySelector('#fm_poly_outline').checked = false;
      modal.querySelector('#fm_show_polygons')?.dispatchEvent(new Event('change')); // Fix 345
      // Fix 309: GBIF is geen filter meer voor de gebruiker (instelling per gebied)
    });
    // Apply
    modal.querySelector('#fm_apply').addEventListener('click', ()=>{
      [['fm_hoornaar','f_type_hoornaar'],['fm_nest','f_type_nest'],['fm_nest_geruimd','f_type_nest_geruimd'],
       ['fm_lokpot','f_type_lokpot'],['fm_val','f_type_val'],
       ['fm_show_lines','f_show_lines'],['fm_show_polygons','f_show_polygons']].forEach(([src,dst])=>{
        const srcEl=modal.querySelector('#'+src); const dstEl=$(dst);
        if(srcEl && dstEl) dstEl.checked=srcEl.checked;
      });
      const dstSlider=$('f_period_slider'); if(dstSlider){ dstSlider.value=sl.value; updatePeriodLabel(+sl.value); }
      const dstOutline=$('f_poly_outline'); if(dstOutline) dstOutline.checked=modal.querySelector('#fm_poly_outline').checked;
      const gr = modal.querySelector('#fm_grens')?.value; if (gr && gr !== _grensMode) _setGrensMode(gr); // Fix 377

      applyFilters();
      refreshZoomVisibility();
      _closeFilterModal();
      _updateFilterBadge();
    });
    // Opsporingsmodus — Fix 251: verhuisd van de zijbalk naar hier, het is feitelijk een filter
    modal.querySelector('#fm_tracking_mode_btn').addEventListener('click', () => _setTrackingMode(!_trackingMode));
    modal.querySelector('#fm_actie_overview_btn').addEventListener('click', () => { _closeFilterModal(); _openActieOverview(); }); // Fix 337
    modal.addEventListener('click', e=>{ if(e.target===modal) _closeFilterModal(); });
  }
  // Sync huidige staat naar modal
  [['f_type_hoornaar','fm_hoornaar'],['f_type_nest','fm_nest'],['f_type_nest_geruimd','fm_nest_geruimd'],
   ['f_type_lokpot','fm_lokpot'],['f_type_val','fm_val'],
   ['f_show_lines','fm_show_lines'],['f_show_polygons','fm_show_polygons']].forEach(([src,dst])=>{
    const srcEl=$(src); const dstEl=modal.querySelector('#'+dst);
    if(srcEl && dstEl) dstEl.checked=srcEl.checked;
  });
  const sl=$('f_period_slider'); const fmSl=modal.querySelector('#fm_period_slider');
  if(sl && fmSl){ fmSl.value=sl.value; modal.querySelector('#fm_period_label').textContent=(PERIOD_STEPS[+sl.value]||PERIOD_STEPS[0]).label; }
  // Fix 345: 'alleen omtrek' hoort bij 'polygonen tonen' en is alleen zichtbaar als die aan staat
  const _syncOutlineRow = () => { const r = modal.querySelector('#fm_poly_outline_row'); if(r) r.style.display = modal.querySelector('#fm_show_polygons')?.checked ? 'flex' : 'none'; };
  const _pc = modal.querySelector('#fm_show_polygons');
  if(_pc && !_pc.dataset.outlineSync){ _pc.addEventListener('change', _syncOutlineRow); _pc.dataset.outlineSync = '1'; }
  _syncOutlineRow();
  const fo=$('f_poly_outline'); const fmFo=modal.querySelector('#fm_poly_outline');
  if(fo && fmFo) fmFo.checked=fo.checked;
  const fg = modal.querySelector('#fm_grens'); if (fg) fg.value = _grensMode; // Fix 377
  _updateTrackingModeButton(); // knop-uiterlijk in het (net gemaakte of hergebruikte) modal bijwerken
  modal.style.display='flex';
}
function _closeFilterModal(){ const m=document.getElementById('filter-modal'); if(m) m.style.display='none'; }
function _updateFilterBadge(){
  const allTypes = ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot','f_type_val'].every(id=>$(id)?.checked!==false);
  const period = +($('f_period_slider')?.value||0);
  const gbifOn = false; // Fix 309: geen gebruikersfilter meer
  const linesOff = $('f_show_lines')?.checked===false;
  const polygonsOff = $('f_show_polygons')?.checked===false;
  const active = !allTypes || period>0 || gbifOn || linesOff || polygonsOff || _trackingMode;
  const wrapper = document.querySelector('.pm-icon-filter');
  if(wrapper) wrapper.classList.toggle('filter-active', active);
  const svgPath = document.querySelector('.pm-icon-filter path');
  if(svgPath) svgPath.setAttribute('fill', active ? '#0aa879' : '#d97706');
}

// ======================= Actie log =======================
const _actionLog = [];
let _actionLogPeriod = 'week'; // standaard week
let _actionLogScope  = 'auto'; // 'own' | 'all' | 'auto'
let _actionLogShowAll = false;
const ACTION_PAGE_SIZE = 10;

// ── Schrijf actie naar Firestore ──────────────────────────────────────────
async function _persistAction(type, meta, markerId, latlng, memEntry) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const zone = normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
  const year = $('sel-year')?.value || DEFAULT_YEAR;

  // Adres ophalen via reverse geocode
  let address = '';
  if (latlng?.lat != null && latlng?.lng != null) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latlng.lat}&lon=${latlng.lng}&format=json&addressdetails=1`, {headers:{'Accept-Language':'nl'}});
      const d = await r.json();
      const a = d.address || {};
      const road = a.road || a.pedestrian || a.path || '';
      const nr   = a.house_number || '';
      const city = a.city || a.town || a.village || a.hamlet || '';
      address = [road + (nr ? ' ' + nr : ''), city].filter(Boolean).join(', ');
    } catch { /* geocode optioneel */ }
  }

  // In-memory entry bijwerken met adres
  if (memEntry && address) {
    memEntry.address = address;
    _renderActionLog();
  }

  try {
    const _entry = {
      type,
      markerId: markerId || null,
      note:     meta?.note   || '',
      by:       meta?.by     || _currentDisplayName || '',
      zone,
      year,
      date:     new Date().toISOString().slice(0,10),
      ts:       serverTimestamp(),
      displayName: _currentDisplayName || '',
      address,
      lat: latlng?.lat || null,
      lng: latlng?.lng || null,
    };
    await addDoc(collection(_db, 'activity', uid, 'log'), _entry);
    // Fix 306: kopie per gebied, zodat beheerders/coördinatoren alleen acties van hún gebied
    // kunnen lezen (de regels zijn dan afdwingbaar op het pad zoneActivity/<gebied>)
    // Fix 311: verloopt na 30 dagen (Firestore TTL-beleid op veld expireAt ruimt hem op)
    if (zone) { try { await addDoc(collection(_db, 'zoneActivity', zone, 'log'), { ..._entry, uid, expireAt: Timestamp.fromMillis(Date.now() + 30 * 86400000) }); } catch {} }
  } catch(e) { console.warn('[activity] opslaan mislukt'); }
}

function _logAction(type, meta, marker){
  if(marker && marker._areaBlocked) return; // Fix 304: niet opgeslagen (buiten gebied) → niet loggen
  const labels = { ...TYPE_LABEL, polygon:'Deelgebied', vpin:'Vrijwilliger-pin', vlag:'Signaal-vlaggetje', searchcircle:'Zoekcirkel' };
  const icons  = { hoornaar: iconHtml('hoornaar'), nest: iconHtml('nest'), nest_geruimd: iconHtml('nest_geruimd'), lokpot: iconHtml('lokpot'), val: iconHtml('val'), polygon:'⬡', vpin:'📍', vlag:'🚩', searchcircle:'⭕' };
  const label  = labels[type] || type;
  const icon   = icons[type]  || '\u{1F4CD}';
  const time   = new Date().toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'});
  const zone   = normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
  const markerId = marker?._meta?.id || null;
  const latlng = marker?.getLatLng?.() || null;
  const entry = { icon, label, time, note: meta?.note||'', by: meta?.by||_currentDisplayName||'', marker, type, zone, markerId, ts: Date.now(), address: '' };
  _actionLog.unshift(entry);
  if(_actionLog.length > 100) _actionLog.pop();
  _renderActionLog();
  _persistAction(type, meta, markerId, latlng, entry);
}

// ── Laad acties uit Firestore ─────────────────────────────────────────────
async function _loadActivityLog() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const el = document.getElementById('action-log-list');
  if (el) el.innerHTML = '<div style="color:#94a3b8;font-size:12px;padding:6px 0">Laden…</div>';

  const effectiveScope = (_actionLogScope === 'auto')
    ? (isStaff() ? 'all' : 'own') // Fix 302: ook deelgebied-coördinator
    : _actionLogScope;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - (_actionLogPeriod === 'week' ? 7 : 1));
  const cutoffStr = cutoff.toISOString().slice(0,10);

  try {
    let entries = [];

    if (effectiveScope === 'own' || !isStaff()) { // Fix 306: ook deelgebied-coördinator
      let snap;
      try {
        snap = await getDocs(query(collection(_db, 'activity', uid, 'log'),
          where('date','>=', cutoffStr), orderBy('date','desc'), orderBy('ts','desc'), limit(200)));
      } catch(qErr) {
        // Index nog niet aangemaakt — probeer simpelere query
        if (qErr.code === 'failed-precondition' || qErr.message?.includes('index')) {
          snap = await getDocs(collection(_db, 'activity', uid, 'log'));
        } else { throw qErr; } // permissions of andere fout — gooi door
      }
      snap.forEach(d => { const data=d.data(); if(data.date>=cutoffStr) entries.push({...data,uid}); });
    } else if (_currentRole === 'admin') {
      const allUids = await _getAllUidsInZones();
      for (const u of allUids) {
        let snap;
        try {
          snap = await getDocs(query(collection(_db, 'activity', u, 'log'),
            where('date','>=', cutoffStr), orderBy('date','desc'), orderBy('ts','desc'), limit(100)));
        } catch(qErr) {
          if (qErr.code === 'failed-precondition' || qErr.message?.includes('index')) {
            try { snap = await getDocs(collection(_db, 'activity', u, 'log')); } catch { continue; }
          } else { continue; }
        }
        snap.forEach(d => { const data=d.data(); if(data.date>=cutoffStr) entries.push({...data,uid:u}); });
      }
    } else {
      // Fix 306: gebiedsbeheerder/coördinator — eigen acties + de gebiedskopie van zijn gebieden
      const loadInto = async (ref, tag) => {
        let snap;
        try {
          snap = await getDocs(query(ref, where('date','>=', cutoffStr), orderBy('date','desc'), orderBy('ts','desc'), limit(200)));
        } catch(qErr) {
          if (qErr.code === 'failed-precondition' || qErr.message?.includes('index')) {
            try { snap = await getDocs(ref); } catch { return; }
          } else { return; }
        }
        snap.forEach(d => { const data=d.data(); if(data.date>=cutoffStr) entries.push({...data, uid: data.uid || tag}); });
      };
      await loadInto(collection(_db, 'activity', uid, 'log'), uid);
      for (const z of _currentZones) {
        const before = entries.length;
        await loadInto(collection(_db, 'zoneActivity', z, 'log'), null);
        // eigen acties staan al in de lijst → dubbele uit de gebiedskopie weghalen
        const added = entries.splice(before).filter(e => e.uid && e.uid !== uid);
        entries.push(...added);
      }
    }

    // Fix 298: coördinator ziet van anderen alleen acties in zijn eigen gebieden (voorheen ook
    // acties van die gebruikers in andere gebieden). Eigen acties blijven altijd zichtbaar.
    if (_currentRole !== 'admin') {
      entries = entries.filter(e => e.uid === uid || _currentZones.includes(normalizeZone(e.zone || '')));
    }
    entries.sort((a,b) => (b.ts?.seconds||0) - (a.ts?.seconds||0));

    const icons  = { hoornaar: iconHtml('hoornaar'), nest: iconHtml('nest'), nest_geruimd: iconHtml('nest_geruimd'), lokpot: iconHtml('lokpot'), val: iconHtml('val'), polygon:'⬡', vpin:'📍', vlag:'🚩', searchcircle:'⭕' };
    const labels = { ...TYPE_LABEL, polygon:'Deelgebied', vpin:'Vrijwilliger-pin', vlag:'Signaal-vlaggetje', searchcircle:'Zoekcirkel' };
    _actionLog.length = 0;
    entries.forEach(e => {
      const ts = e.ts?.seconds ? new Date(e.ts.seconds*1000) : new Date();
      const liveMarker = e.markerId ? allMarkers.find(m => m._meta?.id === e.markerId) : null;
      _actionLog.push({
        icon: icons[e.type]||'📍', label: labels[e.type]||e.type,
        time: ts.toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'}),
        date: e.date, note: e.note||'', by: e.by||e.displayName||'',
        zone: e.zone||'', type: e.type, markerId: e.markerId,
        isOwn: e.uid===uid, marker: e.type==='polygon' ? null : (liveMarker||null), address: e.address||'',
      });
    });
    _actionLogShowAll = false;
    _renderActionLog();
  } catch(e) {
    console.warn('[activity] laden mislukt:', e.code || e.message);
    if (e.code === 'permission-denied') {
      const el2 = document.getElementById('action-log-list');
      if (el2) el2.innerHTML = '<div style="color:#f59e0b;font-size:11px;padding:6px 0">⚠️ Firestore rules niet bijgewerkt — upload firestore.rules</div>';
    } else {
      _renderActionLog();
    }
  }
}

async function _getAllUidsInZones() {
  // Haal alle users op waarvan zones overlappen met _currentZones (of alle voor admin)
  const snap = await getDocs(collection(_db, 'roles'));
  const uids = [];
  snap.forEach(d => {
    const data = d.data();
    if (!data.role || data.role === 'pending') return;
    if (_currentRole === 'admin') { uids.push(d.id); return; }
    // Manager: alleen users in eigen zones
    const userZones = (data.zones||[]).map(normalizeZone);
    if (userZones.some(z => _currentZones.includes(z))) uids.push(d.id);
  });
  return uids;
}

function _renderActionLog(){
  const el = document.getElementById('action-log-list');
  if(!el) return;

  const canSeeAll = isStaff(); // Fix 302: ook deelgebied-coördinator
  const effectiveScope = (_actionLogScope==='auto') ? (isStaff()?'all':'own') : _actionLogScope;

  // Header
  const mkBtn = (dp, ds, label, activeVal, activeCurrent) => {
    const isAct = activeCurrent === activeVal;
    const base = dp ? (isAct ? '#0aa879' : '#fff') : (isAct ? '#0f172a' : '#fff');
    const col  = dp ? (isAct ? '#fff' : '#64748b') : (isAct ? '#fff' : '#94a3b8');
    const bord = dp ? '#cbd5e1' : '#e2e8f0';
    return `<button ${dp?`data-p="${dp}"`:`data-s="${ds}"`} class="al-btn${isAct?' al-active':''}"
      style="padding:3px 10px;font-size:11px;border-radius:12px;border:1px solid ${bord};cursor:pointer;background:${base};color:${col}">${label}</button>`;
  };
  const headerHtml = `<div style="display:flex;gap:5px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
    ${mkBtn('day',null,'Vandaag',_actionLogPeriod,'day')}
    ${mkBtn('week',null,'Week',_actionLogPeriod,'week')}
    ${canSeeAll ? mkBtn(null,'own','Mijn',effectiveScope,'own') + mkBtn(null,'all','Iedereen',effectiveScope,'all') : ''}
  </div>`;

  if(!_actionLog.length){
    el.innerHTML = headerHtml + '<div style="color:#94a3b8;font-size:12px;padding:6px 0">Geen acties in deze periode.</div>';
  } else {
    const visible = _actionLogShowAll ? _actionLog : _actionLog.slice(0, ACTION_PAGE_SIZE);
    const hasMore = !_actionLogShowAll && _actionLog.length > ACTION_PAGE_SIZE;
    let rows = '';
    let lastDate = '';
    visible.forEach((a, idx) => {
      if (a.date && a.date !== lastDate) {
        const today = new Date().toISOString().slice(0,10);
        const yesterday = new Date(Date.now()-86400000).toISOString().slice(0,10);
        const dateLabel = a.date===today ? 'Vandaag' : a.date===yesterday ? 'Gisteren' : a.date;
        rows += `<div style="font-size:10px;color:#94a3b8;padding:6px 0 2px;font-weight:600;text-transform:uppercase;letter-spacing:.5px">${dateLabel}</div>`;
        lastDate = a.date;
      }
      const showBy = (effectiveScope==='all' || !a.isOwn) && a.by;
      const byLine = showBy
        ? `<div style="font-size:11px;color:#64748b">${escHtml(a.by)}${a.zone?' · '+escHtml(a.zone):''}</div>`
        : (a.zone ? `<div style="font-size:11px;color:#94a3b8">${a.zone}</div>` : '');
      rows += `<div data-idx="${idx}" class="al-row" style="display:flex;gap:8px;align-items:flex-start;padding:5px 4px;border-bottom:1px solid #f1f5f9;cursor:${a.marker?'pointer':'default'};border-radius:4px">
        <span style="font-size:15px;flex-shrink:0">${a.icon}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;color:#1e293b">${escHtml(a.label)}</div>
          ${a.address ? `<div style="font-size:11px;color:#0aa879;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">📍 ${escHtml(a.address)}</div>` : ''}
          ${a.note ? `<div style="font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(a.note)}</div>` : ''}
          ${byLine}
        </div>
        <span style="font-size:11px;color:#94a3b8;flex-shrink:0">${a.time}</span>
      </div>`;
    });
    if (hasMore) {
      rows += `<button id="al-more-btn" style="width:100%;margin-top:6px;padding:6px;border-radius:6px;border:1px solid #e2e8f0;background:#f8fafc;color:#64748b;cursor:pointer;font-size:12px">
        Meer… (${_actionLog.length - ACTION_PAGE_SIZE} meer)</button>`;
    }
    el.innerHTML = headerHtml + rows;
  }

  // Filter knoppen
  el.querySelectorAll('.al-btn').forEach(btn => {
    btn.addEventListener('mouseenter', ()=>{ if(!btn.classList.contains('al-active')) btn.style.background='#f1f5f9'; });
    btn.addEventListener('mouseleave', ()=>{ if(!btn.classList.contains('al-active')) btn.style.background=''; });
    btn.addEventListener('click', () => {
      if (btn.dataset.p) _actionLogPeriod = btn.dataset.p;
      if (btn.dataset.s) { _actionLogScope = btn.dataset.s; }
      _loadActivityLog();
    });
  });

  // Meer knop
  el.querySelector('#al-more-btn')?.addEventListener('click', () => {
    _actionLogShowAll = true;
    _renderActionLog();
  });

  // Klikbare rijen
  el.querySelectorAll('.al-row').forEach(row => {
    const idx = parseInt(row.dataset.idx);
    const a = _actionLog[idx];
    // Fix 317: deelgebied-actie → kaart naar dat deelgebied
    if (a?.type === 'polygon') {
      const pl = polygonsGroup.getLayers().find(l => l._props?.id === a.markerId);
      if (!pl) return;
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => { window._setSidebar?.(false); try { map.fitBounds(pl.getBounds(), { padding: [30, 30] }); } catch {} });
      return;
    }
    if (!a?.marker) return;
    row.addEventListener('mouseenter', ()=>row.style.background='#f1f5f9');
    row.addEventListener('mouseleave', ()=>row.style.background='');
    row.addEventListener('click', ()=>{
      window._setSidebar?.(false);
      openPropModal({
        type: a.type,
        init: {...a.marker._meta, _latlng: a.marker.getLatLng()},
        onSave:(vals)=>{ applyPropsToMarker(a.marker, vals); persistMarker(a.marker); a.note=vals.note||''; _renderActionLog(); }
      });
    });
  });
}

// ======================= Marker workflow =======================
function attachMarkerPopup(marker){
  const m=marker._meta||{};
  const cap = s => s ? s.charAt(0).toUpperCase()+s.slice(1) : '';
  const typeLabel = m.type==='hoornaar'?(m.aantal?TYPE_LABEL.hoornaar+' (\u00d7'+m.aantal+')':TYPE_LABEL.hoornaar)
    :m.type==='nest'?TYPE_LABEL.nest:m.type==='nest_geruimd'?TYPE_LABEL.nest_geruimd
    :m.type==='lokpot'?TYPE_LABEL.lokpot:m.type==='val'?TYPE_LABEL.val:'Icoon';
  // Fix 359: oude popup-HTML verwijderd (werd niet meer getoond); klik opent het eigenschappenvenster
  // Klik op marker opent eigenschappen in prop-modal (inclusief GBIF brondata)
  marker.unbindPopup();
  marker.unbindTooltip();
  marker.on('click', (e)=>{
    L.DomEvent.stopPropagation(e);
    if (_inShapeMode()) return; // Fix 322: tijdens tekenen geen meldingen openen
    const isImport = m.source === 'GBIF' || m.source === 'waarneming.nl';
    // Klik toont eigenschappen altijd — bewerkbaar alleen via contextmenu "Eigenschappen"
    openPropModal({
      type: m.type,
      init: {...m, _latlng: marker.getLatLng()},
      readOnly: true,  // klik = altijd lezen; wijzigen via lang indrukken → Eigenschappen
      onSave: null
    });
  });
}
function applyPropsToMarker(marker, vals){
  const m=marker._meta||{};
  if(vals.date) m.date=vals.date; else delete m.date;
  if(vals.by) m.by=vals.by; else delete m.by;
  if(vals.note!==undefined){ if(vals.note) m.note=vals.note; else delete m.note; }
  if('photoUrl' in vals){
    if(vals.photoUrl){ m.photoUrl=vals.photoUrl; m.photoPath=vals.photoPath||null; }
    else { delete m.photoUrl; delete m.photoPath; }
  }
  if(m.type==='hoornaar'){ if(vals.aantal!=null) m.aantal=vals.aantal; else delete m.aantal; }
  if(m.type==='nest' || m.type==='nest_geruimd'){ // Fix 359
    if(vals.nesttype) m.nesttype=vals.nesttype; else delete m.nesttype;
  }
  if(m.type==='nest_geruimd'){
    if(vals.ruimDate) m.ruimDate=vals.ruimDate; // Fix 359
    if(vals.ruimer)  m.ruimer=vals.ruimer;   else delete m.ruimer;
    if(vals.methode) m.methode=vals.methode; else delete m.methode;
    if(vals.succes)  m.succes=vals.succes;   else delete m.succes;
  }
  if(m.type==='val'){
    if(vals.valtype)           m.valtype=vals.valtype;         else delete m.valtype;
    // Fix 340: koninginnen worden alleen via het blok +1/−1 bijgewerkt (niet via het formulier)
  }
  if(m.type==='vpin'){
    if(vals.nummer!=null) m.nummer=vals.nummer; else delete m.nummer;
  }
  if(m.type==='vlag'){
    if(vals.colorKey) m.colorKey=vals.colorKey; else delete m.colorKey;
  }
  marker.setIcon(getIconForMarker(m));
  marker._meta=m; attachMarkerPopup(marker);
}
function placeMarkerAt(latlng, type='pending'){
  const id = genId('mk'); let marker;
  // Fix 275: vrijwilliger-pin is WEL direct sleepbaar (als schaakstukken) — alle andere
  // markers blijven bewust niet vrij draggable, verplaatsen gaat daar via het contextmenu.
  const alwaysDraggable = (type==='vpin');
  if(type==='lokpot'){ const potId=genId('pot'); marker=L.marker(latlng,{draggable:false}); marker._meta={id,type,potId}; }
  else { marker=L.marker(latlng,{draggable:alwaysDraggable}); marker._meta={id,type:(type||'pending')}; }
  marker.setIcon(getIconForMarker(marker._meta));
  // Mobiel: long-press opent contextmenu (preventDefault stopt browser download-dialoog)
  let _mLpTimer = null;
  marker.on('contextmenu', e=>{
    e.originalEvent?.preventDefault(); e.originalEvent?.stopPropagation();
    if(shouldDebounce()) return;
    openMarkerContextMenu(marker, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });
  if(alwaysDraggable){
    // Fix 276: voor direct-sleepbare markers (vpin) NIET de touchstart-met-preventDefault-
    // aanpak hieronder gebruiken — die bleek Leaflet's eigen sleepherkenning op mobiel te
    // blokkeren (preventDefault() op touchstart voorkwam dat een vinger-sleepbeweging als
    // drag werd opgepikt). In plaats daarvan: een gewone tik (zonder verschuiving, dus
    // Leaflet's eigen click-onderdrukking-na-drag werkt hier in ons voordeel) opent het menu.
    marker.on('click', e=>{
      if(shouldDebounce()) return;
      openMarkerContextMenu(marker, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
    });
  } else {
    marker.on('touchstart', e=>{
      e.originalEvent?.preventDefault();
      const t = e.originalEvent?.touches?.[0];
      _mLpTimer = setTimeout(()=>{
        if(shouldDebounce()) return;
        openMarkerContextMenu(marker, t?.clientX||0, t?.clientY||0);
      }, 600);
    }, {passive: false});
    marker.on('touchend touchmove', ()=>clearTimeout(_mLpTimer));
  }
  // Verplaatsen via drag
  if(canWrite()){
    marker.on('drag', () => {
      // Lokpot: lijnen en sectoren live meeverplaatsen
      if(marker._meta?.type === 'lokpot' && marker._meta?.potId) {
        const newLL = marker.getLatLng();
        movePotLines(marker._meta.potId, newLL);
      }
    });
    marker.on('dragend', () => {
      persistMarker(marker);
      // Na dragend ook lijnen/sectoren persisteren
      if(marker._meta?.type === 'lokpot' && marker._meta?.potId) {
        const newLL = marker.getLatLng();
        allLines.forEach(l => {
          if(l._meta?.potId === marker._meta.potId) {
            l._meta.pot = { lat: newLL.lat, lng: newLL.lng, id: marker._meta.potId };
            persistLine(l);
          }
        });
      }
    });
  }
  allMarkers.push(marker); markersGroup.addLayer(marker); attachMarkerPopup(marker);
  return marker;
}
function createMarkerWithPropsAt(latlng, type, vals){
  const marker = placeMarkerAt(latlng, type);
  applyPropsToMarker(marker, vals);
  return marker;
}
function deleteMarkerAndAssociations(marker, remote=false){
  const meta=marker._meta||{};
  // Fix 300: remote (van een ander toestel) → niets in cloud/Storage aanraken; lijnen en bogen
  // komen dan zelf als 'removed' binnen.
  if(!remote && meta.type==='lokpot' && meta.potId){ removePotAssociations(meta.potId); }
  if(!remote && meta.photoPath){ deleteActionPhoto(meta.photoPath); } // Fix 215: foto opruimen uit Storage
  if(_potFocusId && meta.potId===_potFocusId){ _setPotFocus(null); } // Fix 264: focus opheffen als het gefocuste potje weg is
  markersGroup.removeLayer(marker); allMarkers = allMarkers.filter(m=>m!==marker);
}
// Fix 221: demo-account-herkenning — hergebruikt om testdata van dit account apart te
// markeren (demo:true), zodat het nooit met echte waarnemingen kan worden verward.
const DEMO_EMAIL = 'demo@hoornaarzoeken.nl';
function _isDemoAccount(){
  return (auth.currentUser?.email || '').toLowerCase() === DEMO_EMAIL;
}

// ======================= Fix 304: gebiedsgrens =======================
// Meldingen mogen alleen binnen de deelgebieden van het actieve gebied, plus 2 km marge.
// Zonder deelgebieden geldt (nog) geen grens. De admin is uitgezonderd (zelfde als de regels).
// marge per gebied instelbaar door admin/gebiedsbeheerder (config/settings_<gebied>.marginKm), standaard 2 km
let _areaMarginM = 2000;
function _kmTxt(m){ return (Math.round(m / 100) / 10).toString().replace('.', ',') + ' km'; }
function _areaMsg(){ return `🚫 Deze plek ligt meer dan ${_kmTxt(_areaMarginM)} buiten het gebied. Meld dit in het gebied waar het hoort (kies dat gebied bovenin).`; }
function _areaPolygons(){
  const zone = normalizeZone($('sel-group')?.value || '');
  return polygonsGroup.getLayers().filter(l => l._props && (!l._props.zoneId || normalizeZone(l._props.zoneId) === zone));
}
function _ringOf(layer){
  let ring = layer.getLatLngs();
  while (Array.isArray(ring) && ring.length && Array.isArray(ring[0])) ring = ring[0];
  return Array.isArray(ring) ? ring : [];
}
// afstand (meter) van punt tot lijnstuk a-b, in een lokale vlakke projectie (ruim nauwkeurig genoeg voor 2 km)
function _distToSegM(p, a, b){
  const k = 111320, kx = k * Math.cos(p.lat * Math.PI / 180);
  const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * k;
  const bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * k;
  const dx = bx - ax, dy = by - ay, len2 = dx*dx + dy*dy;
  let t = len2 ? -(ax*dx + ay*dy) / len2 : 0; t = Math.max(0, Math.min(1, t));
  const cx = ax + t*dx, cy = ay + t*dy;
  return Math.sqrt(cx*cx + cy*cy);
}
function _inArea(latlng){
  try {
    if (_currentRole === 'admin' || !latlng) return true;
    const polys = _areaPolygons();
    if (!polys.length) return true;
    const p = L.latLng(latlng.lat, latlng.lng);
    for (const l of polys) {
      if (_pointInPolygonLayer(p, l)) return true;
      const r = _ringOf(l);
      for (let i = 0; i < r.length; i++) {
        if (_distToSegM(p, r[i], r[(i + 1) % r.length]) <= _areaMarginM) return true;
      }
    }
    return false;
  } catch { return true; }
}
function _showAreaBlocked(){
  document.getElementById('subarea-toast')?.remove();
  const t = document.createElement('div'); t.id = 'subarea-toast'; t.textContent = _areaMsg();
  t.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);z-index:9300;background:#dc2626;color:#fff;font-weight:600;font-size:14px;padding:10px 16px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:90vw;text-align:center';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}
// rechthoek om alle deelgebieden + marge (voor kaartgrens en voor de controle in de regels)
function _areaBBox(extraM = 0){
  const polys = _areaPolygons(); if (!polys.length) return null;
  let s = 90, n = -90, w = 180, e = -180;
  polys.forEach(l => _ringOf(l).forEach(q => { s = Math.min(s, q.lat); n = Math.max(n, q.lat); w = Math.min(w, q.lng); e = Math.max(e, q.lng); }));
  const m = _areaMarginM + extraM, dLat = m / 111320, dLng = m / (111320 * Math.cos(((s + n) / 2) * Math.PI / 180));
  const r6 = v => Math.round(v * 1e6) / 1e6;
  return { s: r6(s - dLat), n: r6(n + dLat), w: r6(w - dLng), e: r6(e + dLng) };
}
let _areaBoundsStored;      // undefined = nog niet geladen; null = geen grens
let _gbifVisible = true;    // Fix 309: GBIF-waarnemingen tonen in dit gebied (config/settings_<gebied>.showGbif)
let _areaSyncTimer = null;
function _onPolygonsChanged(){
  clearTimeout(_areaSyncTimer);
  _areaSyncTimer = setTimeout(() => {
    // kaart begrenzen (admin niet): gebied + 2 km + 3 km kijkruimte
    try {
      const vb = _currentRole === 'admin' ? null : _areaBBox(3000);
      if (vb) { map.setMaxBounds(L.latLngBounds([vb.s, vb.w], [vb.n, vb.e])); map.options.maxBoundsViscosity = 0.8; }
      else map.setMaxBounds(null);
    } catch {}
    _syncAreaBoundsToCloud();
    _maybeFitToMySubareas(); // Fix 306
  }, 1500);
}
// gebiedsbeheerder/admin bewaart de rechthoek per jaar in config/settings_<gebied>, zodat ook de
// Firestore-regels meldingen ver buiten het gebied tegenhouden
async function _syncAreaBoundsToCloud(){
  if (!canEdit() || _areaBoundsStored === undefined) return;
  const zone = normalizeZone($('sel-group')?.value || ''); const year = $('sel-year')?.value || DEFAULT_YEAR;
  if (!zone) return;
  const b = _areaBBox(0);
  if (JSON.stringify(b) === JSON.stringify(_areaBoundsStored)) return;
  try {
    await setDoc(doc(_db, 'config', `settings_${zone}`), { [`bounds_${year}`]: b }, { merge: true });
    _areaBoundsStored = b;
  } catch (e) { console.warn('[app] gebiedsgrens opslaan mislukt'); }
}
// admin.js meldt een gewijzigde marge → opnieuw laden en grens bijwerken (alleen als dat gebied open staat)
window.addEventListener('hz-area-settings', (ev) => {
  const zone = normalizeZone($('sel-group')?.value || '');
  if (normalizeZone(ev.detail?.zone || '') !== zone) return;
  _loadAreaBounds(zone, $('sel-year')?.value || DEFAULT_YEAR).then(() => _onPolygonsChanged());
});
async function _loadAreaBounds(zone, year){
  _areaBoundsStored = undefined;
  try {
    const snap = await getDoc(doc(_db, 'config', `settings_${zone}`));
    const d = snap.exists() ? snap.data() : {};
    const km = Number(d.marginKm);
    _areaMarginM = Number.isFinite(km) && km >= 0 && km <= 25 ? km * 1000 : 2000;
    _areaBoundsStored = d[`bounds_${year}`] ?? null;
    const g = d.showGbif !== false;
    if (g !== _gbifVisible) { _gbifVisible = g; try { applyFilters(); } catch {} }
  } catch { _areaBoundsStored = undefined; }
}
function persistMarker(marker){
  const m=marker._meta||{}; if(!m.id) m.id=genId('mk'); marker._meta=m;
  let ll=marker.getLatLng();
  // Fix 304: buiten gebied + 2 km → niet opslaan; nieuw icoon weghalen of terugzetten
  if(!_inArea(ll)){
    _showAreaBlocked();
    if(marker._savedLL){
      marker.setLatLng(marker._savedLL);
      if(m.type==='lokpot' && m.potId) movePotLines(m.potId, marker._savedLL);
    } else {
      marker._areaBlocked = true;
      deleteMarkerAndAssociations(marker, true);
    }
    return;
  }
  marker._savedLL = L.latLng(ll.lat, ll.lng);
  const doc = {
    id:m.id, type:m.type, lat:ll.lat, lng:ll.lng,
    date:m.date||null, by:m.by||null, aantal:m.aantal!=null? m.aantal:null,
    potId:m.potId||null, note:m.note||null,
    nesttype:m.nesttype||null,
    ruimer:m.ruimer||null, methode:m.methode||null, succes:m.succes||null,
    ruimDate:m.ruimDate||null, // Fix 359
    valtype:m.valtype||null, // Fix 340: koninginnen/catchLog niet meer meesturen (eigen atomaire teller)
    photoUrl:m.photoUrl||null, photoPath:m.photoPath||null,
    nummer:m.nummer!=null?m.nummer:null, colorKey:m.colorKey||null,
    actieId:m.actieId||null // Fix 329
  };
  if(_isDemoAccount()) doc.demo = true;
  if(!_SHARED_TYPES.includes(m.type)) _warnIfNotMySubarea(ll); // Fix 303
  saveMarkerToCloud(doc);
}
// ======================= Zichtlijnen =======================
const R_EARTH=6371000;
const toRad=d=>d*Math.PI/180, toDeg=r=>r*180/Math.PI;
function bearingBetween(a,b){
  const phi1=toRad(a.lat),phi2=toRad(b.lat), dlam=toRad(b.lng-a.lng);
  const y=Math.sin(dlam)*Math.cos(phi2);
  const x=Math.cos(phi1)*Math.sin(phi2)-Math.sin(phi1)*Math.cos(phi2)*Math.cos(dlam);
  const theta=Math.atan2(y,x); return (toDeg(theta)+360)%360;
}
function destinationPoint(start,distance,bearingDeg){
  const delta=distance/R_EARTH, theta=toRad(bearingDeg), phi1=toRad(start.lat), lam1=toRad(start.lng);
  const sin1=Math.sin(phi1), cos1=Math.cos(phi1), sind=Math.sin(delta), cosd=Math.cos(delta);
  const sin2=sin1*cosd + cos1*sind*Math.cos(theta); const phi2=Math.asin(sin2);
  const y=Math.sin(theta)*sind*cos1; const x=cosd - sin1*sin2; const lam2=lam1+Math.atan2(y,x);
  return L.latLng(toDeg(phi2),((toDeg(lam2)+540)%360)-180);
}
function arcPoints(center,radius,startDeg,endDeg,steps=32){
  // Begrens arc tot max 360 graden om banaan-effect te voorkomen
  const total = Math.max(-360, Math.min(360, endDeg - startDeg));
  const step  = total / steps;
  const pts   = [];
  for(let i=0;i<=steps;i++) pts.push(destinationPoint(center, radius, startDeg+step*i));
  return pts;
}
function registerLine(line){ if(!allLines.includes(line)) allLines.push(line); }
// Fix 240: klein balletje bij het startpunt (potje) van een zichtlijn — diameter is
// max 2x de lijndikte, schaalt dus automatisch mee met de dikte-instelling.
function _syncStartBall(line){
  const meta = line._meta || {};
  const ll = line.getLatLngs(); if(!ll || !ll.length) return;
  const start = ll[0];
  const color = meta.color || '#ffcc00';
  const r = _getLineWeight(); // straal = lijndikte → doorsnee = 2x lijndikte
  if(line._startBall){ line._startBall.setLatLng(start); line._startBall.setStyle({radius:r, color, fillColor:color}); }
  else { line._startBall = L.circleMarker(start, {radius:r, color, weight:0, fillColor:color, fillOpacity:1, interactive:false}).addTo(linesGroup); }
}
function _removeStartBall(line){
  if(line._startBall){ linesGroup.removeLayer(line._startBall); line._startBall=null; }
}
function registerSector(sector){
  if(!allSectors.includes(sector)) allSectors.push(sector);
  // Fix 363: tik op de gekleurde boog opent het kaartje van de zichtlijn. Een melding die
  // op de boog ligt gaat voor (die ligt in een hogere laag). Rechtsklik / lang indrukken op
  // de boog blijft het gewone menu voor een nieuwe melding.
  if (!sector._hzClick) {
    sector._hzClick = true;
    sector.on('click', (e) => {
      if (!sector._line || _inShapeMode() || _sightDrawActive) return;
      L.DomEvent.stopPropagation(e);
      if (shouldDebounce()) return;
      _openLineHornetSheet(sector._line);
    });
  }
}
// Fix 239: handle-balletje schaalt mee met het zoomniveau (was altijd vast 12px)
function makeHandleIcon(zoom){
  const z = zoom ?? (map?.getZoom() || 14);
  const size = Math.round(Math.max(6, Math.min(26, 12 * Math.pow(2, z - 16))));
  return L.divIcon({className:'line-handle', html:'<div></div>', iconSize:[size,size], iconAnchor:[size/2,size/2]});
}
function refreshAllHandleIcons(){
  const z = map?.getZoom() || 14;
  allLines.forEach(l => { if(l._handle) l._handle.setIcon(makeHandleIcon(z)); });
}

function _isSectorValid(meta) {
  if (!meta) return false;
  const {bearing, rInner, rOuter, distance} = meta;
  if (isNaN(bearing) || bearing == null) return false;
  if (isNaN(rInner)  || rInner  < 0)    return false;
  if (isNaN(rOuter)  || rOuter  <= 0)   return false;
  if (isNaN(distance)|| distance <= 0)  return false;
  if (rOuter > 50000) return false; // > 50km is sowieso fout
  return true;
}

// Fix 247: bij een (bijna) witte kleur is de sector-outline nauwelijks zichtbaar tegen de
// kaartondergrond — geef dan een grijze rand i.p.v. wit-op-wit. Andere kleuren blijven
// gewoon hun eigen kleur als outline houden.
function _isNearWhite(hex){
  hex = (hex||'').replace('#','');
  if(hex.length===3) hex = hex.split('').map(c=>c+c).join('');
  if(!/^[0-9a-fA-F]{6}$/.test(hex)) return false;
  const num = parseInt(hex,16);
  const r=(num>>16)&255, g=(num>>8)&255, b=num&255;
  return r>235 && g>235 && b>235;
}
function _sectorOutlineColor(color){
  return _isNearWhite(color) ? '#8a8a8a' : color;
}

function createSectorLayer({id, pot, distance, color='#ffcc00', bearing, rInner, rOuter, angleLeft=30, angleRight=30, steps=36, flightId}){
  // Saniteer waarden
  bearing   = ((parseFloat(bearing)  || 0) + 360) % 360;
  rInner    = Math.max(0, Math.min(parseFloat(rInner)  || 0, 49000));
  rOuter    = Math.max(1, Math.min(parseFloat(rOuter)  || 50, 50000));
  distance  = Math.max(1, parseFloat(distance) || 50);
  angleLeft = Math.max(1, Math.min(parseFloat(angleLeft)  || 30, 175));
  angleRight= Math.max(1, Math.min(parseFloat(angleRight) || 30, 175));
  if (rInner >= rOuter) rInner = Math.max(0, rOuter - 25);

  const center = L.latLng(pot.lat, pot.lng);
  const start  = bearing - angleLeft;
  const end    = bearing + angleRight;
  const outer  = arcPoints(center, rOuter, start, end, steps);
  const inner  = arcPoints(center, rInner, end,   start, steps);
  const ring   = [...outer, ...inner];
  const poly   = L.polygon(ring, {color:_sectorOutlineColor(color), weight:1, dashArray:'6 6', fillColor:color, fillOpacity:_getSectorOpacity()});
  poly._meta   = { id, type:'sector', pot, distance, color, bearing, rInner, rOuter, angleLeft, angleRight, steps, flightId };
  return poly;
}

// ── Verwijder corrupte sectoren (zonder gekoppelde lijn of met ongeldige data) ──
function _cleanupOrphanSectors() {
  const toRemove = [];
  circlesGroup.eachLayer(layer => {
    if (!layer._meta || layer._meta.type !== 'sector') return;
    // Fix 297: een sector zonder (nog) geladen lijn NIET meer uit de cloud verwijderen —
    // op een trage verbinding kan de lijn na 3 seconden nog onderweg zijn, en dan werd een
    // goede boog definitief gewist. Zodra de lijn binnenkomt wordt de boog alsnog gekoppeld.
    const linkedLine = allLines.find(l => l._meta?.id === layer._meta?.flightId);
    if (!linkedLine) { console.log('[sector] nog geen lijn bij sector', layer._meta?.id, '— overgeslagen'); return; }
    // Sector met ongeldige data
    if (!_isSectorValid(layer._meta)) { toRemove.push(layer); return; }
  });
  toRemove.forEach(s => {
    const id = s._meta?.id;
    if (id) deleteSectorFromCloud(id);
    circlesGroup.removeLayer(s);
    const idx = allSectors.indexOf(s);
    if (idx > -1) allSectors.splice(idx, 1);
    console.log('[sector] corrupte sector verwijderd:', id);
  });
  if (toRemove.length > 0) {
    console.log(`[sector] ${toRemove.length} corrupte sector(en) opgeruimd`);
  }
  return toRemove.length;
}

// Fix 240: klein balletje bij het startpunt (potje) van elke zichtlijn — diameter is
// exact 2x de lijndikte, dus schaalt automatisch mee met de dikte-instelling.
function _syncLineStartBall(line){
  const meta = line._meta || {};
  const ll = line.getLatLngs(); if(!ll || !ll.length) return;
  const start = ll[0];
  const color = meta.color || '#ffcc00';
  const w = _getLineWeight();
  const r = w * 2 * 3; // straal = 2x dikte, x3 vergroot op verzoek → doorsnee = 12x dikte
  // Fix 269: interactive:false bleek onvoldoende om klikken/tikken écht te laten
  // doorvallen naar het icoon eronder (zelfde probleem als bij verborgen polygonen in
  // fix 268) — dwing daarom ook hier expliciet pointer-events:none af op het DOM-element.
  const noPointerEvents = (b) => { const el = b?.getElement?.(); if(el) el.style.pointerEvents = 'none'; };
  if(line._startBall){
    line._startBall.setLatLng(start);
    line._startBall.setStyle({radius:r, color, fillColor:color});
    noPointerEvents(line._startBall);
  } else {
    const ball = L.circleMarker(start, {radius:r, color, weight:0, fillColor:color, fillOpacity:1, interactive:false, pane:'startBallPane'});
    line._startBall = ball;
    // Fix 254: concrete aanwijzing was dat het "bestaat al"-pad hierboven het balletje WEL
    // herstelt — en dat pad roept, anders dan de aanmaak hieronder, ook expliciet
    // setLatLng() aan (niet alleen setStyle()). Die stond bij het aanmaken nog niet.
    // In plaats van te blijven gokken over de exacte timing: dwing dezelfde correctie
    // (positie + straal) een paar keer af, op meerdere momenten na aanmaken, zodat het
    // hoe dan ook een keer ná de volledige toevoeging aan de kaart valt.
    const reapply = () => { ball.setLatLng(start); ball.setStyle({radius:r, color, fillColor:color}); noPointerEvents(ball); };
    reapply();
    requestAnimationFrame(reapply);
    setTimeout(reapply, 60);
    setTimeout(reapply, 300);
  }
}

function setSightLineColor(line,color,save=false){
  line.setStyle({color});
  line._meta=line._meta||{}; line._meta.color=color;
  _syncLineStartBall(line);
  if(line._sector){
    line._sector.setStyle({color:_sectorOutlineColor(color), fillColor:color});
    line._sector._meta.color=color;
    if(save) persistSector(line._sector);
  }
  if(save) persistLine(line);
}
function deleteSightLine(line, fromMenu=false, remote=false){
  const id = line._meta?.id;
  // Fix 300: bij een verwijdering die van een ander toestel komt (remote) niets in de cloud
  // of Storage aanraken — dat heeft het toestel dat verwijderde al gedaan.
  if(!remote && line._meta?.photoPath){ deleteActionPhoto(line._meta.photoPath); } // Fix 215: foto opruimen uit Storage
  if(line._handle){ handlesGroup.removeLayer(line._handle); line._handle=null; }
  if(line._sector){ const sid=line._sector._meta?.id; if(sid && !remote){ deleteSectorFromCloud(sid); } circlesGroup.removeLayer(line._sector); line._sector=null; }
  if(line._distLabel){ try{ map.removeLayer(line._distLabel); }catch{} line._distLabel=null; }
  if(line._startBall){ linesGroup.removeLayer(line._startBall); line._startBall=null; }
  if(line.getTooltip()) line.unbindTooltip();
  linesGroup.removeLayer(line); allLines = allLines.filter(l=>l!==line);
  if(fromMenu && id){
    _warnIfNotMySubarea(line.getLatLngs?.()[0]); // Fix 303
    deleteLineFromCloud(id);
    _syncPotHasLines(line._meta?.potId); // Fix 301: laatste zichtlijn weg → lokpot weer verplaatsbaar
  }
}
function attachSightLineInteractivity(line){
  const meta=line._meta||{}; if(meta.type!=='flight') return;
  const pot=L.latLng(meta.pot.lat,meta.pot.lng);
  const end=line.getLatLngs()[1];
  // Fix 363: klik (of rechtsklik / lang indrukken) op de lijn opent direct het kaartje met alles
  const openCard = (e) => {
    if (e?.originalEvent) { e.originalEvent.preventDefault?.(); e.originalEvent.stopPropagation?.(); }
    if (e) L.DomEvent.stopPropagation(e);
    if (_inShapeMode() || _sightDrawActive || shouldDebounce()) return;
    _openLineHornetSheet(line);
  };
  line.on('click contextmenu', openCard);
  if(line._handle){ handlesGroup.removeLayer(line._handle); line._handle=null; }
  const handle=L.marker(end,{icon:makeHandleIcon(),draggable:true,zIndexOffset:1500}).addTo(handlesGroup);
  line._handle=handle;
  handle.on('click contextmenu', openCard); // Fix 363
  handle.on('drag',()=>{
    // Fix 300: geen recht om deze zichtlijn te wijzigen → handvat terug naar het lijneinde
    if(!canModify(line._meta, 'edit')){ handle.setLatLng(line.getLatLngs()[1]); return; }
    const raw=handle.getLatLng();
    const brg=bearingBetween(pot,raw); const dist=Math.max(1,Math.round(pot.distanceTo(raw)));
    const constrained=destinationPoint(pot,dist,brg);
    handle.setLatLng(constrained); line.setLatLngs([pot,constrained]);
    line._meta.bearing=brg; line._meta.distance=dist;
    if(line._distLabel){ line._distLabel.setContent(`${dist} m`).setLatLng(constrained); }
    if(line._sector){ circlesGroup.removeLayer(line._sector); line._sector=null; }
    const rInner=Math.max(1,dist-25), rOuter=dist+25;
    const sector=createSectorLayer({
      id: line._sector? line._sector._meta?.id : genId('sect'),
      pot: meta.pot, distance:dist, color:line._meta.color||'#ffcc00',
      bearing:brg, rInner, rOuter, angleLeft:30, angleRight:30, steps:36, flightId: meta.id
    }).addTo(circlesGroup);
    registerSector(sector); line._sector=sector; sector._line=line;
    persistLine(line); persistSector(sector);
  });
}
let _sightDrawActive = false; // Fix 363: tijdens het tekenen van een zichtlijn opent de boog geen kaartje
function startSightLine(lokpotMarker){
  const potLatLng = lokpotMarker.getLatLng();
  _openSightLineModal(potLatLng, (dist, note, color, compassBearing, photo) => {
    const defaultColor = color || '#'+Math.floor(Math.random()*0xFFFFFF).toString(16).padStart(6,'0');

    // Als kompasrichting opgegeven: direct lijn tekenen zonder kaart klik
    if (compassBearing != null && !isNaN(compassBearing)) {
      const brg = ((compassBearing % 360) + 360) % 360;
      const endLatLng = destinationPoint(potLatLng, dist, brg);
      const id = genId('flight');
      const line = L.polyline([potLatLng, endLatLng],{color:defaultColor,weight:_getLineWeight()}).addTo(linesGroup);
      line._meta = { id, type:'flight',
        pot:{lat:potLatLng.lat,lng:potLatLng.lng,id:lokpotMarker._meta?.potId||null},
        potId: lokpotMarker._meta?.potId||null, potMarkerId: lokpotMarker._meta?.id||null, // Fix 300
        distance:dist, color:defaultColor, bearing:brg, note:note||''
      };
      if (photo) { line._meta.photoUrl = photo.url; line._meta.photoPath = photo.path; }
      registerLine(line);
      _syncLineStartBall(line); linesGroup.addLayer(line._startBall);
      _syncStartBall(line);
      line._distLabel = L.tooltip({permanent:true,direction:'right',offset:[8,0],className:'line-label'})
        .setContent(`${dist} m`).setLatLng(endLatLng).addTo(map);
      const rInner=Math.max(1,dist-25), rOuter=dist+25;
      const sector = createSectorLayer({
        id:genId('sect'), pot:{lat:potLatLng.lat,lng:potLatLng.lng,id:lokpotMarker._meta?.potId||null},
        distance:dist, color:defaultColor, bearing:brg, rInner, rOuter, angleLeft:30, angleRight:30, steps:36, flightId:id
      }).addTo(circlesGroup);
      registerSector(sector); line._sector=sector; sector._line=line;
      attachSightLineInteractivity(line);
      _markPotHasLines(lokpotMarker, true); // Fix 301: eerst de vlag op de lokpot
      persistLine(line); persistSector(sector);
      return;
    }

    // Geen kompas: laat gebruiker op kaart klikken voor richting
    const tempGuide = L.polyline([potLatLng,potLatLng],{color:defaultColor,weight:2,dashArray:'4 4'}).addTo(map);
    const onMove = (e) => { tempGuide.setLatLngs([potLatLng,e.latlng]); };
    const onClick = (e) => {
      map.off('mousemove', onMove); map.off('click', onClick); tempGuide.remove();
      setTimeout(() => { _sightDrawActive = false; }, 0); // Fix 363
      const clicked = e.latlng; const brg = bearingBetween(potLatLng, clicked);
      const endLatLng = destinationPoint(potLatLng, dist, brg);
      const id = genId('flight');
      const line = L.polyline([potLatLng, endLatLng],{color:defaultColor,weight:_getLineWeight()}).addTo(linesGroup);
      line._meta = { id, type:'flight',
        pot:{lat:potLatLng.lat,lng:potLatLng.lng,id:lokpotMarker._meta?.potId||null},
        potId: lokpotMarker._meta?.potId||null, potMarkerId: lokpotMarker._meta?.id||null, // Fix 300
        distance:dist, color:defaultColor, bearing:brg, note:note||''
      };
      if (photo) { line._meta.photoUrl = photo.url; line._meta.photoPath = photo.path; }
      registerLine(line);
      _syncLineStartBall(line); linesGroup.addLayer(line._startBall);
      _syncStartBall(line);
      line._distLabel = L.tooltip({permanent:true,direction:'right',offset:[8,0],className:'line-label'})
        .setContent(`${dist} m`).setLatLng(endLatLng).addTo(map);
      const rInner=Math.max(1,dist-25), rOuter=dist+25;
      const sector = createSectorLayer({
        id:genId('sect'), pot:{lat:potLatLng.lat,lng:potLatLng.lng,id:lokpotMarker._meta?.potId||null},
        distance:dist, color:defaultColor, bearing:brg, rInner, rOuter, angleLeft:30, angleRight:30, steps:36, flightId:id
      }).addTo(circlesGroup);
      registerSector(sector); line._sector=sector; sector._line=line;
      attachSightLineInteractivity(line);
      _markPotHasLines(lokpotMarker, true); // Fix 301: eerst de vlag op de lokpot
      persistLine(line); persistSector(sector);
    };
    _sightDrawActive = true; // Fix 363
    map.on('mousemove', onMove); map.on('click', onClick);
  });
}

// ── Vliegtijd instelling laden ────────────────────────────────────────────
let _flightSecondsPerMeter = 0.6; // standaard: 4 min (240s) = 400m → 0.6 s/m

async function _loadFlightSettings(zone) {
  try {
    // Probeer eerst zone-specifieke instelling
    if (zone) {
      const zoneSnap = await getDoc(doc(_db, 'config', `settings_${zone}`));
      if (zoneSnap.exists() && zoneSnap.data().secondsPerMeter != null) {
        _flightSecondsPerMeter = parseFloat(zoneSnap.data().secondsPerMeter) || 0.6;
        return;
      }
    }
    // Fallback: globale instelling
    const snap = await getDoc(doc(_db, 'config', 'settings'));
    if (snap.exists() && snap.data().secondsPerMeter != null) {
      _flightSecondsPerMeter = parseFloat(snap.data().secondsPerMeter) || 0.6;
    }
  } catch {}
}

// ── Kompas-kalibratie (per toestel) ───────────────────────────────────────
// Fix 203: elk toestel heeft z'n eigen magnetometer-afwijking, dus dit is bewust
// GEEN globale/gedeelde instelling meer — puur lokaal op dit apparaat (localStorage).
const COMPASS_OFFSET_KEY = 'hornetapp_compass_offset';
function _getCompassOffsetLocal() {
  const v = parseFloat(localStorage.getItem(COMPASS_OFFSET_KEY));
  return isNaN(v) ? 0 : v;
}
function _setCompassOffsetLocal(v) {
  localStorage.setItem(COMPASS_OFFSET_KEY, String(v));
}
const COMPASS_OFFSET_ENABLED_KEY = 'hornetapp_compass_offset_enabled';
function _isCompassOffsetEnabled() {
  const v = localStorage.getItem(COMPASS_OFFSET_ENABLED_KEY);
  return v === null ? true : v === '1'; // standaard AAN
}
function _setCompassOffsetEnabled(on) {
  localStorage.setItem(COMPASS_OFFSET_ENABLED_KEY, on ? '1' : '0');
}

// Huidige schermrotatie t.o.v. de "natuurlijke" stand van het toestel (module-breed herbruikbaar).
function _getScreenAngle() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
  if (typeof window.orientation === 'number') return window.orientation; // oudere iOS
  return 0;
}

// Doorlopende richtingmeting (géén 3s-gemiddelde): kiest 1 bron en levert live updates,
// voor gebruik in de waaier-kalibratie hieronder. Retourneert een stopfunctie.
function _startLiveHeading(onHeading) {
  // Fix 206: bestTrust kan alleen OPWAARTS veranderen — eenmaal een betrouwbare
  // (echt-noord) meting gezien, wordt een toevallig eerder binnengekomen minder
  // betrouwbare meting niet meer gebruikt. Voorkomt willekeurige "verkeerde bron wint"-fouten.
  let bestTrust = 0;
  const screenAngle = _getScreenAngle();
  const onIOS = (e) => {
    if (e.webkitCompassHeading == null) return;
    if (3 < bestTrust) return;
    bestTrust = 3;
    onHeading(((e.webkitCompassHeading % 360) + 360) % 360);
  };
  const onAbsolute = (e) => {
    if (!e.absolute || e.alpha == null) return;
    if (2 < bestTrust) return;
    bestTrust = 2;
    onHeading(((360 - e.alpha + screenAngle) % 360 + 360) % 360);
  };
  const onRelative = (e) => {
    if (e.alpha == null) return;
    const trust = e.absolute ? 2 : 1;
    if (trust < bestTrust) return;
    bestTrust = trust;
    onHeading(((360 - e.alpha + screenAngle) % 360 + 360) % 360);
  };
  window.addEventListener('deviceorientation', onIOS, true);
  window.addEventListener('deviceorientationabsolute', onAbsolute, true);
  window.addEventListener('deviceorientation', onRelative, true);
  return function stop() {
    window.removeEventListener('deviceorientation', onIOS, true);
    window.removeEventListener('deviceorientationabsolute', onAbsolute, true);
    window.removeEventListener('deviceorientation', onRelative, true);
  };
}

// Fix 204: draaibare waaier-kalibratie — blauwe waaier toont live waar het toestel nu naar wijst,
// gele pijl sleep je zelf naar de bekende juiste richting; het verschil wordt de opgeslagen correctie.
function openCompassCalibModal(onApplied) {
  const existing = document.getElementById('compass-calib-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'compass-calib-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9300;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:14px;padding:18px 20px;width:320px;max-width:100%;text-align:center;box-shadow:0 8px 32px rgba(0,0,0,.3)">
      <h3 style="margin:0 0 6px;font-size:15px;color:#0f172a">🧭 Kompas kalibreren</h3>
      <p style="font-size:11.5px;color:#64748b;margin:0 0 12px;line-height:1.5">
        Houd je telefoon plat en richt de bovenkant op een punt waarvan je de richting zeker weet (bv. je garage).
        Sleep de <strong style="color:#b45309">gele pijl</strong> tot die naar datzelfde punt wijst als je telefoon nu ligt.
      </p>
      <svg id="calib-dial" width="230" height="230" viewBox="0 0 230 230" style="touch-action:none;user-select:none;cursor:grab">
        <circle cx="115" cy="115" r="105" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
        <circle cx="115" cy="115" r="70" fill="none" stroke="#e2e8f0" stroke-width="1"/>
        <text x="115" y="24" text-anchor="middle" font-size="13" fill="#94a3b8" font-weight="600">N</text>
        <text x="206" y="120" text-anchor="middle" font-size="13" fill="#94a3b8" font-weight="600">O</text>
        <text x="115" y="212" text-anchor="middle" font-size="13" fill="#94a3b8" font-weight="600">Z</text>
        <text x="24" y="120" text-anchor="middle" font-size="13" fill="#94a3b8" font-weight="600">W</text>
        <g id="calib-live-wedge"><path d="M 115 115 L 98 38 A 19 19 0 0 1 132 38 Z" fill="#3b82f6" opacity="0.45"/></g>
        <g id="calib-target-arrow">
          <line x1="115" y1="115" x2="115" y2="32" stroke="#d97706" stroke-width="4" stroke-linecap="round"/>
          <polygon points="115,17 105,38 125,38" fill="#d97706"/>
        </g>
        <circle cx="115" cy="115" r="7" fill="#0f172a"/>
      </svg>
      <div style="display:flex;justify-content:center;gap:16px;margin-top:6px;font-size:11px;color:#475569">
        <div><span style="display:inline-block;width:10px;height:10px;background:#3b82f6;opacity:.6;border-radius:2px;vertical-align:middle"></span> kompas nu</div>
        <div><span style="display:inline-block;width:10px;height:10px;background:#d97706;border-radius:2px;vertical-align:middle"></span> jouw richting</div>
      </div>
      <div id="calib-diff" style="font-size:16px;font-weight:700;margin-top:10px;color:#0f172a">Correctie: 0°</div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button id="calib-cancel" style="flex:1;padding:9px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#64748b;font-size:13px;cursor:pointer">Annuleren</button>
        <button id="calib-apply" style="flex:1;padding:9px;border-radius:8px;border:none;background:#0aa879;color:#fff;font-size:13px;font-weight:600;cursor:pointer">Gebruik correctie</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const svg         = modal.querySelector('#calib-dial');
  const liveWedgeEl = modal.querySelector('#calib-live-wedge');
  const targetEl    = modal.querySelector('#calib-target-arrow');
  const diffEl      = modal.querySelector('#calib-diff');

  let liveHeading   = 0;
  let targetHeading = 0; // start bovenaan (noord); gebruiker sleept naar de juiste richting

  function updateDiff() {
    const diff = Math.round(((targetHeading - liveHeading + 540) % 360) - 180);
    diffEl.textContent = `Correctie: ${diff > 0 ? '+' : ''}${diff}°`;
    return diff;
  }
  function renderLive()   { liveWedgeEl.setAttribute('transform', `rotate(${liveHeading} 115 115)`); updateDiff(); }
  function renderTarget() { targetEl.setAttribute('transform', `rotate(${targetHeading} 115 115)`); updateDiff(); }
  renderLive(); renderTarget();

  let stopLive = null;
  function beginLive() { stopLive = _startLiveHeading((h) => { liveHeading = h; renderLive(); }); }
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission().then(state => { if (state === 'granted') beginLive(); }).catch(() => {});
  } else if (typeof DeviceOrientationEvent !== 'undefined') {
    beginLive();
  }

  // Sleep-interactie: gele pijl volgt vinger/muis rondom het middelpunt.
  function angleFromEvent(ev) {
    const rect = svg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const p = ev.touches ? ev.touches[0] : ev;
    const x = p.clientX - cx, y = p.clientY - cy;
    const deg = Math.atan2(x, -y) * 180 / Math.PI; // 0° = boven (noord), rechtsom oplopend
    return ((deg % 360) + 360) % 360;
  }
  let dragging = false;
  function onDragStart(ev) { dragging = true; svg.style.cursor = 'grabbing'; onDragMove(ev); ev.preventDefault(); }
  function onDragMove(ev) {
    if (!dragging) return;
    targetHeading = Math.round(angleFromEvent(ev));
    renderTarget();
    ev.preventDefault();
  }
  function onDragEnd() { dragging = false; svg.style.cursor = 'grab'; }
  svg.addEventListener('mousedown', onDragStart);
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onDragEnd);
  svg.addEventListener('touchstart', onDragStart, { passive: false });
  window.addEventListener('touchmove', onDragMove, { passive: false });
  window.addEventListener('touchend', onDragEnd);

  function cleanup() {
    if (stopLive) stopLive();
    svg.removeEventListener('mousedown', onDragStart);
    window.removeEventListener('mousemove', onDragMove);
    window.removeEventListener('mouseup', onDragEnd);
    svg.removeEventListener('touchstart', onDragStart);
    window.removeEventListener('touchmove', onDragMove);
    window.removeEventListener('touchend', onDragEnd);
    modal.remove();
  }
  modal.querySelector('#calib-cancel').addEventListener('click', cleanup);
  modal.querySelector('#calib-apply').addEventListener('click', () => {
    const diff = updateDiff();
    _setCompassOffsetLocal(diff);
    cleanup();
    onApplied?.();
  });
  modal.addEventListener('click', e => { if (e.target === modal) cleanup(); });
}

// ── Gestylde modal: stopwatch + afstand ──────────────────────────────────
function _openSightLineModal(potLatLng, onConfirm) {
  const existing = document.getElementById('sightline-modal');
  if (existing) existing.remove();
  const secPerM = _flightSecondsPerMeter;
  const defaultSec = 240;
  const defaultDist = Math.round(defaultSec / secPerM);

  const modal = document.createElement('div');
  modal.id = 'sightline-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9100;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5);padding:12px';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:14px;padding:20px 22px;width:340px;max-width:100%;max-height:90vh;overflow-y:auto;box-shadow:0 8px 32px rgba(0,0,0,.25)">
      <h3 style="margin:0 0 4px;font-size:16px;color:#0f172a">📐 Zichtlijn toevoegen</h3>
      <p style="font-size:12px;color:#64748b;margin:0 0 12px">Na bevestigen: klik op de kaart voor de richting van het nest</p>

      <!-- Stopwatch blok -->
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-bottom:12px">
        <div style="font-size:12px;font-weight:600;color:#475569;margin-bottom:8px">⏱️ Vliegtijd (heen + terug)</div>
        <div id="sw-display" style="font-size:38px;font-weight:700;color:#0f172a;text-align:center;font-variant-numeric:tabular-nums;letter-spacing:3px;margin-bottom:4px;cursor:pointer;user-select:none" title="Klik om handmatig in te voeren">0:00</div>
        <div id="sw-manual-row" style="display:none;justify-content:center;gap:6px;margin-bottom:8px">
          <input id="sw-min" type="number" min="0" max="59" placeholder="min" style="width:60px;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:15px;text-align:center"/>
          <span style="font-size:18px;color:#64748b;line-height:36px">:</span>
          <input id="sw-sec" type="number" min="0" max="59" placeholder="sec" style="width:60px;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:15px;text-align:center"/>
          <button id="sw-manual-ok" style="padding:6px 12px;border-radius:6px;border:none;background:#0aa879;color:#fff;font-size:13px;cursor:pointer">OK</button>
        </div>
        <div style="display:flex;gap:8px;justify-content:center;margin-bottom:6px">
          <button id="sw-start" style="padding:8px 18px;border-radius:7px;border:none;background:#0aa879;color:#fff;font-size:14px;font-weight:600;cursor:pointer">▶ Start</button>
          <button id="sw-stop"  style="padding:8px 18px;border-radius:7px;border:none;background:#64748b;color:#fff;font-size:14px;cursor:pointer" disabled>⏸ Stop</button>
          <button id="sw-reset" style="padding:8px 12px;border-radius:7px;border:1px solid #cbd5e1;background:#fff;color:#64748b;font-size:13px;cursor:pointer">↺</button>
        </div>
        <div style="font-size:10px;color:#94a3b8;text-align:center">Klik op de tijd om handmatig in te voeren</div>
      </div>

      <!-- Afstand + richting rij -->
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px">
        <div>
          <label style="font-size:12px;font-weight:600;color:#475569;display:block;margin-bottom:4px">Afstand (m)</label>
          <div style="display:flex;gap:6px;align-items:center">
            <input id="sl-distance" type="number" min="10" max="5000" value="${defaultDist}"
              style="width:100%;padding:8px 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:16px;font-weight:600;box-sizing:border-box"/>
          </div>
          <button id="sw-apply" style="margin-top:4px;width:100%;padding:6px;border-radius:6px;border:1px solid #0aa879;background:#f0fdf4;color:#0aa879;font-size:11px;cursor:pointer">← Gebruik tijd</button>
        </div>
        <div>
          <label style="font-size:12px;font-weight:600;color:#475569;display:block;margin-bottom:4px">Richting (°)</label>
          <input id="sl-bearing" type="number" min="0" max="359" placeholder="0–359"
            style="width:100%;padding:8px 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:16px;font-weight:600;box-sizing:border-box"/>
          <button id="sl-compass" style="margin-top:4px;width:100%;padding:6px;border-radius:6px;border:1px solid #64748b;background:#f8fafc;color:#475569;font-size:11px;cursor:pointer">🧭 Gebruik kompas</button>
          <details id="sl-comp-details" style="margin-top:6px">
            <summary style="cursor:pointer;font-size:11px;color:#64748b;user-select:none;padding:2px 0">⚙️ Kalibratie-instellingen</summary>
            <div style="margin-top:6px">
              <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:#475569;cursor:pointer;margin-bottom:4px">
                <input type="checkbox" id="sl-comp-enabled"/>
                <span>Correctie toepassen</span>
              </label>
              <div style="font-size:10px;color:#94a3b8;margin-bottom:2px;text-align:center">Correctie voor dit toestel</div>
              <div style="display:flex;align-items:center;gap:3px">
                <button type="button" id="sl-comp-m5" style="flex:0 0 auto;padding:5px 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:11px;cursor:pointer">−5</button>
                <button type="button" id="sl-comp-m1" style="flex:0 0 auto;padding:5px 8px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:12px;cursor:pointer">−1</button>
                <div id="sl-comp-val" style="flex:1;text-align:center;font-size:13px;font-weight:600;color:#0f172a">0°</div>
                <button type="button" id="sl-comp-p1" style="flex:0 0 auto;padding:5px 8px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:12px;cursor:pointer">+1</button>
                <button type="button" id="sl-comp-p5" style="flex:0 0 auto;padding:5px 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:11px;cursor:pointer">+5</button>
              </div>
              <button type="button" id="sl-comp-reset" style="margin-top:4px;width:100%;padding:4px;border-radius:5px;border:1px solid #e2e8f0;background:#fff;color:#94a3b8;font-size:10px;cursor:pointer">Reset naar 0°</button>
              <button type="button" id="sl-comp-calib" style="margin-top:5px;width:100%;padding:6px;border-radius:6px;border:1px solid #d97706;background:#fffbeb;color:#b45309;font-size:11px;cursor:pointer">🎯 Nauwkeurig kalibreren (waaier)</button>
              <div style="font-size:10px;color:#94a3b8;margin-top:6px">Wil je zien wat het kompas ruw meet, zónder correctie? Zet "Correctie toepassen" uit. Loopt de lijn steeds naar dezelfde kant af? Zet 'm weer aan en stel bij met −/+ of "Nauwkeurig kalibreren".</div>
            </div>
          </details>
        </div>
      </div>

      <div id="sl-calc-info" style="font-size:11px;color:#94a3b8;margin-top:-6px;margin-bottom:10px;min-height:14px"></div>

      <!-- Richting label -->
      <div id="sl-bearing-label" style="font-size:12px;color:#0aa879;text-align:center;margin-bottom:10px;min-height:16px"></div>

      <!-- Opmerking -->
      <div style="margin-bottom:12px">
        <label style="font-size:12px;font-weight:600;color:#475569;display:block;margin-bottom:4px">Opmerking</label>
        <input id="sl-note" type="text" maxlength="5000" placeholder="bijv. richting spoor, hoge boom..."
          style="width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;box-sizing:border-box"/>
      </div>

      <!-- Kleur -->
      <div style="margin-bottom:12px;display:flex;align-items:center;gap:10px">
        <label style="font-size:12px;font-weight:600;color:#475569">Kleur</label>
        <input id="sl-color" type="color" value="#ff6600"
          style="width:40px;height:32px;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;padding:2px"/>
        <span style="font-size:11px;color:#94a3b8">Kleur voor lijn en sector</span>
      </div>

      <!-- Foto (Fix 215) -->
      <div style="margin-bottom:16px">
        <label style="font-size:12px;font-weight:600;color:#475569;display:block;margin-bottom:4px">
          Foto <span style="font-weight:normal;color:#94a3b8;font-size:11px">(optioneel, zichtbaar voor alle vrijwilligers)</span>
        </label>
        <div id="sl-photo-preview" style="display:none;margin-bottom:6px">
          <img id="sl-photo-img" style="max-width:100%;max-height:150px;border-radius:8px;border:1px solid #e2e8f0;display:block"/>
        </div>
        <input id="sl-photo-input" type="file" accept="image/*" style="font-size:12px"/>
        <div id="sl-photo-status" style="font-size:11px;color:#94a3b8;margin-top:3px"></div>
      </div>

      <div style="display:flex;gap:8px">
        <button id="sl-cancel"  style="flex:1;padding:10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-size:14px;color:#475569">Annuleren</button>
        <button id="sl-confirm" style="flex:2;padding:10px;border-radius:8px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-size:14px;font-weight:600">Klik richting op kaart →</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  // ── Foto (Fix 215) ────────────────────────────────────────────────────
  let _slPhotoFile = null;
  const slPhotoInput   = modal.querySelector('#sl-photo-input');
  const slPhotoPreview = modal.querySelector('#sl-photo-preview');
  const slPhotoImg     = modal.querySelector('#sl-photo-img');
  slPhotoInput?.addEventListener('change', () => {
    const f = slPhotoInput.files?.[0];
    if (!f) return;
    _slPhotoFile = f;
    if (slPhotoImg) slPhotoImg.src = URL.createObjectURL(f);
    if (slPhotoPreview) slPhotoPreview.style.display = 'block';
  });

  // ── Stopwatch ──────────────────────────────────────────────────────────
  let swInterval=null, swSeconds=0, swRunning=false;
  const display    = modal.querySelector('#sw-display');
  const manualRow  = modal.querySelector('#sw-manual-row');
  const btnStart   = modal.querySelector('#sw-start');
  const btnStop    = modal.querySelector('#sw-stop');
  const btnReset   = modal.querySelector('#sw-reset');
  const btnApply   = modal.querySelector('#sw-apply');
  const distInput  = modal.querySelector('#sl-distance');
  const calcInfo   = modal.querySelector('#sl-calc-info');
  const bearingInp = modal.querySelector('#sl-bearing');
  const bearingLbl = modal.querySelector('#sl-bearing-label');
  const btnCompass = modal.querySelector('#sl-compass');

  // ── Correctie voor dit toestel (Fix 203: lokaal, met werkende +/− knoppen i.p.v. typen) ──
  const compValEl = modal.querySelector('#sl-comp-val');
  const compEnabledEl = modal.querySelector('#sl-comp-enabled');
  function renderCompVal(){
    const v = _getCompassOffsetLocal();
    compValEl.textContent = (v > 0 ? '+' : '') + v + '°';
    compValEl.style.color = _isCompassOffsetEnabled() ? '#0f172a' : '#cbd5e1';
  }
  function bumpCompOffset(delta){
    const v = _getCompassOffsetLocal() + delta;
    _setCompassOffsetLocal(v);
    renderCompVal();
  }
  compEnabledEl.checked = _isCompassOffsetEnabled();
  compEnabledEl.addEventListener('change', () => {
    _setCompassOffsetEnabled(compEnabledEl.checked);
    renderCompVal();
  });
  renderCompVal();
  modal.querySelector('#sl-comp-m5')?.addEventListener('click', () => bumpCompOffset(-5));
  modal.querySelector('#sl-comp-m1')?.addEventListener('click', () => bumpCompOffset(-1));
  modal.querySelector('#sl-comp-p1')?.addEventListener('click', () => bumpCompOffset(1));
  modal.querySelector('#sl-comp-p5')?.addEventListener('click', () => bumpCompOffset(5));
  modal.querySelector('#sl-comp-reset')?.addEventListener('click', () => { _setCompassOffsetLocal(0); renderCompVal(); });
  modal.querySelector('#sl-comp-calib')?.addEventListener('click', () => openCompassCalibModal(renderCompVal));

  function fmtTime(s){ return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; }
  function updateInfo(secs){
    if(!secs){ calcInfo.textContent=''; return; }
    const d=Math.round(secs/secPerM);
    calcInfo.textContent=`${fmtTime(secs)} = ±${d} m  (${secPerM}s/m)`;
  }
  function bearingToLabel(deg){
    if(deg===''||deg===null||isNaN(deg)) return '';
    const d=((deg%360)+360)%360;
    const dirs=['N','NNO','NO','ONO','O','OZO','ZO','ZZO','Z','ZZW','ZW','WZW','W','WNW','NW','NNW'];
    return `${Math.round(d)}° — ${dirs[Math.round(d/22.5)%16]}`;
  }
  bearingInp.addEventListener('input',()=>{
    bearingLbl.textContent = bearingToLabel(bearingInp.value);
  });

  // Klik op display → handmatige invoer tonen
  display.addEventListener('click',()=>{
    if(swRunning) return;
    const isOpen = manualRow.style.display==='flex';
    manualRow.style.display = isOpen ? 'none' : 'flex';
    if(!isOpen){
      modal.querySelector('#sw-min').value = Math.floor(swSeconds/60)||'';
      modal.querySelector('#sw-sec').value = swSeconds%60||'';
      modal.querySelector('#sw-min').focus();
    }
  });
  modal.querySelector('#sw-manual-ok').addEventListener('click',()=>{
    const m=parseInt(modal.querySelector('#sw-min').value)||0;
    const s=parseInt(modal.querySelector('#sw-sec').value)||0;
    swSeconds=m*60+s;
    display.textContent=fmtTime(swSeconds);
    manualRow.style.display='none';
    updateInfo(swSeconds);
  });

  btnStart.addEventListener('click',()=>{
    if(swRunning) return; swRunning=true;
    btnStart.disabled=true; btnStop.disabled=false;
    swInterval=setInterval(()=>{ swSeconds++; display.textContent=fmtTime(swSeconds); updateInfo(swSeconds); },1000);
  });
  btnStop.addEventListener('click',()=>{
    if(!swRunning) return; swRunning=false; clearInterval(swInterval);
    btnStart.disabled=false; btnStop.disabled=true; btnStart.textContent='▶ Hervat';
  });
  btnReset.addEventListener('click',()=>{
    swRunning=false; clearInterval(swInterval); swSeconds=0;
    display.textContent='0:00'; manualRow.style.display='none';
    btnStart.disabled=false; btnStop.disabled=true; btnStart.textContent='▶ Start';
    calcInfo.textContent='';
  });
  btnApply.addEventListener('click',()=>{
    if(!swSeconds) return;
    distInput.value=Math.round(swSeconds/secPerM);
    updateInfo(swSeconds);
  });
  distInput.addEventListener('input',()=>{
    const d=parseInt(distInput.value);
    if(d>0) calcInfo.textContent=`${d} m → ±${Math.round(d*secPerM)}s vliegtijd`;
    else calcInfo.textContent='';
  });

  // ── Kompas (DeviceOrientationEvent) met middeling ──────────────────────
  // Fix 200: gebruik nog maar 1 bron per meting (i.p.v. absolute+relatief door elkaar),
  // en compenseer voor schermrotatie (portret/liggend) zodat de richting klopt.
  let compassHandler   = null;
  let compassActive    = false;
  let compassReadings  = [];
  let compassTimer     = null;
  let compassSourceUsed = null; // 'ios' | 'absolute' | 'relative'
  const COMPASS_SECS   = 3;

  function circularMean(angles) {
    let sinSum = 0, cosSum = 0;
    for (const a of angles) {
      sinSum += Math.sin(a * Math.PI / 180);
      cosSum += Math.cos(a * Math.PI / 180);
    }
    const mean = Math.atan2(sinSum / angles.length, cosSum / angles.length) * 180 / Math.PI;
    return ((mean % 360) + 360) % 360;
  }

  // Huidige schermrotatie t.o.v. de "natuurlijke" stand van het toestel.
  function getScreenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
    if (typeof window.orientation === 'number') return window.orientation; // oudere iOS
    return 0;
  }

  function startCompass(){
    if(compassActive) { stopCompass(); return; }
    const doStart = () => {
      compassActive = true; compassReadings = []; compassSourceUsed = null;
      btnCompass.textContent = `🧭 Meten… ${COMPASS_SECS}s`;
      btnCompass.style.background = '#fef3c7';
      btnCompass.style.borderColor = '#f59e0b';
      bearingLbl.textContent = '🧭 Houd de telefoon plat (horizontaal), bovenkant/camera wijst naar het nest…';
      bearingLbl.style.color = '#f59e0b';

      let remaining = COMPASS_SECS;
      compassTimer = setInterval(() => {
        remaining--;
        if (remaining > 0) {
          btnCompass.textContent = `🧭 Meten… ${remaining}s`;
        } else {
          clearInterval(compassTimer); compassTimer = null;
          // Fix 206: gebruik alleen de metingen van de BESTE bron die binnenkwam
          // (niet zomaar de eerst-binnengekomen bron — die kan toevallig de minder
          // betrouwbare zijn geweest, wat eerder tot afwijkingen van tientallen graden leidde).
          const bestTrust = compassReadings.reduce((m,r)=>Math.max(m,r.trust), 0);
          const best = compassReadings.filter(r => r.trust === bestTrust);
          if (best.length > 0) {
            const avg = circularMean(best.map(r=>r.h));
            const offsetOn = _isCompassOffsetEnabled();
            const offset = offsetOn ? _getCompassOffsetLocal() : 0;
            const h   = Math.round((avg + offset + 360) % 360);
            bearingInp.value = h;
            const srcTxt = bestTrust===1 ? ' ⚠️ minder nauwkeurige bron' : '';
            const offsetTxt = !offsetOn ? ', correctie UIT (ruwe meting)' : (offset ? `, correctie ${offset>0?'+':''}${offset}°` : '');
            bearingLbl.textContent = '✅ ' + bearingToLabel(h) + ` (gem. van ${best.length} metingen${offsetTxt})${srcTxt}`;
            bearingLbl.style.color = '#0aa879';
          } else {
            bearingLbl.textContent = '⚠️ Geen kompasdata ontvangen — kalibreer kompas (8-vorm bewegen) en probeer opnieuw';
            bearingLbl.style.color = '#f59e0b';
          }
          stopCompass();
        }
      }, 1000);

      // Fix 206: alle bronnen worden verzameld MET een betrouwbaarheids-label (trust).
      // We kiezen achteraf de hoogste beschikbare trust i.p.v. de eerst-binnengekomen bron te fixeren.
      // trust: iOS webkitCompassHeading = 3 (altijd echt-noord), deviceorientationabsolute = 2 (echt-noord),
      //        losse deviceorientation zonder absolute-vlag = 1 (kan onbetrouwbaar/relatief zijn).
      const screenAngle = getScreenAngle();

      const onIOS = (e) => {
        if (e.webkitCompassHeading == null) return;
        pushReading(e.webkitCompassHeading, 3);
      };
      const onAbsolute = (e) => {
        if (!e.absolute || e.alpha == null) return;
        let heading = (360 - e.alpha + screenAngle + 360) % 360;
        pushReading(heading, 2);
      };
      const onRelative = (e) => {
        if (e.alpha == null) return;
        // Sommige toestellen geven via dit event ook al absolute (echt-noord) data —
        // reken dat dan als trust 2 i.p.v. 1, ook al kwam het niet via het 'absolute' event.
        let heading = (360 - e.alpha + screenAngle + 360) % 360;
        pushReading(heading, e.absolute ? 2 : 1);
      };
      function pushReading(heading, trust){
        compassSourceUsed = trust;
        compassReadings.push({ h: ((heading % 360) + 360) % 360, trust });
        const bestTrust = compassReadings.reduce((m,r)=>Math.max(m,r.trust), 0);
        const best = compassReadings.filter(r => r.trust === bestTrust);
        const preview = Math.round(circularMean(best.map(r=>r.h)));
        const warn = bestTrust===1 ? ' ⚠️ minder nauwkeurig' : '';
        bearingLbl.textContent = `🧭 ${bearingToLabel(preview)} (${best.length} metingen…)${warn}`;
      }

      compassHandler = { onIOS, onAbsolute, onRelative };
      window.addEventListener('deviceorientation', onIOS, true);
      window.addEventListener('deviceorientationabsolute', onAbsolute, true);
      window.addEventListener('deviceorientation', onRelative, true);
    };

    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then(state => {
        if (state === 'granted') doStart();
        else { bearingLbl.textContent = '⚠️ Geen toestemming voor kompas'; bearingLbl.style.color='#f59e0b'; }
      }).catch(() => { bearingLbl.textContent = '⚠️ Kompas niet beschikbaar'; });
    } else if (typeof DeviceOrientationEvent !== 'undefined') {
      doStart();
    } else {
      bearingLbl.textContent = '⚠️ Geen kompas op dit apparaat';
      bearingLbl.style.color = '#f59e0b';
    }
  }

  function stopCompass(){
    if (compassTimer) { clearInterval(compassTimer); compassTimer = null; }
    if (compassHandler) {
      window.removeEventListener('deviceorientation', compassHandler.onIOS, true);
      window.removeEventListener('deviceorientationabsolute', compassHandler.onAbsolute, true);
      window.removeEventListener('deviceorientation', compassHandler.onRelative, true);
      compassHandler = null;
    }
    compassActive = false;
    btnCompass.textContent = '🧭 Gebruik kompas';
    btnCompass.style.background = '#f8fafc';
    btnCompass.style.borderColor = '#64748b';
  }

  btnCompass.addEventListener('click', startCompass);

  // ── Sluiten ───────────────────────────────────────────────────────────
  modal.querySelector('#sl-cancel').addEventListener('click',()=>{
    clearInterval(swInterval); stopCompass(); modal.remove();
  });
  const slConfirmBtn = modal.querySelector('#sl-confirm');
  const slPhotoStatus = modal.querySelector('#sl-photo-status');
  slConfirmBtn.addEventListener('click', async ()=>{
    clearInterval(swInterval); stopCompass();
    const dist    = Math.max(10, parseInt(distInput.value)||defaultDist);
    const note    = modal.querySelector('#sl-note').value.trim();
    const color   = modal.querySelector('#sl-color').value || null;
    const bearing = bearingInp.value !== '' ? parseFloat(bearingInp.value) : null;
    let photo = null;
    if (_slPhotoFile) {
      slConfirmBtn.disabled = true;
      if (slPhotoStatus) { slPhotoStatus.textContent = '📤 Foto uploaden…'; slPhotoStatus.style.color = '#94a3b8'; }
      try { photo = await _saveActionPhoto(_slPhotoFile, genId('photo')); }
      catch (e) {
        slConfirmBtn.disabled = false;
        if (slPhotoStatus) { slPhotoStatus.textContent = '⚠️ Foto uploaden mislukt: ' + e.message; slPhotoStatus.style.color = '#dc2626'; }
        return;
      }
    }
    modal.remove();
    onConfirm(dist, note, color, bearing, photo);
  });
}


function persistLine(line){
  const m=line._meta||{}, ll=line.getLatLngs();
  const doc = {
    id:m.id, type:'flight',
    pot:m.pot||null, potId:m.potId||null, potMarkerId:m.potMarkerId||null, // Fix 300: bij welke lokpot
    distance:m.distance||0, color:m.color||'#ffcc00', bearing:m.bearing||0,
    note: m.note||'', photoUrl: m.photoUrl||null, photoPath: m.photoPath||null,
    latlngs: ll.map(p=>({lat:p.lat,lng:p.lng}))
  };
  if(_isDemoAccount()) doc.demo = true;
  _warnIfNotMySubarea(ll[0]); // Fix 303
  saveLineToCloud(doc);
}
function persistSector(sector){
  const m=sector._meta||{};
  const doc = { id:m.id, type:'sector', pot:m.pot||null, distance:m.distance||0,
    color:m.color||'#ffcc00', bearing:m.bearing||0, rInner:m.rInner||0, rOuter:m.rOuter||0,
    angleLeft:30, angleRight:30, steps:m.steps||36, flightId:m.flightId||null };
  if(_isDemoAccount()) doc.demo = true;
  saveSectorToCloud(doc);
}
// Verplaats alle lijnen/sectoren van een pot naar nieuwe positie (live tijdens drag)
function movePotLines(potId, newLatLng) {
  allLines.forEach(line => {
    const m = line._meta || {};
    if(m.potId !== potId) return;
    const brg = m.bearing || 0;
    const dist = m.distance || 100;
    const newEnd = destinationPoint(newLatLng, dist, brg);
    // Lijn verplaatsen
    line.setLatLngs([newLatLng, newEnd]);
    // Handle meeverplaatsen
    if(line._handle) line._handle.setLatLng(newEnd);
    // Tooltip positie
    if(line._distLabel){ line._distLabel.setContent(`${dist} m`).setLatLng(newEnd); } // Fix 352: was een niet-bestaande variabele
    // Sector meeverplaatsen
    if(line._sector) {
      const sm = line._sector._meta || {};
      circlesGroup.removeLayer(line._sector);
      const newSector = createSectorLayer({
        id: sm.id, pot: { lat: newLatLng.lat, lng: newLatLng.lng, id: potId },
        distance: dist, color: sm.color || '#ffcc00',
        bearing: brg, rInner: sm.rInner || Math.max(1, dist-25),
        rOuter: sm.rOuter || dist+25,
        angleLeft: 30, angleRight: 30,
        steps: sm.steps || 36, flightId: m.id
      }).addTo(circlesGroup);
      registerSector(newSector);
      newSector._line = line;
      line._sector = newSector;
    }
  });
}

// Fix 301: een lokpot met zichtlijnen mag niet meer verplaatst worden. De vlag hasLines op de
// lokpot legt dat vast (ook in de regels). Hij gaat aan vóór de eerste zichtlijn wordt opgeslagen
// en weer uit als de laatste zichtlijn verdwijnt.
function _potHasLinesLocal(potId){ return !!potId && allLines.some(l => l._meta?.potId === potId); }
function _markPotHasLines(potMarker, on){
  const m = potMarker?._meta; if(!m?.id || m.type !== 'lokpot') return;
  if(!!m.hasLines === on) return;
  m.hasLines = on;
  patchMarkerInCloud(m.id, { hasLines: on });
}
function _syncPotHasLines(potId){
  if(!potId) return;
  const pot = allMarkers.find(x => x._meta?.type === 'lokpot' && x._meta?.potId === potId);
  if(pot) _markPotHasLines(pot, _potHasLinesLocal(potId));
}

// Fix 300: lokpot verwijderen in de juiste volgorde voor de regels: eerst de pot zelf,
// dan de zichtlijnen (mogen ook van anderen zijn zodra de pot weg is), dan de zoekbogen.
async function _deleteLokpotWithLines(marker){
  const meta = marker._meta || {};
  const potId = meta.potId;
  const lines = allLines.filter(l => l._meta?.potId === potId);
  const lineIds = lines.map(l => l._meta?.id).filter(Boolean);
  const sectorIds = allSectors.filter(c => { const m = c._meta || {}; return m.type === 'sector' && (lineIds.includes(m.flightId) || m.pot?.id === potId || m.potId === potId); })
    .map(c => c._meta?.id).filter(Boolean);
  // Cloud eerst, in deze volgorde (de regels controleren dat de pot/lijn al weg is)
  if (meta.id) await deleteMarkerFromCloud(meta.id);
  await Promise.all(lineIds.map(id => deleteLineFromCloud(id)));
  await Promise.all(sectorIds.map(id => deleteSectorFromCloud(id)));
  // Lokaal alleen de pot weghalen; lijnen en bogen verdwijnen via de cloud-updates ('removed')
  if (meta.photoPath) deleteActionPhoto(meta.photoPath);
  if (_potFocusId && potId === _potFocusId) _setPotFocus(null);
  markersGroup.removeLayer(marker); allMarkers = allMarkers.filter(m => m !== marker);
  applyFilters();
}
function removePotAssociations(potId){
  const toRemoveLines=[]; allLines.forEach(l=>{ const m=l._meta||{}; if(m.potId===potId) toRemoveLines.push(l); });
  toRemoveLines.forEach(l=>{ const id=l._meta?.id; if(id){ deleteLineFromCloud(id); } deleteSightLine(l,false); });
  const toRemoveSectors=[]; allSectors.forEach(c=>{ const m=c._meta||{}; if(m.type==='sector'&&(m.pot?.id===potId||m.potId===potId)) toRemoveSectors.push(c); });
  toRemoveSectors.forEach(c=>{ const sid=c._meta?.id; if(sid){ deleteSectorFromCloud(sid); } circlesGroup.removeLayer(c); });
}
// ======================= Polygons =======================
function polygonCentroid(layer){
  try{
    const latlngs = layer.getLatLngs();
    const ring = Array.isArray(latlngs[0])? (Array.isArray(latlngs[0][0])?latlngs[0][0]:latlngs[0]) : latlngs;
    if(!ring || ring.length<3) return layer.getBounds().getCenter();
    let area=0,cx=0,cy=0;
    for(let i=0,j=ring.length-1;i<ring.length;j=i++){
      const x0=ring[j].lng,y0=ring[j].lat,x1=ring[i].lng,y1=ring[i].lat; const f=x0*y1-x1*y0;
      area+=f; cx+=(x0+x1)*f; cy+=(y0+y1)*f;
    }
    area*=0.5; if(Math.abs(area)<1e-12) return layer.getBounds().getCenter();
    cx/=(6*area); cy/=(6*area); return L.latLng(cy,cx);
  }catch{ return layer.getBounds().getCenter(); }
}
function refreshPolygonLabel(layer){
  const lbl=escHtml(layer._props?.label||''); const col=safeColor(layer._props?.color,'#0aa879'); // Fix 295: label gaat als HTML in de tooltip
  // Label tonen als polygon in het actieve geselecteerde gebied zit
  const zoneId = layer._props?.zoneId || '';
  const activeZone = normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
  const inZone = !zoneId || normalizeZone(zoneId) === activeZone;
  if(lbl){
    const pos = polygonCentroid(layer);
    if(!inZone){
      // Niet in eigen zone → label verbergen
      if(layer._labelTooltip){ map.removeLayer(layer._labelTooltip); layer._labelTooltip=null; }
    } else {
      if(!layer._labelTooltip){
        layer._labelTooltip = L.tooltip({permanent:true,direction:'center',className:'poly-label'}).setContent(lbl).setLatLng(pos);
      } else {
        layer._labelTooltip.setContent(lbl).setLatLng(pos);
      }
      // Alleen tonen als zoom hoog genoeg
      const shouldShow = (map?.getZoom()||15) >= ZOOM_LABELS;
      if(shouldShow && !map.hasLayer(layer._labelTooltip)) layer._labelTooltip.addTo(map);
      else if(!shouldShow && map.hasLayer(layer._labelTooltip)) map.removeLayer(layer._labelTooltip);
      // Kleur
      const el = layer._labelTooltip.getElement?.();
      if(el) el.style.borderColor = col;
    }
  } else {
    if(layer._labelTooltip){ map.removeLayer(layer._labelTooltip); layer._labelTooltip=null; }
  }
}
function initPolygon(layer){
  layer._props = layer._props || { id: genId('poly'), label:'', color:'#0aa879' };
  const col = layer._props.color||'#0aa879';
  layer.setStyle({ color: col, fillColor: col, fillOpacity: .2, weight: 2 }); // Fix 324: dunnere rand
  refreshPolygonLabel(layer);
  // Desktop: contextmenu / click opent menu direct
  // Mobiel: long press (600ms, <10px beweging)
  layer.on('contextmenu', ev => {
    ev.originalEvent?.preventDefault(); ev.originalEvent?.stopPropagation();
    if(shouldDebounce()) return;
    openUnifiedContextMenu({ x:ev.originalEvent?.clientX||0, y:ev.originalEvent?.clientY||0, latlng:ev.latlng, polygonLayer: layer });
  });
  let _polyLp = null, _polyMoved = false, _polyXY = null;
  layer.on('mousedown touchstart', ev => {
    _polyMoved = false;
    const t = ev.originalEvent?.touches?.[0];
    _polyXY = { x: t?.clientX ?? ev.originalEvent?.clientX ?? 0, y: t?.clientY ?? ev.originalEvent?.clientY ?? 0 };
    clearTimeout(_polyLp);
    _polyLp = setTimeout(() => {
      if (!_polyMoved && !shouldDebounce()) {
        openUnifiedContextMenu({ x: _polyXY.x, y: _polyXY.y, latlng: ev.latlng, polygonLayer: layer });
      }
    }, 600);
  });
  layer.on('mousemove touchmove', ev => {
    const t = ev.originalEvent?.touches?.[0];
    const cx = t?.clientX ?? ev.originalEvent?.clientX ?? 0;
    const cy = t?.clientY ?? ev.originalEvent?.clientY ?? 0;
    if (_polyXY && (Math.abs(cx - _polyXY.x) > 10 || Math.abs(cy - _polyXY.y) > 10)) {
      _polyMoved = true; clearTimeout(_polyLp);
    }
  });
  layer.on('mouseup touchend', () => clearTimeout(_polyLp));
}
async function _copyPolygonToYear(layer){
  const curYear = $('sel-year')?.value || DEFAULT_YEAR;
  const curY = new Date().getFullYear();
  // Bouw jaar-opties: 2020 t/m huidig, exclusief huidig jaar
  const options = [];
  for(let y = curY; y >= 2020; y--) if(String(y) !== curYear) options.push(String(y));
  if(!options.length){ alert('Geen andere jaren beschikbaar.'); return; }

  // Toon een kleine modal met jaar-keuze
  const existing = document.getElementById('poly-copy-modal');
  if(existing) existing.remove();
  const modal = document.createElement('div');
  modal.id = 'poly-copy-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)';
  modal.innerHTML = `<div style="background:#fff;border-radius:12px;padding:20px 24px;min-width:240px;box-shadow:0 8px 32px rgba(0,0,0,.25)">
    <h3 style="margin:0 0 14px;font-size:15px">📋 Kopiëren naar jaar</h3>
    <p style="font-size:13px;color:#475569;margin:0 0 12px">Polygoon: <strong>${escHtml(layer._props?.label||'(geen naam)')}</strong><br>Vanuit jaar: ${curYear}</p>
    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:16px" id="poly-copy-years">
      ${options.map(y=>`<label style="display:flex;align-items:center;gap:8px;font-size:14px"><input type="checkbox" value="${y}"/> ${y}</label>`).join('')}
    </div>
    <div style="display:flex;gap:8px">
      <button id="poly-copy-cancel" style="flex:1;padding:8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer">Annuleren</button>
      <button id="poly-copy-ok" style="flex:2;padding:8px;border-radius:6px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-weight:600">Kopiëren</button>
    </div>
    <div id="poly-copy-status" style="font-size:12px;margin-top:8px;min-height:16px;color:#64748b"></div>
  </div>`;
  document.body.appendChild(modal);

  modal.querySelector('#poly-copy-cancel').onclick = ()=>modal.remove();
  modal.querySelector('#poly-copy-ok').onclick = async ()=>{
    const checked = [...modal.querySelectorAll('#poly-copy-years input:checked')].map(i=>i.value);
    if(!checked.length){ alert('Selecteer minimaal één jaar.'); return; }
    const status = modal.querySelector('#poly-copy-status');
    const okBtn = modal.querySelector('#poly-copy-ok');
    okBtn.disabled = true; okBtn.textContent = '⏳ Bezig…';

    const props = layer._props || {};
    const latlngs = layer.getLatLngs().flat(3).map(p=>({lat:p.lat,lng:p.lng}));
    const group = props.zoneId || normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
    const _db2 = getFirestore(app);

    let done = 0;
    for(const yr of checked){
      try{
        const newId = genId('poly');
        const path = `maps/${yr}/${group}/data/polygons/${newId}`;
        await setDoc(doc(_db2, path), { id:newId, label:props.label||'', color:props.color||'#0aa879', latlngs, zoneId:group, coordUid: props.coordUid || null });
        done++;
        status.textContent = `✅ Gekopieerd naar ${yr}`;
      } catch(e){
        status.textContent = `❌ Fout bij ${yr}: ${e.message}`;
      }
    }
    okBtn.textContent = `✅ Klaar (${done} jaar${done!==1?'en':''})`;
    if (done) _logPoly(layer, `Gekopieerd naar ${checked.join(', ')}`); // Fix 317
    setTimeout(()=>modal.remove(), 1500);
  };
}

// Fix 208: bepaalt of een lat/lng-punt binnen een polygoonlaag valt (ray-casting op de buitenring).
// Nodig omdat Geoman de polygoon-vlakken tijdens bewerken vaak niet-interactief maakt,
// waardoor een gewone layer.on('dblclick', …) niet meer afgaat op klikken middenin de vorm.
function _pointInPolygonLayer(latlng, layer) {
  try {
    let ring = layer.getLatLngs();
    while (Array.isArray(ring) && ring.length && Array.isArray(ring[0])) ring = ring[0];
    if (!Array.isArray(ring) || ring.length < 3) return layer.getBounds().contains(latlng);
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].lng, yi = ring[i].lat;
      const xj = ring[j].lng, yj = ring[j].lat;
      const intersect = ((yi > latlng.lat) !== (yj > latlng.lat)) &&
        (latlng.lng < (xj - xi) * (latlng.lat - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  } catch { return layer.getBounds().contains(latlng); }
}

// Fix 303: deelgebied koppelen aan een deelgebied-coördinator (door gebiedsbeheerder of admin).
// Namen worden via textContent gezet (geen innerHTML met gebruikersdata).
function _linkCoordinator(layer){
  if(!canEdit()) return;
  const zone = normalizeZone(layer._props?.zoneId || $('sel-group')?.value || '');
  const opts = Object.entries(_coordinators)
    .filter(([, c]) => c.zones.includes(zone))
    .sort((a, b) => a[1].name.localeCompare(b[1].name));
  document.getElementById('poly-coord-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'poly-coord-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)';
  const box = document.createElement('div');
  box.style.cssText = 'background:#fff;border-radius:12px;padding:20px 24px;min-width:260px;max-width:90vw;box-shadow:0 8px 32px rgba(0,0,0,.25)';
  const h = document.createElement('h3'); h.style.cssText = 'margin:0 0 10px;font-size:15px'; h.textContent = '🧭 Coördinator koppelen';
  const p = document.createElement('p'); p.style.cssText = 'font-size:13px;color:#475569;margin:0 0 12px';
  p.textContent = `Deelgebied: ${layer._props?.label || '(geen naam)'}`;
  const sel = document.createElement('select'); sel.id = 'poly-coord-sel';
  sel.style.cssText = 'width:100%;padding:8px;border-radius:6px;border:1px solid #cbd5e1;font-size:14px;margin-bottom:8px';
  const none = document.createElement('option'); none.value = ''; none.textContent = '— geen coördinator —'; sel.appendChild(none);
  opts.forEach(([uid, c]) => { const o = document.createElement('option'); o.value = uid; o.textContent = c.name; sel.appendChild(o); });
  sel.value = layer._props?.coordUid && _coordinators[layer._props.coordUid] ? layer._props.coordUid : '';
  const hint = document.createElement('p'); hint.style.cssText = 'font-size:12px;color:#64748b;margin:0 0 14px';
  hint.textContent = opts.length
    ? 'De coördinator krijgt een melding als hij iets buiten zijn deelgebied wijzigt (dat mag wel).'
    : 'Er zijn nog geen deelgebied-coördinatoren in dit gebied. Geef eerst iemand die rol via ⚙️ Beheer.';
  const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px';
  const cancel = document.createElement('button'); cancel.textContent = 'Annuleren';
  cancel.style.cssText = 'flex:1;padding:8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer';
  const ok = document.createElement('button'); ok.id = 'poly-coord-ok'; ok.textContent = 'Opslaan';
  ok.style.cssText = 'flex:2;padding:8px;border-radius:6px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-weight:600';
  row.append(cancel, ok); box.append(h, p, sel, hint, row); modal.appendChild(box); document.body.appendChild(modal);
  cancel.onclick = () => modal.remove();
  modal.addEventListener('click', ev => { if (ev.target === modal) modal.remove(); });
  ok.onclick = () => {
    layer._props.coordUid = sel.value || null;
    persistPolygon(layer);
    _updatePolyTopCoord(layer); // Fix 356
    _logPoly(layer, sel.value ? `Coördinator gekoppeld: ${_coordinators[sel.value]?.name || '?'}` : 'Coördinator ontkoppeld');
    modal.remove();
  };
}
// Fix 352: vrijwilligers koppel je niet meer via het deelgebied, maar in Beheer › Gebruikers.
// Mag deze gebruiker vrijwilligers aan dit deelgebied koppelen? Gebiedsbeheerder/admin, of de coördinator van dát deelgebied.
function _canLinkVolunteers(layer){
  return canEdit() || (_currentRole === 'coordinator' && layer?._props?.coordUid === auth.currentUser?.uid);
}
// Fix 306: welke deelgebieden horen bij deze gebruiker (als vrijwilliger of als coördinator)
function _subareasOf(uid){
  return _areaPolygons().filter(l => (l._props?.volunteerUids || []).includes(uid) || l._props?.coordUid === uid);
}
window.__hzSubareasOf = (uid) => _subareasOf(uid).map(l => l._props?.label || '(geen naam)');
// Fix 313: deelgebieden van het open gebied voor het nieuwe beheerscherm, en (ont)koppelen
window.__hzSubareasAll = () => _areaPolygons().map(l => ({ id: l._props?.id, label: l._props?.label || '(geen naam)', coordUid: l._props?.coordUid || null, volunteerUids: [...(l._props?.volunteerUids || [])] }));
window.__hzToggleVolunteer = async (polyId, uid, on) => {
  const l = _areaPolygons().find(x => x._props?.id === polyId);
  if (!l || !_canLinkVolunteers(l)) throw new Error('geen recht');
  const set = new Set(l._props.volunteerUids || []);
  if (on) set.add(uid); else set.delete(uid);
  const uids = [...set].slice(0, 300);
  await patchPolygonInCloud(polyId, { volunteerUids: uids });
  l._props.volunteerUids = uids;
  _logPoly(l, `${on ? 'Vrijwilliger gekoppeld' : 'Vrijwilliger ontkoppeld'}: ${_volunteers[uid]?.name || '?'}`);
};
window.__hzMyUid = () => auth.currentUser?.uid || null;
// Fix 306: kaart opent op het eigen deelgebied (één keer per gebied/jaar na het laden)
let _fitDoneFor = null;
function _maybeFitToMySubareas(){
  const key = `${$('sel-year')?.value}|${normalizeZone($('sel-group')?.value || '')}`;
  if (_fitDoneFor === key) return;
  if (!['volunteer', 'coordinator'].includes(_currentRole)) return;
  const mine = _subareasOf(auth.currentUser?.uid);
  if (!mine.length) return;
  _fitDoneFor = key;
  try {
    let b = mine[0].getBounds(); mine.slice(1).forEach(l => b = b.extend(l.getBounds()));
    map.fitBounds(b, { padding: [24, 24], maxZoom: 16 });
  } catch {}
}
// Fix 303: melding "niet jouw deelgebied" voor een deelgebied-coördinator. Alleen een
// waarschuwing — de wijziging gaat gewoon door. Geen melding als er (nog) geen deelgebied
// aan hem gekoppeld is. Maximaal één melding per 20 seconden.
let _subareaWarnAt = 0;
function _warnIfNotMySubarea(latlng){
  try {
    if (_currentRole !== 'coordinator' || !latlng) return false;
    const uid = auth.currentUser?.uid; if (!uid) return false;
    const mine = polygonsGroup.getLayers().filter(l => l._props?.coordUid === uid);
    if (!mine.length) return false;
    if (mine.some(l => _pointInPolygonLayer(L.latLng(latlng.lat, latlng.lng), l))) return false;
    if (Date.now() - _subareaWarnAt < 20000) return true;
    _subareaWarnAt = Date.now();
    _showSubareaToast('⚠️ Niet jouw deelgebied — de wijziging is wel doorgevoerd.');
    return true;
  } catch { return false; }
}
function _showSubareaToast(msg){
  document.getElementById('subarea-toast')?.remove();
  const t = document.createElement('div'); t.id = 'subarea-toast'; t.textContent = msg;
  t.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);z-index:9300;background:#f59e0b;color:#1f2937;font-weight:600;font-size:14px;padding:10px 16px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:90vw;text-align:center';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}
// Fix 305: vorm bewerken met een vaste knoppenbalk (✓ Klaar / ✕ Stop). Er is maar één
// deelgebied tegelijk in bewerking; na Klaar of Stop verdwijnen de hoekpunt-bolletjes.
let _editingPoly = null, _editingOrig = null;
// Fix 322: tijdens tekenen/bewerken van een vorm staat de rest van de app uit (zie app.css .hz-shape-mode)
// ======================= Fix 375: gemeente- of wijkgrens bij het tekenen van een deelgebied =======================
// Tijdens tekenen/bewerken van een vorm tonen we de grens van PDOK (Kadaster gemeentegrenzen of
// CBS wijken). De lijnen zijn 'snappable', zodat hoekpunten op de grens vastklikken. Er gaan geen
// persoonsgegevens naar PDOK: alleen het kaartgebied (bbox). Geometrie wordt als vorm getekend, nooit als HTML.
const GRENS_SRC = {
  gemeente: { url: 'https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/gemeentegebied/items', limit: 30, attr: 'Gemeentegrenzen © Kadaster (PDOK)' },
  wijk:     { url: 'https://api.pdok.nl/cbs/wijken-en-buurten-2025/ogc/v1/collections/wijken/items',             limit: 100, attr: 'Wijken © CBS (PDOK)' },
};
// Fix 377: aan/uit via het filter (altijd zichtbaar als hij aan staat); standaard uit
const GRENS_KEY = 'hornetapp_grens_filter';
let _grensMode = (() => { try { const v = localStorage.getItem(GRENS_KEY); return GRENS_SRC[v] ? v : 'uit'; } catch { return 'uit'; } })();
function _setGrensMode(k){ _grensMode = GRENS_SRC[k] ? k : 'uit'; try { localStorage.setItem(GRENS_KEY, _grensMode); } catch {} _grensLoad(); }
function _grensInit(){ map.off('moveend', _grensSchedule); map.on('moveend', _grensSchedule); _grensLoad(); }
let _grensLayer = null, _grensAttr = null, _grensReq = 0, _grensTimer = null;
const _grensCache = new Map();
function _grensClear(){
  if (_grensLayer) { try { map.removeLayer(_grensLayer); } catch {} _grensLayer = null; }
  if (_grensAttr) { try { map.attributionControl?.removeAttribution(_grensAttr); } catch {} _grensAttr = null; }
}
async function _grensLoad(){
  if (!GRENS_SRC[_grensMode]) { _grensClear(); return; }
  if (map.getZoom() < 11) { _grensClear(); _grensStatus('Zoom verder in om de grens te zien'); return; }
  const src = GRENS_SRC[_grensMode];
  const b = map.getBounds().pad(0.3);
  const r = (x) => Math.round(x * 200) / 200; // ~500 m raster, zodat de cache vaak raakt
  const bbox = [r(b.getWest()), r(b.getSouth()), r(b.getEast()), r(b.getNorth())].join(',');
  const key = _grensMode + '|' + bbox;
  const my = ++_grensReq;
  let fc = _grensCache.get(key);
  if (!fc) {
    _grensStatus('Grens laden…');
    try {
      const u = new URL(src.url); u.searchParams.set('f', 'json'); u.searchParams.set('bbox', bbox); u.searchParams.set('limit', String(src.limit));
      const res = await fetch(u.toString(), { headers: { Accept: 'application/geo+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error('http ' + res.status);
      const j = await res.json();
      fc = { type: 'FeatureCollection', features: (Array.isArray(j?.features) ? j.features : []).filter(f => f && f.geometry && /Polygon$/.test(f.geometry.type)).map(f => ({ type: 'Feature', geometry: f.geometry, properties: {} })) };
      _grensCache.set(key, fc);
      if (_grensCache.size > 30) _grensCache.delete(_grensCache.keys().next().value);
    } catch { if (my === _grensReq) _grensStatus('Grens kon niet geladen worden'); return; }
  }
  if (my !== _grensReq || !GRENS_SRC[_grensMode]) return;
  _grensClear();
  const lines = _grensLines(fc, map.getBounds().pad(0.3));
  const col = _grensMode === 'wijk' ? '#7c3aed' : '#0f172a';
  _grensLayer = L.layerGroup(lines.map(ll => L.polyline(ll, { interactive: false, pmIgnore: false, snapIgnore: false, color: col, weight: 2.5, opacity: .85, dashArray: '8 6' }))).addTo(map);
  _grensAttr = src.attr; try { map.attributionControl?.addAttribution(_grensAttr); } catch {}
  _grensStatus(fc.features.length ? '' : 'Geen grens in dit stuk kaart');
}
// Fix 376: grenzen vereenvoudigen (± 3 m) en alleen het stuk in beeld houden — anders is vastklikken
// op een telefoon traag (duizenden punten) en lijkt de app vast te lopen
function _grensLines(fc, bounds){
  const Z = 17, TOL = 1; // 1 px op zoom 17 ≈ 1 m; met Douglas-Peucker blijft de vorm exact genoeg
  const pb = L.bounds(map.project(bounds.getSouthWest(), Z), map.project(bounds.getNorthEast(), Z));
  const out = [];
  const addRing = (ring) => {
    if (!Array.isArray(ring) || ring.length < 2) return;
    const pts = ring.map(c => map.project(L.latLng(c[1], c[0]), Z));
    // knip in stukken die in beeld liggen
    let cur = [];
    const flush = () => { if (cur.length >= 2) out.push(L.LineUtil.simplify(cur, TOL).map(q => map.unproject(q, Z))); cur = []; };
    for (let i = 0; i < pts.length; i++) {
      const inside = pb.contains(pts[i]) || (i > 0 && pb.intersects(L.bounds(pts[i - 1], pts[i])));
      if (inside) { if (!cur.length && i > 0) cur.push(pts[i - 1]); cur.push(pts[i]); }
      else { if (cur.length) cur.push(pts[i]); flush(); }
    }
    flush();
  };
  (fc.features || []).forEach(f => {
    const g = f.geometry;
    if (g.type === 'Polygon') g.coordinates.forEach(addRing);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(poly => poly.forEach(addRing));
  });
  return out;
}
function _grensSchedule(){ clearTimeout(_grensTimer); _grensTimer = setTimeout(_grensLoad, 400); }
function _grensStatus(){ /* Fix 377: geen aparte balk meer */ }

function _setShapeMode(on){ document.body.classList.toggle('hz-shape-mode', !!on); } // Fix 377: grens staat nu in het filter
let _drawPending = {};      // Fix 322: naam/kleur gekozen tijdens tekenen (vorm bestaat nog niet)
let _editPropsSaved = false; // Fix 322: kenmerken tussentijds opgeslagen → bij Stop de teruggezette vorm ook opslaan
const POLY_COLORS = ['#0aa879', '#2563eb', '#f59e0b', '#dc2626', '#7c3aed', '#db2777', '#0891b2', '#475569'];
// Fix 322: actiebalk bovenin tijdens tekenen en bewerken (naam, kleur, koppelen, kopiëren, verwijderen)
function _showPolyTop(layer, workingLayer){
  _hidePolyTop();
  const bar = document.createElement('div'); bar.id = 'hz-poly-top'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Deelgebied');
  const hdr = document.querySelector('header'); const sb = document.getElementById('hdr-statusbar');
  const top = Math.max(hdr?.getBoundingClientRect().bottom || 0, sb && sb.offsetParent ? sb.getBoundingClientRect().bottom : 0);
  bar.style.top = (top + 8) + 'px';
  const props = layer ? layer._props : _drawPending;
  // naam
  const row1 = document.createElement('div'); row1.className = 'hz-pt-row';
  const name = document.createElement('input'); name.type = 'text'; name.maxLength = 100; name.className = 'hz-pt-name';
  name.placeholder = 'Naam deelgebied'; name.value = props.label || ''; name.setAttribute('aria-label', 'Naam deelgebied');
  const saveName = () => {
    const v = name.value.trim().slice(0, 100);
    if (!layer) { _drawPending.label = v; return; }
    const old = layer._props.label || '';
    if (v === old) return;
    layer._props.label = v; refreshPolygonLabel(layer); persistPolygon(layer); _editPropsSaved = true;
    _logPoly(layer, `Naam gewijzigd (was '${old}')`);
  };
  name.addEventListener('change', saveName); name.addEventListener('blur', saveName);
  name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
  const colBtn = document.createElement('button'); colBtn.type = 'button'; colBtn.className = 'hz-pt-col'; colBtn.title = 'Kleur kiezen'; colBtn.setAttribute('aria-label', 'Kleur kiezen');
  const paintBtn = () => { colBtn.style.background = safeColor(props.color, '#0aa879'); };
  paintBtn();
  // Fix 382: kaartje inklappen om vrij te kunnen tekenen
  const fold = document.createElement('button'); fold.type = 'button'; fold.className = 'hz-pt-fold'; fold.textContent = '▴';
  fold.title = 'Inklappen'; fold.setAttribute('aria-label', 'Kaartje inklappen');
  row1.append(name, colBtn, fold);
  const pill = document.createElement('button'); pill.type = 'button'; pill.className = 'hz-pt-pill'; pill.setAttribute('aria-label', 'Kaartje uitklappen');
  const setPill = () => { pill.textContent = '▾ ' + (name.value.trim() || (layer ? 'Deelgebied' : 'Nieuw deelgebied')); };
  setPill(); name.addEventListener('input', setPill);
  const setFold = (on) => { bar.classList.toggle('hz-pt-collapsed', on); try { localStorage.setItem('hornetapp_pt_collapsed', on ? '1' : '0'); } catch {} };
  fold.addEventListener('click', () => setFold(true));
  pill.addEventListener('click', () => setFold(false));
  bar.appendChild(pill);
  try { if (localStorage.getItem('hornetapp_pt_collapsed') === '1') bar.classList.add('hz-pt-collapsed'); } catch {}
  // kleurenrij
  const dots = document.createElement('div'); dots.className = 'hz-pt-dots'; dots.hidden = true;
  const setColor = (c) => {
    c = safeColor(c, '#0aa879');
    if (!layer) {
      _drawPending.color = c;
      try { workingLayer?.setStyle({ color: c, fillColor: c }); map.pm.setPathOptions({ color: c, fillColor: c }); } catch {}
    } else {
      if (c === layer._props.color) return;
      layer._props.color = c; layer.setStyle({ color: c, fillColor: c }); refreshPolygonLabel(layer); persistPolygon(layer); _editPropsSaved = true;
      _logPoly(layer, 'Kleur gewijzigd');
    }
    paintBtn(); dots.hidden = true;
  };
  POLY_COLORS.forEach(c => { const d = document.createElement('button'); d.type = 'button'; d.className = 'hz-pt-dot'; d.style.background = c; d.setAttribute('aria-label', 'Kleur ' + c); d.addEventListener('click', () => setColor(c)); dots.appendChild(d); });
  const more = document.createElement('button'); more.type = 'button'; more.className = 'hz-pt-more'; more.textContent = 'Meer…';
  more.addEventListener('click', () => openColorModal(props.color || '#0aa879', setColor));
  dots.appendChild(more);
  colBtn.addEventListener('click', () => { dots.hidden = !dots.hidden; });
  bar.append(row1, dots);
  // acties (alleen als de vorm al bestaat)
  if (layer) {
    const acts = document.createElement('div'); acts.className = 'hz-pt-acts';
    const mk = (ic, txt, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; if (cls) b.className = cls;
      const i = document.createElement('span'); i.textContent = ic; const t = document.createElement('small'); t.textContent = txt; b.append(i, t); b.addEventListener('click', fn); acts.appendChild(b); };
    // Fix 356: gekoppelde coördinator zichtbaar in het blokje
    const ci = document.createElement('div'); ci.id = 'hz-pt-coord'; ci.className = 'hz-pt-coord';
    bar.appendChild(ci); _updatePolyTopCoord(layer, ci);
    mk('🧭', 'Coördinator', () => _linkCoordinator(layer));
    mk('📋', 'Kopie jaar', () => _copyPolygonToYear(layer));
    mk('✂️', 'Splitsen', () => { _endPolyEdit(true); _startPolySplit(layer); }); // Fix 383
    // Fix 382: samenvoegen vanuit het bewerk-kaartje, met eerst de vraag om een backup
    mk('🔗', 'Samenvoegen', () => {
      if (confirm('Wil je eerst een backup van alle deelgebieden downloaden? (aanbevolen — samenvoegen kun je niet ongedaan maken)')) _polyioExport();
      _endPolyEdit(true);
      _openPolyMerge(layer);
    });
    mk('🗑️', 'Verwijderen', () => {
      const lbl = layer._props?.label ? `'${layer._props.label}'` : 'dit deelgebied';
      if (!confirm(`Weet je zeker dat je ${lbl} wilt verwijderen?`)) return;
      _endPolyEdit(false, true);
      const id = layer._props?.id; _logPoly(layer, 'Verwijderd');
      if (id) deletePolygonFromCloud(id);
      _removePolygonLayer(layer); _onPolygonsChanged();
    }, 'hz-pt-del');
    bar.appendChild(acts);
  }
  document.body.appendChild(bar);
}
function _hidePolyTop(){ document.getElementById('hz-poly-top')?.remove(); }
function _updatePolyTopCoord(layer, el){
  const ci = el || document.getElementById('hz-pt-coord'); if (!ci) return;
  const cu = layer?._props?.coordUid;
  ci.replaceChildren();
  if (cu) { ci.append(document.createTextNode('🧭 Coördinator: ')); const b = document.createElement('strong'); b.textContent = _coordinators[cu]?.name || 'onbekend (geen coördinator meer)'; ci.appendChild(b); }
  else { ci.textContent = '🧭 Nog geen coördinator toegewezen'; ci.classList.add('hz-pt-coord-none'); return; }
  ci.classList.remove('hz-pt-coord-none');
}
function _inShapeMode(){ return document.body.classList.contains('hz-shape-mode'); }
function _cloneLatLngs(ll){ return Array.isArray(ll) ? ll.map(_cloneLatLngs) : L.latLng(ll.lat, ll.lng); }
function _startPolyEdit(layer){
  if(!canEdit() || !layer?.pm) return;
  if(_editingPoly && _editingPoly !== layer) _endPolyEdit(true);
  try { map.pm.disableDraw(); } catch {}
  _editingPoly = layer;
  _editingOrig = _cloneLatLngs(layer.getLatLngs());
  layer.pm.enable();
  _setShapeMode(true); // Fix 322
  _editPropsSaved = false;
  _showPolyTop(layer);
  const endOnDbl = (ev) => {
    if (!_pointInPolygonLayer(ev.latlng, layer)) return; // Fix 208: dubbelklik binnen de vorm = klaar
    if (ev.originalEvent) L.DomEvent.preventDefault(ev.originalEvent);
    _endPolyEdit(true);
  };
  layer._pmEndEditHandler = endOnDbl;
  map.on('dblclick', endOnDbl);
  _showPolyBar([
    { txt: '✓ Klaar', fn: () => _endPolyEdit(true) },
    { txt: '✕ Stop',  fn: () => _endPolyEdit(false) }
  ], 'Sleep de bolletjes · lang indrukken = punt weg · dan ✓ Klaar');
}
function _endPolyEdit(save, deleting){
  const layer = _editingPoly; if(!layer) return;
  _editingPoly = null;
  try { layer.pm.disable(); } catch {}
  _setShapeMode(false); // Fix 322
  _hidePolyTop();
  if(layer._pmEndEditHandler){ map.off('dblclick', layer._pmEndEditHandler); layer._pmEndEditHandler = null; }
  _hidePolyBar();
  const ae = document.activeElement; if (ae && ae.classList?.contains('hz-pt-name')) ae.blur();
  if(deleting){ _editingOrig = null; return; }
  const shapeChanged = _editingOrig && JSON.stringify(_cloneLatLngs(layer.getLatLngs())) !== JSON.stringify(_editingOrig);
  if(save){ if(shapeChanged || _editPropsSaved){ persistPolygon(layer); } if(shapeChanged) _logPoly(layer, 'Vorm aangepast'); }
  else if(_editingOrig){ layer.setLatLngs(_editingOrig); refreshPolygonLabel(layer); if(_editPropsSaved) persistPolygon(layer); }
  _editingOrig = null; _editPropsSaved = false;
}
// knoppenbalk + korte vaste hulpregel onderin (zelfde stijl als bij tekenen; nooit over de kaart)
function _showPolyBar(buttons, hint){
  _hidePolyBar();
  const bar = document.createElement('div'); bar.id = 'hz-poly-bar';
  if(hint){ const h = document.createElement('div'); h.className = 'hz-poly-hint'; h.textContent = hint; bar.appendChild(h); }
  const row = document.createElement('div'); row.className = 'hz-poly-row';
  (buttons||[]).forEach(b => { const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'hz-poly-btn'; btn.textContent = b.txt; btn.addEventListener('click', b.fn); row.appendChild(btn); });
  bar.appendChild(row);
  // Fix 356: op een groot scherm Klaar/Stop direct onder het blokje bovenin, zodat je ze niet vergeet
  const top = document.getElementById('hz-poly-top');
  if (top && window.matchMedia('(min-width: 700px)').matches) { bar.classList.add('hz-in-top'); top.appendChild(bar); }
  else document.body.appendChild(bar);
}
function _hidePolyBar(){ document.getElementById('hz-poly-bar')?.remove(); }
// Fix 317: wijzigingen aan deelgebieden in het actielog (ook zichtbaar voor admin en staf)
function _logPoly(layer, what){
  try {
    const c = layer.getBounds().getCenter();
    const ref = { _meta: { id: layer._props?.id }, getLatLng: () => c };
    const lbl = layer._props?.label ? `'${layer._props.label}'` : '(geen naam)';
    _logAction('polygon', { note: `${what}: ${lbl}`.slice(0, 200) }, ref);
  } catch {}
}
function persistPolygon(layer){
  _onPolygonsChanged(); // Fix 304: vorm kan gewijzigd zijn
  const id = layer._props?.id || genId('poly'); layer._props.id = id;
  const latlngs = layer.getLatLngs().flat(3).map(p=>({lat:p.lat,lng:p.lng}));
  // zoneId meeopslaan — nodig voor beheerder-opzoeken en zone filtering
  const zoneId = layer._props.zoneId || normalizeZone($('sel-group')?.value || '');
  if(!layer._props.zoneId) layer._props.zoneId = zoneId;
  const doc = { id, label:layer._props.label||'', color:layer._props.color||'#0aa879', latlngs, zoneId, coordUid: layer._props.coordUid || null, volunteerUids: layer._props.volunteerUids || [] }; // Fix 303/306
  if(_isDemoAccount()) doc.demo = true;
  savePolygonToCloud(doc);
}
// ======================= Fix 378: deelgebieden — backup (export), import uit bestand, CBS-wijken/buurten =======================
// Alleen voor gebiedsbeheerder/admin (de Firestore-regels staan aanmaken/verwijderen ook alleen hen toe).
// Alles wat binnenkomt (bestand of PDOK) is onbetrouwbaar: we nemen alleen vormen, een opgeschoonde naam en
// een geldige kleur over, en tonen namen met textContent.
const POLYIO_MAX_FEATURES = 300, POLYIO_MAX_POINTS = 1500, POLYIO_MAX_FILE = 8 * 1024 * 1024;
function _polyioZone(){ return normalizeZone($('sel-group')?.value || DEFAULT_GROUP); }
function _polyioYear(){ return String($('sel-year')?.value || DEFAULT_YEAR); }
function _polyioLayers(){ const z = _polyioZone(); return polygonsGroup.getLayers().filter(l => l._props && (!l._props.zoneId || normalizeZone(l._props.zoneId) === z)); }
function _cleanLabel(v){ return String(v ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100); }
function _cleanColor(v, i){ return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toLowerCase() : POLY_COLORS[i % POLY_COLORS.length]; }
function _polyioDownload(name, obj){
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/geo+json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
// Backup van de huidige deelgebieden als GeoJSON (met koppelingen, zodat terugzetten alles herstelt)
function _polyioExport(){
  const z = _polyioZone(), y = _polyioYear();
  const feats = _polyioLayers().map(l => {
    const ring = l.getLatLngs().flat(3).map(p => [Math.round(p.lng * 1e7) / 1e7, Math.round(p.lat * 1e7) / 1e7]);
    if (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push(ring[0]);
    const pr = l._props || {};
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { label: pr.label || '', color: pr.color || '#0aa879', zoneId: pr.zoneId || z, coordUid: pr.coordUid || null, volunteerUids: pr.volunteerUids || [] } };
  });
  const d = new Date(), stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  _polyioDownload(`deelgebieden-${z}-${y}-${stamp}.geojson`, { type: 'FeatureCollection', hoornaarzoeken: { versie: 1, gebied: z, jaar: y, gemaakt: d.toISOString() }, features: feats });
  return feats.length;
}
// Ring (lijst [lng,lat]) → vereenvoudigde lijst {lat,lng}; null als te klein
function _polyioRing(ring){
  if (!Array.isArray(ring) || ring.length < 4) return null;
  const Z = 17;
  let pts = [];
  for (const c of ring) { if (!Array.isArray(c) || !Number.isFinite(+c[0]) || !Number.isFinite(+c[1])) return null;
    const lng = +c[0], lat = +c[1]; if (lat < 50 || lat > 54 || lng < 3 || lng > 8) return null; // alleen Nederland
    pts.push(map.project(L.latLng(lat, lng), Z)); }
  let tol = 2, out = L.LineUtil.simplify(pts, tol); // ± 2 m
  while (out.length > POLYIO_MAX_POINTS && tol < 200) { tol *= 1.6; out = L.LineUtil.simplify(pts, tol); }
  if (out.length < 3) return null;
  return out.map(q => { const ll = map.unproject(q, Z); return { lat: Math.round(ll.lat * 1e7) / 1e7, lng: Math.round(ll.lng * 1e7) / 1e7 }; });
}
// GeoJSON → lijst {label, color, latlngs, coordUid?, volunteerUids?}
function _polyioParse(fc, nameKeys, keepLinks){
  if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new Error('Geen GeoJSON FeatureCollection.');
  if (fc.features.length > POLYIO_MAX_FEATURES) throw new Error(`Te veel vormen (${fc.features.length}); maximaal ${POLYIO_MAX_FEATURES}.`);
  const res = [];
  fc.features.forEach((f, i) => {
    const g = f?.geometry, pr = (f && typeof f.properties === 'object' && f.properties) || {};
    const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
    const name = _cleanLabel(nameKeys.map(k => pr[k]).find(v => v != null && String(v).trim() !== '') || `Deelgebied ${i + 1}`);
    const rings = polys.map(p => _polyioRing(Array.isArray(p) ? p[0] : null)).filter(Boolean);
    if (!rings.length) return;
    // kleine losse stukjes (< 2 % van het grootste) weglaten
    const area = (r) => { let a = 0; for (let k = 0, j = r.length - 1; k < r.length; j = k++) a += (r[j].lng + r[k].lng) * (r[j].lat - r[k].lat); return Math.abs(a / 2); };
    const big = Math.max(...rings.map(area));
    const keep = rings.filter(r => area(r) >= big * 0.02);
    keep.forEach((r, n) => {
      const it = { label: keep.length > 1 ? _cleanLabel(`${name} (${n + 1})`) : name, color: _cleanColor(pr.color, res.length), latlngs: r };
      if (keepLinks) {
        if (typeof pr.coordUid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(pr.coordUid)) it.coordUid = pr.coordUid;
        if (Array.isArray(pr.volunteerUids)) it.volunteerUids = pr.volunteerUids.filter(u => typeof u === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(u)).slice(0, 300);
      }
      res.push(it);
    });
  });
  if (!res.length) throw new Error('Geen bruikbare vlakken gevonden (alleen Polygon/MultiPolygon in Nederland).');
  return res;
}
async function _polyioFetchCbs(level){
  const zone = _polyioZone();
  // gemeentecode opzoeken bij het Kadaster op naam van het gebied
  let naam = zone;
  let code = null;
  const look = async (n) => {
    const u = new URL('https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/gemeentegebied/items');
    u.searchParams.set('f', 'json'); u.searchParams.set('naam', n); u.searchParams.set('limit', '1');
    const r = await fetch(u.toString(), { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('PDOK gaf een fout (' + r.status + ').');
    const j = await r.json(); const c = j?.features?.[0]?.properties?.code;
    return /^\d{4}$/.test(String(c || '')) ? 'GM' + c : null;
  };
  code = await look(naam);
  if (!code) {
    const inp = prompt('Gemeente "' + naam + '" niet gevonden. Welke gemeente bedoel je?', naam);
    if (!inp) return null;
    naam = inp.trim(); code = await look(naam);
    if (!code) throw new Error('Gemeente "' + naam + '" niet gevonden bij het Kadaster.');
  }
  const feats = [];
  let next = `https://api.pdok.nl/cbs/wijken-en-buurten-2025/ogc/v1/collections/${level === 'buurt' ? 'buurten' : 'wijken'}/items?f=json&limit=100&gemeentecode=${code}`;
  for (let page = 0; next && page < 6; page++) {
    const r = await fetch(next, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('PDOK gaf een fout (' + r.status + ').');
    const j = await r.json();
    (j.features || []).forEach(f => feats.push({ type: 'Feature', geometry: f.geometry, properties: { naam: f.properties?.[level === 'buurt' ? 'buurtnaam' : 'wijknaam'] } }));
    const nl = (j.links || []).find(l => l.rel === 'next')?.href;
    next = (typeof nl === 'string' && nl.startsWith('https://api.pdok.nl/')) ? nl : null;
  }
  return { naam, fc: { type: 'FeatureCollection', features: feats } };
}
// Hoofdscherm
function _openPolyIO(){
  if (!canEdit()) { alert('Alleen een gebiedsbeheerder kan deelgebieden importeren of exporteren.'); return; }
  const cur = _polyioLayers();
  const { ov, card, btn } = _actieSheet('Deelgebieden — backup en import',
    `Gebied ${_polyioZone()} · ${_polyioYear()} · nu ${cur.length} deelgebied${cur.length === 1 ? '' : 'en'}. Maak eerst een backup voordat je een andere set inlaadt.`, null);
  const eb = btn('⬇️ Backup downloaden (GeoJSON)', true, () => { const n = _polyioExport(); eb.textContent = '✓ Backup gedownload (' + n + ')'; });
  const fi = document.createElement('input'); fi.type = 'file'; fi.accept = '.geojson,.json,application/geo+json,application/json'; fi.style.display = 'none'; card.appendChild(fi);
  btn('⬆️ Bestand importeren (GeoJSON)…', false, () => fi.click());
  fi.addEventListener('change', async () => {
    const f = fi.files?.[0]; if (!f) return;
    if (f.size > POLYIO_MAX_FILE) { alert('Bestand is te groot (max 8 MB).'); return; }
    try {
      const fc = JSON.parse(await f.text());
      const own = !!fc?.hoornaarzoeken;
      const items = _polyioParse(fc, ['label', 'naam', 'name', 'wijknaam', 'buurtnaam'], own);
      ov.remove(); _openPolyImportPreview(items, own ? 'backup ' + (fc.hoornaarzoeken.gebied || '') + ' ' + (fc.hoornaarzoeken.jaar || '') : 'bestand ' + f.name, own);
    } catch (e) { alert('Importeren lukt niet: ' + (e?.message || 'ongeldig bestand')); }
  });
  const cbs = async (level, b) => {
    b.disabled = true; const t = b.textContent; b.textContent = 'Ophalen bij CBS…';
    try {
      const r = await _polyioFetchCbs(level); if (!r) return;
      const items = _polyioParse(r.fc, ['naam'], false);
      ov.remove(); _openPolyImportPreview(items, `CBS ${level === 'buurt' ? 'buurten' : 'wijken'} ${r.naam} (2025)`, false);
    } catch (e) { alert('Ophalen lukt niet: ' + (e?.message || 'onbekende fout')); }
    finally { b.disabled = false; b.textContent = t; }
  };
  const bw = btn('🏘️ CBS-wijken van de gemeente', false, () => cbs('wijk', bw));
  const bb = btn('🏠 CBS-buurten van de gemeente', false, () => cbs('buurt', bb));
  btn('Sluiten', false, () => ov.remove());
}
function _openPolyImportPreview(items, bron, own){
  const cur = _polyioLayers();
  const { ov, card, btn } = _actieSheet('Importeren: ' + items.length + ' deelgebied' + (items.length === 1 ? '' : 'en'),
    'Bron: ' + bron + '. Controleer de namen; je kunt ze na het importeren nog aanpassen.', null);
  const list = document.createElement('div'); list.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:34dvh;overflow:auto;border:1px solid #e2e8f0;border-radius:10px;padding:6px 8px';
  items.forEach(it => { const r = document.createElement('div'); r.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;color:#334155';
    const d = document.createElement('span'); d.style.cssText = 'width:12px;height:12px;border-radius:3px;flex:none;background:' + it.color;
    const t = document.createElement('span'); t.textContent = it.label + ' · ' + it.latlngs.length + ' punten'; r.append(d, t); list.appendChild(r); });
  card.appendChild(list);
  const opt = document.createElement('div'); opt.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:10px;font-size:14px';
  const mk = (v, txt, on) => { const l = document.createElement('label'); l.style.cssText = 'display:flex;align-items:center;gap:8px';
    const r = document.createElement('input'); r.type = 'radio'; r.name = 'polyio-mode'; r.value = v; r.checked = on; l.append(r, document.createTextNode(txt)); opt.appendChild(l); return r; };
  const rAdd = mk('add', 'Toevoegen aan de huidige ' + cur.length + ' deelgebieden', !cur.length);
  const rRep = mk('replace', 'Vervangen: de huidige ' + cur.length + ' deelgebieden eerst verwijderen', !!cur.length);
  if (!cur.length) { rRep.disabled = true; rRep.parentElement.style.opacity = '.5'; }
  const bl = document.createElement('label'); bl.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:4px;font-size:13px;color:#475569';
  const bk = document.createElement('input'); bk.type = 'checkbox'; bk.checked = cur.length > 0; bl.append(bk, document.createTextNode('Eerst een backup van de huidige set downloaden'));
  opt.appendChild(bl);
  let lk = null;
  if (own) { const ll = document.createElement('label'); ll.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;color:#475569';
    lk = document.createElement('input'); lk.type = 'checkbox'; lk.checked = true; ll.append(lk, document.createTextNode('Coördinator en vrijwilligers weer koppelen (uit de backup)')); opt.appendChild(ll); }
  card.appendChild(opt);
  const go = btn('Importeren', true, async () => {
    const replace = rRep.checked;
    if (replace && !bk.checked && !confirm('Je hebt geen backup gekozen. De huidige deelgebieden worden verwijderd. Toch doorgaan?')) return;
    if (replace && !confirm('De huidige ' + cur.length + ' deelgebieden worden verwijderd en vervangen door ' + items.length + ' nieuwe. Doorgaan?')) return;
    go.disabled = true; go.textContent = 'Bezig…';
    if (bk.checked && cur.length) _polyioExport();
    const zoneId = _polyioZone();
    let del = 0, add = 0, fail = 0;
    if (replace) for (const l of cur) { const id = l._props?.id; try { if (id) await deletePolygonFromCloud(id); _removePolygonLayer(l); del++; } catch { fail++; } }
    for (const it of items) {
      const doc = { id: genId('poly'), label: it.label, color: it.color, latlngs: it.latlngs, zoneId,
        coordUid: (lk?.checked && it.coordUid) ? it.coordUid : null, volunteerUids: (lk?.checked && it.volunteerUids) ? it.volunteerUids : [] };
      if (_isDemoAccount()) doc.demo = true;
      try { await savePolygonToCloud(doc); upsertPolygonFromCloud(doc); add++; } catch { fail++; }
    }
    _onPolygonsChanged(); applyFilters();
    ov.remove();
    alert(`Klaar: ${add} toegevoegd${replace ? ', ' + del + ' verwijderd' : ''}${fail ? ', ' + fail + ' mislukt' : ''}.`);
  });
  btn('Terug', false, () => { ov.remove(); _openPolyIO(); });
}
window.__hzPolyIO = () => _openPolyIO();

// ======================= Fix 379: deelgebieden samenvoegen =======================
// De rekenbibliotheek (polygon-clipping, MIT) staat lokaal in /vendor en wordt pas geladen als je samenvoegt.
let _pcLoad = null;
function _loadPolygonClipping(){
  if (window.polygonClipping) return Promise.resolve(window.polygonClipping);
  if (!_pcLoad) _pcLoad = new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = './vendor/polygon-clipping.umd.min.js?v=1'; s.async = true;
    s.onload = () => window.polygonClipping ? ok(window.polygonClipping) : no(new Error('niet geladen'));
    s.onerror = () => { _pcLoad = null; no(new Error('niet geladen')); };
    document.head.appendChild(s);
  });
  return _pcLoad;
}
function _ringLL(layer){ return layer.getLatLngs().flat(3).map(p => L.latLng(p.lat, p.lng)); }
// punten van B die binnen 5 m van de rand van A liggen, op die rand leggen (dicht kleine kieren door vereenvoudiging)
function _snapRingTo(ring, targets, maxM){
  const Z = 18, mpp = (lat) => 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, Z);
  const segs = [];
  targets.forEach(t => { const tp = t.map(p => map.project(p, Z)); for (let i = 0; i < tp.length; i++) segs.push([tp[i], tp[(i + 1) % tp.length]]); });
  return ring.map(p => {
    if (targets.some(t => pointInPolygon(p.lat, p.lng, t))) return p; // ligt al binnen een buur: overlapt al
    const q = map.project(p, Z), lim = maxM / mpp(p.lat);
    let best = null, bd = lim;
    for (const [a, b] of segs) { const c = L.LineUtil.closestPointOnSegment(q, a, b), d = q.distanceTo(c); if (d < bd) { bd = d; best = c; } }
    if (!best) return p;
    // net over de rand heen (± 0,3 m), zodat de vlakken echt overlappen en tot één vorm samensmelten
    const v = best.subtract(q), len = Math.hypot(v.x, v.y);
    const extra = len > 1e-9 ? v.multiplyBy((0.5 / mpp(p.lat)) / len) : L.point(0, 0);
    return map.unproject(best.add(extra), Z);
  });
}
function _openPolyMerge(layer){
  if (!canEdit() || !layer?._props) return;
  const z = normalizeZone(layer._props.zoneId || $('sel-group')?.value || DEFAULT_GROUP);
  const others = polygonsGroup.getLayers().filter(l => l !== layer && l._props && normalizeZone(l._props.zoneId || z) === z);
  if (!others.length) { alert('Er is geen ander deelgebied om mee samen te voegen.'); return; }
  const bA = layer.getBounds().pad(0.02);
  const c0 = layer.getBounds().getCenter();
  const list = others.map(l => ({ l, touch: bA.intersects(l.getBounds()), d: c0.distanceTo(l.getBounds().getCenter()) }))
    .sort((a, b) => (b.touch - a.touch) || (a.d - b.d));
  const { ov, card, btn } = _actieSheet('Samenvoegen met ' + (layer._props.label || 'dit deelgebied'),
    'Kies de deelgebieden die erbij moeten. Ze moeten aan elkaar grenzen. Naam, kleur en coördinator komen van dit deelgebied; de vrijwilligers van alle gekozen gebieden worden samengevoegd.', null);
  const picks = new Set();
  const box = document.createElement('div'); box.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:36dvh;overflow:auto';
  list.forEach(({ l, touch, d }) => {
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:10px;cursor:pointer;background:#fff';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.style.cssText = 'width:20px;height:20px;accent-color:#0aa879;flex:none';
    cb.addEventListener('change', () => { if (cb.checked) picks.add(l); else picks.delete(l); });
    const dot = document.createElement('span'); dot.style.cssText = 'width:14px;height:14px;border-radius:3px;flex:none;background:' + safeColor(l._props.color, '#0aa879');
    const t = document.createElement('span'); t.style.cssText = 'flex:1;font-size:14px;color:#0f172a';
    t.textContent = (l._props.label || '(geen naam)') + (touch ? ' · grenst aan' : ' · ' + (d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m') + ' verderop');
    row.append(cb, dot, t); box.appendChild(row);
  });
  card.appendChild(box);
  const nl = document.createElement('label'); nl.style.cssText = 'display:flex;flex-direction:column;gap:4px;margin-top:10px;font-size:13px;color:#334155'; nl.textContent = 'Naam van het samengevoegde deelgebied';
  const ni = document.createElement('input'); ni.type = 'text'; ni.maxLength = 100; ni.value = layer._props.label || '';
  ni.style.cssText = 'height:40px;border:1px solid #cbd5e1;border-radius:10px;padding:0 10px;font:inherit;font-size:15px';
  nl.appendChild(ni); card.appendChild(nl);
  const go = btn('🔗 Samenvoegen', true, async () => {
    if (!picks.size) { alert('Kies minstens één deelgebied.'); return; }
    go.disabled = true; go.textContent = 'Bezig…';
    try {
      const pc = await _loadPolygonClipping();
      const ringA = _ringLL(layer);
      const sel = [...picks];
      // Fix 380: naad dichten in beide richtingen. Door het vereenvoudigen bij import kunnen grote wijken tot
      // ± 25 m van elkaar afwijken; punten van elk deelgebied die zo dicht bij de rand van een buur liggen
      // worden op (net over) die rand gelegd, zodat er geen spleet tussen blijft.
      const rings = [ringA, ...sel.map(_ringLL)];
      const geoms = rings.map((r, i) => _snapRingTo(r, rings.filter((_, j) => j !== i), 25))
        .map(r => { const c = r.map(p => [p.lng, p.lat]); c.push(c[0]); return [c]; });
      const res = pc.union(...geoms); // MultiPolygon: [ [outer, holes...], ... ]
      if (!res.length) throw new Error('leeg');
      const area = (ring) => { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]); return Math.abs(a / 2); };
      const parts = res.map(p => p[0]).sort((a, b) => area(b) - area(a));
      const big = area(parts[0]);
      if (parts.slice(1).some(r => area(r) > big * 0.01)) { alert('Deze deelgebieden raken elkaar niet (of maar op één punt). Kies deelgebieden die aan elkaar grenzen.'); go.disabled = false; go.textContent = '🔗 Samenvoegen'; return; }
      const Z = 17; let pts = parts[0].slice(0, -1).map(c => map.project(L.latLng(c[1], c[0]), Z));
      let tol = 0.5, out = L.LineUtil.simplify(pts, tol);
      while (out.length > POLYIO_MAX_POINTS && tol < 200) { tol *= 1.6; out = L.LineUtil.simplify(pts, tol); }
      const latlngs = out.map(q => map.unproject(q, Z));
      if (!confirm(`${sel.length + 1} deelgebieden worden één deelgebied "${_cleanLabel(ni.value) || layer._props.label || ''}". De andere ${sel.length} worden verwijderd. Doorgaan?`)) { go.disabled = false; go.textContent = '🔗 Samenvoegen'; return; }
      layer.setLatLngs(latlngs);
      layer._props.label = _cleanLabel(ni.value) || layer._props.label || '';
      layer._props.volunteerUids = [...new Set([layer._props.volunteerUids || [], ...sel.map(l => l._props.volunteerUids || [])].flat())].slice(0, 300);
      if (!layer._props.coordUid) layer._props.coordUid = sel.map(l => l._props.coordUid).find(Boolean) || null;
      persistPolygon(layer);
      for (const l of sel) { const id = l._props?.id; if (id) await deletePolygonFromCloud(id); _removePolygonLayer(l); }
      refreshPolygonLabel(layer); _onPolygonsChanged(); applyFilters();
      ov.remove();
    } catch (e) { alert('Samenvoegen lukte niet (' + (e?.message || 'fout') + ').'); go.disabled = false; go.textContent = '🔗 Samenvoegen'; }
  });
  btn('Annuleren', false, () => ov.remove());
}

// ======================= Fix 383: deelgebied splitsen met een snijlijn =======================
// Je tekent een lijn dwars over het deelgebied. Het grootste deel houdt naam, kleur, coördinator en
// vrijwilligers; elk ander deel wordt een nieuw deelgebied met dezelfde kleur en de naam "Kopie van …".
let _splitTarget = null;
function _startPolySplit(layer){
  if (!canEdit() || !layer?._props) return;
  _splitTarget = layer;
  try { map.pm.enableDraw('Line', { snappable: true, templineStyle: { color: '#dc2626', dashArray: '6 4' }, hintlineStyle: { color: '#dc2626', dashArray: '6 4' }, pathOptions: { color: '#dc2626' } }); }
  catch { _splitTarget = null; alert('Tekenen van de snijlijn lukt niet.'); return; }
  // hulpregel + annuleren
  setTimeout(() => {
    const h = document.getElementById('hz-draw-hint');
    if (h) h.textContent = 'Teken de snijlijn dwars over "' + (layer._props.label || 'het deelgebied') + '" · begin en eindig buiten de vorm · tik op het laatste punt of op ✂️ Splitsen';
    const c = document.createElement('div'); c.id = 'hz-split-bar'; c.className = 'hz-poly-bar';
    c.style.cssText = 'position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:8000;display:flex;gap:8px';
    const fin = document.createElement('button'); fin.type = 'button'; fin.className = 'hz-poly-btn'; fin.textContent = '✂️ Splitsen';
    fin.addEventListener('click', () => { try { map.pm.Draw.Line._finishShape(); } catch {} });
    const st = document.createElement('button'); st.type = 'button'; st.className = 'hz-poly-btn'; st.textContent = '✕ Annuleren';
    st.addEventListener('click', () => { _splitTarget = null; try { map.pm.disableDraw(); } catch {} });
    c.append(fin, st); document.body.appendChild(c);
  }, 0);
}
async function _doPolySplit(layer, line){
  try {
    const pc = await _loadPolygonClipping();
    const ring = _ringLL(layer).map(p => [p.lng, p.lat]); ring.push(ring[0]);
    const pts = line.getLatLngs().flat(3);
    if (pts.length < 2) throw new Error('lijn te kort');
    // dunne strook (± 10 cm breed) langs elk stukje lijn
    const Z = 20, mpp = (lat) => 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, Z);
    const strips = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = map.project(pts[i], Z), b = map.project(pts[i + 1], Z);
      const v = b.subtract(a), len = Math.hypot(v.x, v.y); if (len < 1e-6) continue;
      const hw = 0.05 / mpp(pts[i].lat), n = L.point(-v.y / len * hw, v.x / len * hw), ex = L.point(v.x / len * hw, v.y / len * hw);
      const q = [a.subtract(ex).add(n), b.add(ex).add(n), b.add(ex).subtract(n), a.subtract(ex).subtract(n)].map(p => { const ll = map.unproject(p, Z); return [ll.lng, ll.lat]; });
      q.push(q[0]); strips.push([q]);
    }
    const res = pc.difference([ring], ...strips);
    const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s / 2); };
    const parts = res.map(p => p[0]).sort((x, y) => area(y) - area(x));
    const big = parts.length ? area(parts[0]) : 0;
    const keep = parts.filter(r => area(r) >= big * 0.01);
    if (keep.length < 2) { alert('De snijlijn moet het deelgebied helemaal doorsnijden: begin en eindig buiten de vorm.'); return; }
    const name = layer._props.label || 'deelgebied';
    if (!confirm(`"${name}" wordt gesplitst in ${keep.length} delen. Het grootste deel houdt de naam; ${keep.length === 2 ? 'het andere deel heet' : 'de andere delen heten'} "Kopie van ${name}". Doorgaan?`)) return;
    const toLL = (r) => r.slice(0, -1).map(c => L.latLng(c[1], c[0]));
    layer.setLatLngs(toLL(keep[0])); persistPolygon(layer); refreshPolygonLabel(layer);
    _logPoly?.(layer, 'Gesplitst');
    const zoneId = layer._props.zoneId || normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
    for (let k = 1; k < keep.length; k++) {
      const doc = { id: genId('poly'), label: _cleanLabel('Kopie van ' + name + (keep.length > 2 ? ' ' + k : '')), color: safeColor(layer._props.color, '#0aa879'),
        latlngs: toLL(keep[k]).map(p => ({ lat: Math.round(p.lat * 1e7) / 1e7, lng: Math.round(p.lng * 1e7) / 1e7 })), zoneId, coordUid: null, volunteerUids: [] };
      if (_isDemoAccount()) doc.demo = true;
      await savePolygonToCloud(doc); upsertPolygonFromCloud(doc);
    }
    _onPolygonsChanged(); applyFilters();
  } catch (e) { alert('Splitsen lukte niet (' + (e?.message || 'fout') + ').'); }
}

// ======================= Unified contextmenu =======================
function openUnifiedContextMenu(opts){
  if (_inShapeMode()) return; // Fix 322
  closeContextMenu();
  const el=document.createElement('div'); el.className='ctx-menu';
  let html='';
  if(opts.polygonLayer){
    const _mgr = getZoneManagerName(opts.polygonLayer._props?.zoneId);
    const _mgrTxt = _mgr ? ` <span style="font-size:11px;color:#64748b;font-weight:normal">(beheerder: ${escHtml(_mgr)})</span>` : ''; // Fix 302: naam escapen
    // Fix 381: naam van het deelgebied in de kop (ge-escaped)
    const _pLbl = String(opts.polygonLayer._props?.label || '').trim();
    const _pName = _pLbl ? ` · ${escHtml(_pLbl)}` : ' <span style="font-weight:normal;color:#94a3b8">(geen naam)</span>';
    // Fix 303: gekoppelde deelgebied-coördinator tonen
    const _cu = opts.polygonLayer._props?.coordUid;
    const _cName = _cu ? (_coordinators[_cu]?.name || 'geen coördinator meer') : null;
    const _vu = (opts.polygonLayer._props?.volunteerUids || []);
    const _isMyCoordPoly = _currentRole === 'coordinator' && _cu === auth.currentUser?.uid;
    const _volTxt = (canEdit() || _isMyCoordPoly)
      ? `<div style="font-size:12px;color:#475569;padding:0 8px 6px">👥 Vrijwilligers: ${_vu.length ? escHtml(_vu.map(u => _volunteers[u]?.name || '?').join(', ')) : '<em>geen</em>'}</div>` : '';
    const _coordTxt = `<div style="font-size:12px;color:#475569;padding:0 8px 6px">🧭 Coördinator: ${_cName ? escHtml(_cName) : '<em>niet gekoppeld</em>'}</div>${_volTxt}`;
    if(canEdit()){
      html += `<h4>Deelgebied${_pName}${_mgrTxt}</h4>${_coordTxt}
    <button data-act="poly_edit">✏️ Deelgebied bewerken</button>
    <hr/>`; // Fix 322: naam, kleur, koppelen, kopiëren en verwijderen zitten in de bewerk-balk
    } else {
      html += `<h4>Deelgebied${_pName}${_mgrTxt}</h4>${_coordTxt}<hr/>`; // Fix 352: vrijwilligers koppelen via Beheer › Gebruikers
    }
  }
  if(canWrite()){
    html += `<h4>Nieuwe melding</h4>
    <button data-act="mk" data-type="hoornaar">${TYPE_LABEL.hoornaar}</button>
    <button data-act="mk" data-type="nest">${TYPE_LABEL.nest}</button>
        <button data-act="mk" data-type="lokpot">${TYPE_LABEL.lokpot}</button>
    <button data-act="mk" data-type="val">${TYPE_LABEL.val}</button>`;
  }
  if(!html) return; // niets te tonen
  el.innerHTML=html;
  el.addEventListener('click', ev=>{
    const b=ev.target.closest('button'); if(!b) return; const act=b.dataset.act;
    closeContextMenu();
    setTimeout(()=>{
      if(act==='mk'){
        // Altijd props modal openen bij nieuw icoon — ook binnen polygoon
        openPropModal({
          type: b.dataset.type,
          init: { _latlng: opts.latlng },
          onSave:(vals)=>{
            const m = createMarkerWithPropsAt(opts.latlng, b.dataset.type, vals);
            persistMarker(m);
            _logAction(b.dataset.type, vals, m);
          }
        });
        return;
      }
      if(!opts.polygonLayer) return;
      if(act==='poly_label'){ const old=opts.polygonLayer._props?.label||''; const lbl=prompt('Naam deelgebied:', old); if(lbl===null) return; opts.polygonLayer._props.label=lbl; refreshPolygonLabel(opts.polygonLayer); persistPolygon(opts.polygonLayer); _logPoly(opts.polygonLayer, `Naam gewijzigd (was '${old}')`); }
      else if(act==='poly_color'){ openColorModal(opts.polygonLayer._props?.color||'#0aa879', col=>{ opts.polygonLayer._props.color=col; opts.polygonLayer.setStyle({ color: col, fillColor: col }); refreshPolygonLabel(opts.polygonLayer); persistPolygon(opts.polygonLayer); _logPoly(opts.polygonLayer, 'Kleur gewijzigd'); }); }
      else if(act==='poly_io'){ _openPolyIO(); } // Fix 378
      else if(act==='poly_merge'){ _openPolyMerge(opts.polygonLayer); } // Fix 379
      else if(act==='poly_edit'){
        const layer = opts.polygonLayer;
        if(_editingPoly === layer) _endPolyEdit(true); else _startPolyEdit(layer); // Fix 305
      }
      else if(act==='poly_copy'){ _copyPolygonToYear(opts.polygonLayer); }
      else if(act==='poly_coord'){ _linkCoordinator(opts.polygonLayer); }
      else if(act==='poly_delete'){ const id=opts.polygonLayer._props?.id; _logPoly(opts.polygonLayer, 'Verwijderd'); if(id){ deletePolygonFromCloud(id); } _removePolygonLayer(opts.polygonLayer); _onPolygonsChanged(); }
    },0);
  });
  document.body.appendChild(el); contextMenuEl=el; positionMenu(el, opts.x||0, opts.y||0);
  document.addEventListener('keydown', escClose); document.addEventListener('click', closeContextMenuOnce, true);
}
// ======================= Filters =======================
function getActiveFilters(){ 
  const idx = parseInt($('f_period_slider')?.value||'0', 10);
  const step = PERIOD_STEPS[idx] || PERIOD_STEPS[0];
  const isToday = step.days === 'today';
  const todayStr = new Date().toISOString().slice(0,10);
  return {
    hoornaar: !!$('f_type_hoornaar')?.checked,
    nest: !!$('f_type_nest')?.checked,
    nest_geruimd: !!$('f_type_nest_geruimd')?.checked,
    lokpot: !!$('f_type_lokpot')?.checked,
    val: !!$('f_type_val')?.checked,
    showGbif: _gbifVisible,  // Fix 309: per gebied ingesteld door gebiedsbeheerder/admin
    dateFrom: isToday ? todayStr : getDateFrom(step.days),
    dateOnlyToday: isToday,
    todayStr: todayStr
  };
}
function updatePeriodLabel(idx){
  const step = PERIOD_STEPS[idx] || PERIOD_STEPS[0];
  const lbl = $('f_period_label');
  if(lbl) lbl.textContent = step.label;
}

// Fix 232: zichtlijn (+cirkel) verbergen/tonen — bewust LOKAAL per toestel, niet gedeeld
// via Firestore. Dit is een persoonlijke "opruimen op mijn scherm"-optie, geen verwijdering
// en geen wijziging die andere vrijwilligers ook zouden zien.
const HIDDEN_LINES_KEY = 'hornetapp_hidden_lines';
let _hiddenLineIds = new Set();
try { _hiddenLineIds = new Set(JSON.parse(localStorage.getItem(HIDDEN_LINES_KEY) || '[]')); } catch {}
function _saveHiddenLineIds(){
  try { localStorage.setItem(HIDDEN_LINES_KEY, JSON.stringify([..._hiddenLineIds])); } catch {}
}
function _toggleLineVisibility(line){
  const id = line._meta?.id; if(!id) return;
  if(_hiddenLineIds.has(id)) _hiddenLineIds.delete(id); else _hiddenLineIds.add(id);
  _saveHiddenLineIds();
  applyFilters();
  _renderHiddenLinesPanel();
}
function _renderHiddenLinesPanel(){
  const section = document.getElementById('hidden-lines-section');
  const list = document.getElementById('hidden-lines-list');
  if(!section || !list) return;
  const hiddenLines = allLines.filter(l => _hiddenLineIds.has(l._meta?.id));
  if(!hiddenLines.length){ section.style.display = 'none'; list.innerHTML = ''; return; }
  section.style.display = 'block';
  list.innerHTML = '';
  hiddenLines.forEach(line => {
    const m = line._meta || {};
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:5px 7px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px';
    row.innerHTML = `<span style="width:10px;height:10px;border-radius:50%;background:${safeColor(m.color)};flex:0 0 auto"></span>
      <span style="flex:1;font-size:12px;color:#334155;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(m.distance||0)} m${m.note ? ' — ' + escHtml(m.note) : ''}</span>
      <button style="flex:0 0 auto;padding:3px 8px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#0aa879;font-size:11px;cursor:pointer">👁️ Tonen</button>`;
    row.querySelector('button').addEventListener('click', () => _toggleLineVisibility(line));
    list.appendChild(row);
  });
}

// Fix 233: opsporingsmodus — met 1 klik alleen zichtlijnen (+cirkels) tonen, alle
// iconen verbergen.
// Fix 255: bewust NIET meer persisteren tussen sessies — anders kan opsporingsmodus
// 'AAN' blijven staan (uit localStorage) terwijl de filter-vinkjes zelf gewoon terug naar
// hun standaardstand (alles aan) herladen, en die twee lopen dan niet meer synchroon.
// Start dus altijd op UIT; alleen actief als je 'm deze sessie zelf aanzet.
const TRACKING_MODE_BACKUP_KEY = 'hornetapp_tracking_mode_backup';
let _trackingMode = false;
// Fix 252: opsporingsmodus is een "groepsfilter" — zet bij aanzetten alle andere filters
// expliciet uit en 'zichtlijnen tonen' aan, en herstelt bij uitzetten de vorige stand.
// Zo blijven de vinkjes in het filtermenu altijd de waarheid weerspiegelen, i.p.v. dat
// opsporingsmodus er als onzichtbare overrule los bovenop zit.
const TRACKING_MODE_IDS = ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot','f_type_val','f_show_polygons'];
function _setTrackingMode(on){
  _trackingMode = !!on;
  if(_trackingMode){
    // Huidige stand bewaren, dan alles uit behalve zichtlijnen
    const backup = {};
    TRACKING_MODE_IDS.forEach(id => { const el=$(id); backup[id] = el ? el.checked : true; });
    localStorage.setItem(TRACKING_MODE_BACKUP_KEY, JSON.stringify(backup));
    TRACKING_MODE_IDS.forEach(id => { const el=$(id); if(el) el.checked=false; });
    const linesEl=$('f_show_lines'); if(linesEl) linesEl.checked=true;
  } else {
    // Vorige stand herstellen
    try {
      const backup = JSON.parse(localStorage.getItem(TRACKING_MODE_BACKUP_KEY) || '{}');
      TRACKING_MODE_IDS.forEach(id => { const el=$(id); if(el && id in backup) el.checked = backup[id]; });
    } catch {}
    try { localStorage.removeItem(TRACKING_MODE_BACKUP_KEY); } catch {} // Fix 331
  }
  _syncFilterModalFromState(); // filtermenu-vinkjes meteen bijwerken als dat open/aangemaakt is
  applyFilters();
  refreshZoomVisibility(); // herstelt polygon-labels correct op basis van huidig zoomniveau
  _updateTrackingModeButton();
  _updateFilterBadge();
  _updateSimpleModeButtonVisibility();
  _updateSearchCircleGroupVisibility();
}
// Fix 266/267: 'Eenvoudige modus'-knoppen verbergen tijdens opsporing (opsporingsmodus of
// opsporing-bij-één-potje) — geen afleiding tijdens het actief zoeken naar een nest. Twee
// aparte elementen: de knop in de zijbalk, én het losse drijvende FAB-knopje.
function _updateSimpleModeButtonVisibility(){
  const btn = document.getElementById('btn-simple-mode');
  if(btn) btn.style.display = (_trackingMode || _potFocusId) ? 'none' : 'flex';
  _swUpdateFab?.();
}
// Kopieert de echte filter-status (f_...) naar de zichtbare vinkjes in het filtermenu,
// zodat handmatige wijzigingen door opsporingsmodus (of resets) meteen zichtbaar zijn.
function _syncFilterModalFromState(){
  const modal = document.getElementById('filter-modal');
  if(!modal) return;
  [['f_type_hoornaar','fm_hoornaar'],['f_type_nest','fm_nest'],['f_type_nest_geruimd','fm_nest_geruimd'],
   ['f_type_lokpot','fm_lokpot'],['f_type_val','fm_val'],
   ['f_show_lines','fm_show_lines'],['f_show_polygons','fm_show_polygons']].forEach(([src,dst])=>{
    const srcEl=$(src); const dstEl=modal.querySelector('#'+dst);
    if(srcEl && dstEl) dstEl.checked = srcEl.checked;
  });
}
function _updateTrackingModeButton(){
  const btn = document.getElementById('fm_tracking_mode_btn');
  if(!btn) return; // filtermenu nog niet geopend geweest — komt goed bij openFilterModal()
  btn.style.background = _trackingMode ? '#0aa879' : '#f8fafc';
  btn.style.color = _trackingMode ? '#fff' : '#475569';
  btn.style.borderColor = _trackingMode ? '#0aa879' : '#e2e8f0';
  btn.querySelector('span:last-child').textContent = _trackingMode ? 'Opsporingsmodus AAN' : 'Opsporingsmodus (alleen zichtlijnen)';
}

// Fix 233: dikte van zichtlijnen instelbaar (0.5-1.5), lokaal per toestel.
const LINE_WEIGHT_KEY = 'hornetapp_line_weight';
function _getLineWeight(){
  const v = parseFloat(localStorage.getItem(LINE_WEIGHT_KEY));
  return (!isNaN(v) && v >= 0.5 && v <= 1.5) ? v : 1.0;
}
function _setLineWeight(v){
  v = Math.min(1.5, Math.max(0.5, parseFloat(v) || 1.0));
  localStorage.setItem(LINE_WEIGHT_KEY, String(v));
  allLines.forEach(l => { l.setStyle({ weight: v }); _syncLineStartBall(l); });
}

// Fix 243: transparantie van de sectoren/bogen instelbaar (0.1-0.8), lokaal per toestel.
const SECTOR_OPACITY_KEY = 'hornetapp_sector_opacity';
function _getSectorOpacity(){
  const v = parseFloat(localStorage.getItem(SECTOR_OPACITY_KEY));
  return (!isNaN(v) && v >= 0.1 && v <= 0.8) ? v : 0.25;
}
function _setSectorOpacity(v){
  v = Math.min(0.8, Math.max(0.1, parseFloat(v) || 0.25));
  localStorage.setItem(SECTOR_OPACITY_KEY, String(v));
  refreshZoomVisibility(); // herberekent fillOpacity per sector, met respect voor de schaal-zichtbaarheid
}

// Fix 264: 'Opsporing starten hier' — focus op één specifiek lokpotje. Verbergt alles
// behalve dat ene potje, zijn eigen zichtlijnen, én zichtlijnen van ANDERE potjes die
// er dichtbij komen, kruisen, of waarvan de boog overlapt (fix 273 — dit helpt allemaal
// de locatie van het nest te duiden, niet alleen exacte kruisingen).
let _potFocusId = null;
const POT_FOCUS_MAX_DISTANCE_M = 100; // Fix 273: ook lijnen die tot op deze afstand passeren meenemen
function _ccw(A,B,C){ return (C.lng-A.lng)*(B.lat-A.lat) - (B.lng-A.lng)*(C.lat-A.lat); }
function _segmentsIntersect(A,B,C,D){
  const d1=_ccw(A,C,D), d2=_ccw(B,C,D), d3=_ccw(A,B,C), d4=_ccw(A,B,D);
  return ((d1>0)!==(d2>0)) && ((d3>0)!==(d4>0));
}
// Fix 273: dichtstbijzijnde punt op lijnstuk a-b bij punt p (platte benadering — prima
// nauwkeurig genoeg over de korte afstanden waarop zichtlijnen typisch getekend worden).
function _closestPointOnSegment(p, a, b){
  const dx = b.lng - a.lng, dy = b.lat - a.lat;
  const lenSq = dx*dx + dy*dy;
  if(lenSq === 0) return a;
  let t = ((p.lng-a.lng)*dx + (p.lat-a.lat)*dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return { lat: a.lat + t*dy, lng: a.lng + t*dx };
}
function _distMeters(p1, p2){ return L.latLng(p1.lat,p1.lng).distanceTo(L.latLng(p2.lat,p2.lng)); }
// Kortste afstand (in meters) tussen twee lijnstukken — 0 als ze elkaar kruisen.
function _segmentDistanceMeters(a,b,c,d){
  if(_segmentsIntersect(a,b,c,d)) return 0;
  return Math.min(
    _distMeters(a, _closestPointOnSegment(a,c,d)),
    _distMeters(b, _closestPointOnSegment(b,c,d)),
    _distMeters(c, _closestPointOnSegment(c,a,b)),
    _distMeters(d, _closestPointOnSegment(d,a,b))
  );
}
// Fix 273: hebben twee sectoren (bogen) geometrisch overlap? Getest via alle randen van
// de ene sector tegen alle randen van de andere — vangt vrijwel alle praktijkgevallen,
// op de zeldzame uitzondering na dat de ene sector volledig binnen de andere zit zonder
// enige randkruising (in de praktijk niet relevant bij vergelijkbaar-grote bogen).
function _sectorsOverlap(sectorA, sectorB){
  const ringA = sectorA.getLatLngs()[0]; const ringB = sectorB.getLatLngs()[0];
  if(!ringA || !ringB) return false;
  for(let i=0;i<ringA.length;i++){
    const a1=ringA[i], a2=ringA[(i+1)%ringA.length];
    for(let j=0;j<ringB.length;j++){
      const b1=ringB[j], b2=ringB[(j+1)%ringB.length];
      if(_segmentsIntersect(a1,a2,b1,b2)) return true;
    }
  }
  return false;
}
// Geeft de set met line-id's terug die bij het focus-potje horen, óf een van diens eigen
// zichtlijnen kruisen/tot op 100m passeren, óf waarvan de boog overlap heeft met een
// boog van het focus-potje.
function _computePotFocusLineIds(potIds){
  const ids = new Set();
  const potSet = new Set(Array.isArray(potIds) ? potIds : [potIds]); // Fix 329: alle potten van de actie
  const focusLines = allLines.filter(l => potSet.has(l._meta?.potId));
  focusLines.forEach(l => { if(l._meta?.id) ids.add(l._meta.id); });
  const focusSegs = focusLines.map(l => l.getLatLngs()).filter(ll => ll.length>=2).map(ll => [ll[0], ll[ll.length-1]]);
  const focusSectors = focusLines.map(l => l._sector).filter(Boolean);
  allLines.forEach(l => {
    const lid = l._meta?.id;
    if(!lid || ids.has(lid)) return; // al meegenomen (of geen id)
    const ll = l.getLatLngs(); if(ll.length<2) return;
    const c = ll[0], d = ll[ll.length-1];
    let include = false;
    for(const [a,b] of focusSegs){
      if(_segmentDistanceMeters(a,b,c,d) <= POT_FOCUS_MAX_DISTANCE_M){ include = true; break; }
    }
    if(!include && l._sector){
      for(const fs of focusSectors){
        if(_sectorsOverlap(fs, l._sector)){ include = true; break; }
      }
    }
    if(include) ids.add(lid);
  });
  return ids;
}
function _setPotFocus(potId){
  _potFocusId = potId;
  _actieId = potId ? _startOrJoinActie(potId) : null; // Fix 329
  document.getElementById('actie-sheet')?.remove();
  setTimeout(refreshAllMarkerIcons, 0); // Fix 333: ster op de startpot aan/uit
  applyFilters();
  refreshZoomVisibility();
  _updatePotFocusBanner();
  _updateSimpleModeButtonVisibility();
  _updateSearchCircleGroupVisibility();
}
function _updatePotFocusBanner(){
  let banner = document.getElementById('pot-focus-banner');
  if(!_potFocusId){
    banner?.remove();
    return;
  }
  if(!banner){
    banner = document.createElement('div');
    banner.id = 'pot-focus-banner';
    banner.style.cssText = 'position:fixed;top:calc(64px + env(safe-area-inset-top,0px));left:50%;transform:translateX(-50%);z-index:900;'
      + 'background:#0aa879;color:#fff;padding:8px 10px;border-radius:14px;font-size:13px;font-weight:600;width:max-content;max-width:94vw;'
      + 'display:flex;flex-direction:column;align-items:center;gap:6px;box-shadow:0 3px 10px rgba(0,0,0,.25)';
    document.body.appendChild(banner);
  }
  // Fix 329: datum/tijd van de actie, aantal potten, en knoppen Potten / Afronden / Stoppen
  const a = _curActie(), n = _actiePotIds().length;
  const t = document.createElement('span');
  t.textContent = '🎯 Opsporing gestart' + (a?.startedAt ? ' ' + _fmtActieTime(a.startedAt) : '') + ' · ' + n + (n === 1 ? ' pot' : ' potten');
  const mk = (label, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.style.cssText = 'border:none;background:rgba(255,255,255,.25);color:#fff;border-radius:999px;padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer';
    b.addEventListener('click', fn); return b;
  };
  const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:center';
  row.append(mk('＋ Potten', _openActiePotsModal));
  if(canWrite()) row.appendChild(mk('🐝 Lijnen' + ((a?.lineIds || []).length ? ' (' + a.lineIds.length + ')' : ''), () => _openNewActieModal(a?.potIds?.[0], a))); // Fix 369
  if(canWrite()) row.appendChild(mk('Afronden', _openActieCloseModal));
  row.appendChild(mk('Stoppen', () => _setPotFocus(null)));
  banner.replaceChildren(t, row);
}

// Fix 272: gedeeld door applyFilters() en refreshZoomVisibility() — voorheen had
// refreshZoomVisibility() zijn eigen, oudere balletje-logica die geen rekening hield met
// icoon-zichtbaarheid (fix 271), waardoor het balletje bij elke zoom-actie weer boven op
// een zichtbaar potje-icoon kon verschijnen.
function _computeVisiblePotIds(){
  const ids = new Set();
  allMarkers.forEach(m=>{ const meta=m._meta||{}; if(meta.type==='lokpot' && markersGroup.hasLayer(m)) ids.add(meta.potId); });
  return ids;
}

// Fix 333/334: lokpotten binnen 500 m van de startpot van de opsporing worden licht getoond
const ACTIE_NEAR_M = 500;
let _nearActieIds = new Set();
function _computeNearActieIds(){
  const ids = new Set();
  if(!_potFocusId) return ids;
  const inIds = _actiePotIds();
  const pots = allMarkers.filter(m => m._meta?.type==='lokpot' && m._meta.potId);
  // Fix 334: alleen gemeten vanaf de startpot (de eerste pot van de actie)
  const centers = pots.filter(m => m._meta.potId === inIds[0]).map(m => m.getLatLng());
  pots.forEach(m => {
    if(inIds.includes(m._meta.potId)) return;
    const ll = m.getLatLng();
    if(centers.some(c => c.distanceTo(ll) <= ACTIE_NEAR_M)) ids.add(m._meta.potId);
  });
  return ids;
}
function applyFilters(){
  const f=getActiveFilters();
  _nearActieIds = _computeNearActieIds(); // Fix 333
  allMarkers.forEach(m=>{
    const meta=m._meta||{};
    let show;
    if(meta.type==='vpin' || meta.type==='vlag'){
      // Fix 274/275: vrijwilliger-pin en signaal-vlaggetje zijn een uitzondering — die
      // zijn juist ALLEEN zichtbaar tijdens opsporingsmodus/potfocus, omgekeerd aan alle
      // andere iconen.
      show = _inActie(meta); // Fix 329: alleen de signalen van de lopende opsporingsactie
    } else {
      show=!!f[meta.type];
      // Fix 252: geen losse _trackingMode-overrule meer nodig — opsporingsmodus zet de
      // f_type_*-vinkjes zelf al uit, dus f[meta.type] is hierboven al correct false.
      // Fix 264: potfocus overrulet alles — alleen het gefocuste potje zelf blijft zichtbaar.
      // Fix 266: ook het gefocuste potje-icoon zelf verbergen — de startballetjes van de
      // zichtlijnen (die op dezelfde plek staan) zijn genoeg als visuele referentie.
      // Fix 332: alleen de lokpotten van de lopende opsporing blijven zichtbaar (was: niets),
      // zodat je ziet welke potten bij de actie horen — ook als ze nog geen zichtlijnen hebben.
      if(_potFocusId){ show = meta.type==='lokpot' && (_actiePotIds().includes(meta.potId) || _nearActieIds.has(meta.potId)); }
    }
    // GBIF filter: verberg GBIF markers tenzij showGbif aan staat
    if(show && meta.source==='GBIF' && !f.showGbif) show=false;
    if(f.dateOnlyToday){
      // Vandaag: alleen iconen waarvan datum === vandaag
      if(!meta.date || meta.date !== f.todayStr) show=false;
    } else if(f.dateFrom && meta.date){ 
      if(meta.date < f.dateFrom) show=false; 
    }
    if(show) markersGroup.addLayer(m); else markersGroup.removeLayer(m);
    if(meta.type==='lokpot'){ const op = (_potFocusId && _nearActieIds.has(meta.potId)) ? 0.5 : 1; if(m.options.opacity !== op) m.setOpacity(op); } // Fix 333
  });
  const visiblePotIds=_computeVisiblePotIds();
  // Polygoon omtrek-only + Fix 251: aparte 'polygonen tonen'-filter
  const outlineOnly = !!$('f_poly_outline')?.checked;
  const showPolygonsFilter = !!$('f_show_polygons')?.checked;
  polygonsGroup.getLayers().forEach(layer => {
    const col = layer._props?.color || '#0aa879';
    if(!showPolygonsFilter || _potFocusId){
      // Fix 252/264: opsporingsmodus of potfocus zet polygonen uit.
      layer.setStyle({ opacity: 0, fillOpacity: 0 });
      if(layer._labelTooltip){ const le = layer._labelTooltip.getElement?.(); if(le) le.style.visibility = 'hidden'; }
      // Fix 268: onzichtbaar maken via opacity verandert niks aan de interactiviteit — de
      // polygoon bleef gewoon reageren op klikken/lang-indrukken (en riep zelfs
      // stopPropagation() aan), waardoor je bij een 'verborgen' polygoon nog steeds het
      // polygoon-contextmenu kreeg i.p.v. het kaart-contextmenu (met de vlaggetjes) eronder.
      layer.options.interactive = false;
      const layerEl = layer.getElement?.();
      if(layerEl) layerEl.style.pointerEvents = 'none';
    } else {
      layer.setStyle(outlineOnly
        ? { opacity: 1, fillOpacity: 0, weight: 3, color: col }
        : { opacity: 1, fillColor: col, fillOpacity: 0.2, weight: 2, color: col }); // Fix 324
      layer.options.interactive = true;
      const layerEl = layer.getElement?.();
      if(layerEl) layerEl.style.pointerEvents = '';
      // Label-zichtbaarheid bij het weer aanzetten bewust niet forceren — dat blijft aan
      // refreshZoomVisibility() (zoomniveau-afhankelijk), om dubbele/conflicterende logica
      // te voorkomen. Wordt vanzelf bijgewerkt zodra dat opnieuw draait (bv. na zoomend).
    }
  });

  // Fix 251/252: aparte 'zichtlijnen tonen'-filter. Zichtlijnen zijn normaliter gekoppeld
  // aan de zichtbaarheid van hun eigen lokpot-icoon (visiblePotIds) — logisch bij normaal
  // filteren (bv. op datum), maar in opsporingsmodus is het lokpot-icoon zelf juist bewust
  // verborgen (via f_type_lokpot=false) terwijl de zichtlijn wél zichtbaar moet blijven.
  // Vandaar deze ene, welbewuste uitzondering: bij opsporingsmodus telt de potje-koppeling niet mee.
  const showLinesFilter = !!$('f_show_lines')?.checked;
  // Fix 264: bij actieve potfocus, vooraf berekenen welke lijnen getoond mogen worden
  // (eigen lijnen van het gefocuste potje + lijnen van andere potjes die er een kruisen).
  // Fix 369: zijn er zichtlijnen gekozen bij de actie, dan alleen die tonen
  const _ca = _potFocusId ? _curActie() : null;
  const _chosen = (_ca?.lineIds || []).filter(id => allLines.some(l => l._meta?.id === id));
  const potFocusLineIds = _potFocusId ? (_chosen.length ? new Set(_chosen) : _computePotFocusLineIds(_actiePotIds())) : null;
  allLines.forEach(line=>{
    const meta=line._meta||{};
    let should = (_trackingMode ? showLinesFilter : (showLinesFilter && visiblePotIds.has(meta.potId))) && !_hiddenLineIds.has(meta.id);
    if(potFocusLineIds){ should = potFocusLineIds.has(meta.id) && !_hiddenLineIds.has(meta.id); }
    // Lijn zelf
    const onMap = linesGroup.hasLayer(line);
    if(should && !onMap) linesGroup.addLayer(line);
    if(!should && onMap) linesGroup.removeLayer(line);
    // Handle
    if(line._handle){
      const inH = handlesGroup.hasLayer(line._handle);
      if(should && !inH) handlesGroup.addLayer(line._handle);
      if(!should && inH) handlesGroup.removeLayer(line._handle);
    }
    // Startballetje — Fix 271: mag alleen zichtbaar zijn als het bijbehorende potje-icoon
    // zelf NIET zichtbaar is (bv. gefilterd weg, of verborgen tijdens opsporingsmodus/
    // potfocus). Zo staan balletje en icoon nooit tegelijk op de kaart, dus is er ook
    // nooit een stapelingsconflict mogelijk bij het aanklikken — veel robuuster dan
    // proberen de exacte z-index/pointer-events precies goed te krijgen (fix 253-270).
    if(line._startBall){
      const potIconVisible = visiblePotIds.has(meta.potId);
      const wantBall = should && !potIconVisible && _currentScaleMeters() < LINES_MAX_SCALE_M;
      const inB = linesGroup.hasLayer(line._startBall);
      if(wantBall && !inB) linesGroup.addLayer(line._startBall);
      if(!wantBall && inB) linesGroup.removeLayer(line._startBall);
    }
    // Sector
    if(line._sector){
      const inS = circlesGroup.hasLayer(line._sector);
      if(should && !inS) circlesGroup.addLayer(line._sector);
      if(!should && inS) circlesGroup.removeLayer(line._sector);
    }
    // Afstandslabel
    if(line._distLabel){
      const showDist = should && _currentScaleMeters() < LINES_MAX_SCALE_M;
      const onMapL = map.hasLayer(line._distLabel);
      if(showDist && !onMapL) line._distLabel.addTo(map);
      if(!showDist && onMapL) map.removeLayer(line._distLabel);
    }
  });
  _renderHiddenLinesPanel();
  _saveFilterState(); // Fix 256: filterstand onthouden voor de volgende sessie
  try { _updateZenderFlyers(); } catch {} // Fix 336
}

// Fix 256: laatst ingestelde filters onthouden tussen sessies (lokaal per toestel).
const FILTER_STATE_KEY = 'hornetapp_filter_state';
const FILTER_STATE_IDS = ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot',
  'f_type_val','f_show_lines','f_show_polygons','f_poly_outline'];
function _saveFilterState(){
  // Fix 331: niet opslaan zolang de opsporingsmodus aan staat — die zet tijdelijk alle
  // iconen uit. Werd dat opgeslagen, dan bleven na herstarten alle meldingen verborgen.
  if(_trackingMode) return;
  try {
    const state = {};
    FILTER_STATE_IDS.forEach(id => { const el=$(id); if(el) state[id]=el.checked; });
    state.f_period_slider = $('f_period_slider')?.value ?? '0';
    localStorage.setItem(FILTER_STATE_KEY, JSON.stringify(state));
  } catch {}
}
function _restoreFilterState(){
  try {
    const raw = localStorage.getItem(FILTER_STATE_KEY);
    if(!raw) return;
    const state = JSON.parse(raw);
    FILTER_STATE_IDS.forEach(id => { const el=$(id); if(el && id in state) el.checked = !!state[id]; });
    // Fix 331: stond de opsporingsmodus aan toen de app werd afgesloten (of bijgewerkt), dan
    // de stand van vóór de opsporingsmodus terugzetten — de opsporingsmodus zelf start altijd uit.
    const backupRaw = localStorage.getItem(TRACKING_MODE_BACKUP_KEY);
    if(backupRaw){
      const backup = JSON.parse(backupRaw) || {};
      TRACKING_MODE_IDS.forEach(id => { const el=$(id); if(el && id in backup) el.checked = !!backup[id]; });
      localStorage.removeItem(TRACKING_MODE_BACKUP_KEY);
    }
    const slider = $('f_period_slider');
    if(slider && state.f_period_slider != null){
      slider.value = state.f_period_slider;
      updatePeriodLabel(+state.f_period_slider);
    }
  } catch {}
}
// ======================= Cloud → kaart (realtime) =======================
function upsertMarkerFromCloud(doc){
  let m = allMarkers.find(x=>x._meta?.id===doc.id);
  if(!m){
    // Fix 276: vrijwilliger-pin (vpin) is bewust direct sleepbaar ('als schaakstukken') —
    // gold tot nu toe alleen voor de maker zelf (via placeMarkerAt), niet voor andere
    // vrijwilligers die de pin via synchronisatie binnenkrijgen (dit codepad).
    m = L.marker([doc.lat, doc.lng], { draggable: doc.type==='vpin' });
    m._meta = {
      id: doc.id, type: doc.type, potId: doc.potId||null,
      date: doc.date||null, by: doc.by||null,
      aantal: doc.aantal!=null ? doc.aantal : null,
      note: doc.note||'',
      nesttype: doc.nesttype||null,
      ruimer: doc.ruimer||null, methode: doc.methode||null, succes: doc.succes||null,
      ruimDate: doc.ruimDate||null, ruimBy: doc.ruimBy||null, // Fix 353
      valtype: doc.valtype||null, koninginnen: doc.koninginnen!=null ? doc.koninginnen : null,
      catchLog: Array.isArray(doc.catchLog) ? doc.catchLog : [], // Fix 340
      photoUrl: doc.photoUrl||null, photoPath: doc.photoPath||null,
      nummer: doc.nummer!=null ? doc.nummer : null,
      colorKey: doc.colorKey||null,
      actieId: doc.actieId||null, // Fix 329
      demo: doc.demo === true,
      // Bron metadata
      source: doc.source||null, externalId: doc.externalId||null,
      gbifKey: doc.gbifKey||null, gbifDataset: doc.gbifDataset||null,
      gbifLocality: doc.gbifLocality||null, gbifBehavior: doc.gbifBehavior||null,
      gbifLifestage: doc.gbifLifestage||null, gbifSex: doc.gbifSex||null,
      gbifBasis: doc.gbifBasis||null, gbifIssues: doc.gbifIssues||null,
      gbifUrl: doc.gbifUrl||null, gbifCoordPrec: doc.gbifCoordPrec||null,
      gbifCoordUncertainty: doc.gbifCoordUncertainty||null,
      gbifCoordJittered: doc.gbifCoordJittered||false,
      gbifCountry: doc.gbifCountry||null,
      // waarneming.nl CSV
      validationStatus: doc.validationStatus||null, permalink: doc.permalink||null,
      location: doc.location||null,
      createdBy: doc.createdBy||null, createdAt: doc.createdAt||null, // Fix 300
      hasLines: doc.hasLines===true, // Fix 301
      activityAt: doc.activityAt||null, activityBy: doc.activityBy||null, // Fix 318
      reliable: doc.reliable===true, reliableAt: doc.reliableAt||null, reliableBy: doc.reliableBy||null,
    };
    m.setIcon(getIconForMarker(m._meta));
    m.on('contextmenu',e=>{ e.originalEvent?.preventDefault(); e.originalEvent?.stopPropagation(); if(shouldDebounce()) return; openMarkerContextMenu(m, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0); });
    // Mobiel: long-press opent contextmenu (preventDefault stopt browser download-dialoog)
    let _mLp = null;
    m.on('touchstart', e=>{ e.originalEvent?.preventDefault(); const t=e.originalEvent?.touches?.[0]; _mLp=setTimeout(()=>{ if(shouldDebounce())return; openMarkerContextMenu(m, t?.clientX||0, t?.clientY||0); },600); },{passive:false});
    m.on('touchend touchmove', ()=>clearTimeout(_mLp));
    if(canWrite()){
      m.on('drag', () => {
        if(m._meta?.type === 'lokpot' && m._meta?.potId) {
          movePotLines(m._meta.potId, m.getLatLng());
        }
      });
      m.on('dragend', () => {
        persistMarker(m);
        if(m._meta?.type === 'lokpot' && m._meta?.potId) {
          const newLL = m.getLatLng();
          allLines.forEach(l => {
            if(l._meta?.potId === m._meta.potId) {
              l._meta.pot = { lat: newLL.lat, lng: newLL.lng, id: m._meta.potId };
              persistLine(l);
            }
          });
        }
      });
    }
    allMarkers.push(m); markersGroup.addLayer(m); attachMarkerPopup(m);
  } else {
    m.setLatLng([doc.lat, doc.lng]);
    m._meta.type = doc.type;
    m._meta.potId = doc.potId||null;
    m._meta.date = doc.date||null;
    m._meta.by = doc.by||null;
    m._meta.aantal = (doc.aantal!=null ? doc.aantal : null);
    m._meta.note = doc.note||'';
    m._meta.nesttype = doc.nesttype||null;
    m._meta.ruimer = doc.ruimer||null;
    m._meta.methode = doc.methode||null;
    m._meta.succes = doc.succes||null;
    m._meta.ruimDate = doc.ruimDate||null; m._meta.ruimBy = doc.ruimBy||null; // Fix 353
    m._meta.valtype = doc.valtype||null;
    m._meta.koninginnen = doc.koninginnen!=null ? doc.koninginnen : null;
    m._meta.catchLog = Array.isArray(doc.catchLog) ? doc.catchLog : []; // Fix 340
    m._meta.photoUrl = doc.photoUrl||null;
    m._meta.photoPath = doc.photoPath||null;
    m._meta.nummer = doc.nummer!=null ? doc.nummer : null;
    m._meta.colorKey = doc.colorKey||null;
    m._meta.actieId = doc.actieId||null; // Fix 329
    m._meta.demo = doc.demo === true;
    m._meta.source = doc.source||null;
    m._meta.externalId = doc.externalId||null;
    m._meta.gbifKey = doc.gbifKey||null;
    m._meta.gbifDataset = doc.gbifDataset||null;
    m._meta.gbifLocality = doc.gbifLocality||null;
    m._meta.gbifBehavior = doc.gbifBehavior||null;
    m._meta.gbifLifestage = doc.gbifLifestage||null;
    m._meta.gbifSex = doc.gbifSex||null;
    m._meta.gbifBasis = doc.gbifBasis||null;
    m._meta.gbifIssues = doc.gbifIssues||null;
    m._meta.gbifUrl = doc.gbifUrl||null;
    m._meta.gbifCoordPrec = doc.gbifCoordPrec||null;
    m._meta.gbifCoordUncertainty = doc.gbifCoordUncertainty||null;
    m._meta.gbifCoordJittered = doc.gbifCoordJittered||false;
    m._meta.gbifCountry = doc.gbifCountry||null;
    m._meta.validationStatus = doc.validationStatus||null;
    m._meta.permalink = doc.permalink||null;
    m._meta.location = doc.location||null;
    m._meta.createdBy = doc.createdBy||null; m._meta.createdAt = doc.createdAt||null; // Fix 300
    m._meta.hasLines = doc.hasLines===true; // Fix 301
    m._meta.activityAt = doc.activityAt||null; m._meta.activityBy = doc.activityBy||null; // Fix 318
    m._meta.reliable = doc.reliable===true; m._meta.reliableAt = doc.reliableAt||null; m._meta.reliableBy = doc.reliableBy||null;
    m.setIcon(getIconForMarker(m._meta));
  }
  if(Number.isFinite(doc.lat) && Number.isFinite(doc.lng)) m._savedLL = L.latLng(doc.lat, doc.lng); // Fix 304: laatst opgeslagen plek
  attachMarkerPopup(m);
  applyFilters();
}
function deleteMarkerFromCloudLocal(id){
  const m = allMarkers.find(x=>x._meta?.id===id);
  if(m){ deleteMarkerAndAssociations(m, true); } // Fix 300: remote verwijdering
}
function upsertLineFromCloud(doc){
  let l = allLines.find(x=>x._meta?.id===doc.id);
  const latlngs = (doc.latlngs||[]).map(p=>L.latLng(p.lat,p.lng));
  if(!l){
    l = L.polyline(latlngs,{color:(doc.color||'#ffcc00'),weight:_getLineWeight()}).addTo(linesGroup);
    l._meta = { ...doc };
    registerLine(l);
    // Fix 297: de sector (boog) kan eerder binnenkomen dan de lijn. Koppel hem dan alsnog,
    // anders veranderde bij een kleurwijziging alleen de lijn en bleef de boog de oude kleur.
    const _orphan = allSectors.filter(s => s._meta?.flightId === doc.id).pop();
    if(_orphan && !_orphan._line){ _orphan.off('contextmenu'); _orphan._line = l; l._sector = _orphan; }
    _syncLineStartBall(l); linesGroup.addLayer(l._startBall);
    _syncStartBall(l);
    const _ll = l.getLatLngs(); const _endPt = _ll[_ll.length-1];
    l._distLabel = L.tooltip({permanent:true,direction:'right',offset:[8,0],className:'line-label'})
      .setContent(_lineLabelText(l._meta)) // Fix 339
      .setLatLng(_endPt)
      .addTo(map);
    attachSightLineInteractivity(l);
  } else {
    l.setLatLngs(latlngs);
    Object.assign(l._meta, doc); // Fix 367: zelfde object houden, zodat een open kaartje de nieuwste gegevens ziet
    // Fix 296: kleurwijziging (van dit of een ander toestel) ook op de lijn zelf toepassen —
    // voorheen veranderden alleen balletje en boog mee en bleef de lijn de oude kleur houden.
    if(doc.color && l.options.color !== doc.color) l.setStyle({ color: doc.color });
    if(l._distLabel){ const _ull=l.getLatLngs(); l._distLabel.setContent(_lineLabelText(l._meta)).setLatLng(_ull[_ull.length-1]); } // Fix 339
    _syncLineStartBall(l);
  }
  applyFilters();
  _schedulePotIconRefresh(); // Fix 339: icoontje van de pot hangt af van zijn zichtlijnen
}
function deleteLineFromCloudLocal(id){
  const l = allLines.find(x=>x._meta?.id===id);
  if(l) deleteSightLine(l,false,true); // Fix 300: remote verwijdering
}
function upsertSectorFromCloud(doc){
  // Valideer sector data — sla corrupte sectoren over
  if (!doc.pot?.lat || !doc.pot?.lng) return;
  if (!doc.rOuter || doc.rOuter <= 0 || doc.rOuter > 5000) return;
  if (doc.rInner == null || doc.rInner < 0) return;
  if (doc.bearing == null) return;

  const line = allLines.find(l=>l._meta?.id===doc.flightId);
  if(line && line._sector){ circlesGroup.removeLayer(line._sector); }
  // Fix 297: ook een eerdere versie van déze sector weghalen als hij (nog) niet aan een lijn
  // gekoppeld was — anders bleef de oude boog op de kaart staan onder de nieuwe.
  allSectors.filter(s => s._meta?.id === doc.id).forEach(s => circlesGroup.removeLayer(s));
  allSectors = allSectors.filter(s => s._meta?.id !== doc.id);
  const sector = createSectorLayer({
    id: doc.id, pot: doc.pot, distance: doc.distance, color: doc.color, bearing: doc.bearing,
    rInner: doc.rInner, rOuter: doc.rOuter, angleLeft: 30, angleRight: 30, steps: doc.steps||36, flightId: doc.flightId
  }).addTo(circlesGroup);
  sector._meta.demo = doc.demo === true;
  registerSector(sector);
  if(line){ line._sector = sector; sector._line = line; }
  else {
    // Wees sector zonder lijn — voeg verwijder contextmenu toe
    sector.on('contextmenu', (e) => {
      e.originalEvent?.preventDefault();
      const el = document.createElement('div'); el.className='ctx-menu';
      el.innerHTML=`<h4>Sector</h4><button data-act="del">🗑️ Verwijderen</button>`;
      el.addEventListener('click', ev => {
        if(ev.target.closest('[data-act="del"]')){
          circlesGroup.removeLayer(sector);
          allSectors = allSectors.filter(s=>s!==sector);
          deleteSectorFromCloud(doc.id);
          closeContextMenu();
        }
      });
      document.body.appendChild(el); contextMenuEl=el;
      positionMenu(el, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
      document.addEventListener('click', closeContextMenuOnce, true);
    });
  }
  applyFilters();
}
function deleteSectorFromCloudLocal(id){
  const s = allSectors.find(x=>x._meta?.id===id);
  if(s){ circlesGroup.removeLayer(s); }
}
function upsertPolygonFromCloud(doc){
  let p = polygonsGroup.getLayers().find(x=>x._props?.id===doc.id);
  if(p && p === _editingPoly) return; // Fix 305: lokaal in bewerking — niet overschrijven
  if(p){ try { p.pm?.disable(); } catch {} if(p._labelTooltip){ try{map.removeLayer(p._labelTooltip);}catch{} p._labelTooltip=null; } polygonsGroup.removeLayer(p); }
  const latlngs = (doc.latlngs||[]).map(pt=>L.latLng(pt.lat,pt.lng));
  const lp = L.polygon(latlngs).addTo(polygonsGroup);
  // Label altijd opslaan — refreshPolygonLabel bepaalt zichtbaarheid op basis van actief gebied
  lp._props = { id: doc.id, label: doc.label||'', color: doc.color||'#0aa879', zoneId: doc.zoneId||'', demo: doc.demo === true, coordUid: doc.coordUid || null, volunteerUids: Array.isArray(doc.volunteerUids) ? doc.volunteerUids.slice(0, 300) : [] }; // Fix 303/306
  initPolygon(lp);
  _onPolygonsChanged(); // Fix 304
}
function _removePolygonLayer(p){
  if(!p) return;
  if(p === _editingPoly){ _editingPoly = null; _editingOrig = null; _hidePolyBar(); } // Fix 305
  try { p.pm?.disable(); } catch {}
  if(p._labelTooltip){ try{ map.removeLayer(p._labelTooltip); }catch{} p._labelTooltip = null; }
  polygonsGroup.removeLayer(p);
}
function deletePolygonFromCloudLocal(id){
  const p = polygonsGroup.getLayers().find(x=>x._props?.id===id);
  _removePolygonLayer(p);
  _onPolygonsChanged(); // Fix 304
}
// ======================= Scope & opstart =======================
const LS_SCOPE = "hornet_scope_v610"; // {year, group}
const DEFAULT_YEAR = String(new Date().getFullYear());
const DEFAULT_GROUP = "Zeist";

// Zones: worden geladen uit Firestore config/zones — hier de fallback
let ZONE_META = {
  'Zeist':       { label: 'Zeist',       lat: 52.0893, lon: 5.2425, zoom: 13 },
  'Bilthoven':   { label: 'Bilthoven',   lat: 52.1267, lon: 5.1986, zoom: 13 },
  'Driebergen':  { label: 'Driebergen',  lat: 52.0561, lon: 5.2867, zoom: 13 },
  'Utrecht':     { label: 'Utrecht',     lat: 52.0907, lon: 5.1214, zoom: 13 },
};
// Achterwaartse compatibiliteit: oude sleutels met Hoornaar_ prefix
const ZONE_ALIAS = {
  'Hoornaar_Zeist':      'Zeist',
  'Hoornaar_Bilthoven':  'Bilthoven',
  'Hoornaar_Driebergen': 'Driebergen',
  'Hoornaar_Utrecht':    'Utrecht',
};

async function _loadZonesFromFirestore() {
  try {
    const snap = await getDoc(doc(_db, 'config', 'zones'));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.zones) && data.zones.length) {
        const newMeta = {};
        data.zones.forEach(z => {
          if (z.key) newMeta[z.key] = { label: z.label||z.key, lat: z.lat||52.09, lon: z.lon||5.12, zoom: z.zoom||13 };
        });
        if (Object.keys(newMeta).length) ZONE_META = newMeta;
        console.log('[zones] geladen uit Firestore:', Object.keys(ZONE_META).length, 'zones');
      }
    }
  } catch(e) {
    console.warn('[zones] fallback op hard-coded zones:', e.message);
  }
}
function normalizeZone(z) { return ZONE_ALIAS[z] || z; }
// Fix 256: laatst bekeken kaartpositie + zoomniveau onthouden (lokaal per toestel), zodat
// je bij een nieuwe sessie niet steeds terug naar het standaard gebied-middelpunt springt.
// Wordt alleen bij het ALLEREERSTE laden van de app gebruikt — wissel je daarna handmatig
// van gebied/jaar, dan zoomt de app gewoon naar het nieuw gekozen gebied, zoals verwacht.
const LAST_VIEW_KEY = 'hornetapp_last_view';
// Fix 258: cruciale correctie — pas pas beginnen met opslaan NADAT het hele opstartproces
// (incl. eventuele automatische zooms naar het gebied-middelpunt) voorbij is. Zonder deze
// vlag sloeg elke automatische boot-zoom zichzelf meteen op als 'laatste positie', wat de
// net herstelde, echte laatste positie van de gebruiker weer overschreef — een kringloop
// die zichzelf in stand hield en waardoor de opgeslagen positie nooit standhield.
let _bootViewSettled = false;
function _saveLastView(){
  if(!map || !_bootViewSettled) return;
  try {
    const c = map.getCenter();
    localStorage.setItem(LAST_VIEW_KEY, JSON.stringify({ lat:c.lat, lng:c.lng, zoom: map.getZoom() }));
  } catch {}
}
function zoomToZone(zone) {
  const z = normalizeZone(zone);
  const meta = ZONE_META[z];
  if (meta && map) map.flyTo([meta.lat, meta.lon], meta.zoom, { duration: 1 });
}
// Fix 257: activateScope()/zoomToZone() worden tijdens het opstarten MEERDERE keren
// aangeroepen (eerst met de laatst-gebruikte gebied/jaar-instelling, daarna nog een keer
// zodra de echte toegewezen gebieden van de gebruiker geladen zijn) — de opgeslagen
// weergave hierboven in zoomToZone() zelf toepassen betekende dat de tweede aanroep 'm
// meteen weer overschreef. Nu: één keer, expliciet, pas ná het HELE opstartproces.
function _applySavedViewOnce(){
  if(!map) return;
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_VIEW_KEY) || 'null');
    if(saved && typeof saved.lat === 'number' && typeof saved.lng === 'number' && typeof saved.zoom === 'number'){
      map.setView([saved.lat, saved.lng], saved.zoom, { animate:false }); // direct, geen animatie die nog kan overlappen met een lopende flyTo
    }
  } catch {}
  // Fix 258: pas ná deze (eventueel nog net lopende) laatste correctie het opslaan
  // activeren — met een kleine marge zodat een eerder gestarte flyTo-animatie (1s) zeker
  // is uitgedoofd en zijn eigen 'moveend' niet alsnog deze instelling overschrijft.
  setTimeout(() => { _bootViewSettled = true; }, 1200);
}
const ROL_LABEL = {
  admin:       '🔑 Admin',
  manager:     '🗂️ Gebiedsbeheerder',      // Fix 302: rol 'manager' heet nu gebiedsbeheerder
  coordinator: '🧭 Deelgebied-coördinator', // Fix 302: nieuwe rol
  volunteer:   '👷 Vrijwilliger',
  pending:   '⏳ In afwachting',
};
function updateHeaderScope(zone, year) {
  const label = ZONE_META[normalizeZone(zone)]?.label || zone;
  const el = document.getElementById('hdr-scope');
  const wrap = document.getElementById('hdr-scope-wrap');
  if (el) el.textContent = `${label} (${year || DEFAULT_YEAR})`;
  if (wrap) wrap.classList.remove('hidden');
  // Statusbalk mobiel
  const sbScope = document.getElementById('sb-scope');
  if (sbScope) sbScope.textContent = `${label} ${year || DEFAULT_YEAR}`;
  _updateStatusbar();
}
function updateHeaderRole(role, name) {
  // Rol in header tonen
  const el = document.getElementById('hdr-role');
  if (el) el.textContent = ROL_LABEL[role] || role;
  // Naam in sidebar tonen (id=hdr-user)
  const sidebarName = document.getElementById('hdr-user');
  const sidebarBlock = document.getElementById('sidebar-userblock');
  const displayName = name || _currentDisplayName || auth.currentUser?.displayName || auth.currentUser?.email || '';
  if (sidebarName && displayName) {
    sidebarName.textContent = displayName;
    if (sidebarBlock) sidebarBlock.style.display = '';
  }
  // Toon status verwijderverzoek in beheer header knop als al ingediend
  const uid2 = auth.currentUser?.uid;
  if (uid2) {
    getDoc(doc(_db, 'roles', uid2)).then(snap => {
      if (snap.data()?.deletionRequested) {
        const adminDelBtn = document.getElementById('admin-request-delete');
        if (adminDelBtn) { adminDelBtn.textContent = '⏳ Verwijdering aangevraagd'; adminDelBtn.disabled = true; }
      }
    }).catch(()=>{});
  }
  // Statusbalk mobiel
  const sbRole = document.getElementById('sb-role');
  if (sbRole) sbRole.textContent = ROL_LABEL[role] || role;
  _updateStatusbar();
}
function _updateStatusbar() {
  const bar = document.getElementById('hdr-statusbar');
  if (!bar) return;
  // Alleen tonen op mobiel én als ingelogd met rol
  if (window.innerWidth <= 540 && _currentRole && _currentRole !== 'pending') {
    bar.classList.add('visible');
  } else {
    bar.classList.remove('visible');
  }
}
function readScope(){ try{ return JSON.parse(localStorage.getItem(LS_SCOPE))||null; }catch{return null;} }
function writeScope(year, group){ localStorage.setItem(LS_SCOPE, JSON.stringify({year,group})); }
function activateScope(year, group, reload=false){
  const { base } = setActiveScope(year, group);
  writeScope(year, group);
  listenToCloudChanges({
    onMarkerUpdate: upsertMarkerFromCloud,
    onMarkerDelete: deleteMarkerFromCloudLocal,
    onLineUpdate: upsertLineFromCloud,
    onLineDelete: deleteLineFromCloudLocal,
    onSectorUpdate: upsertSectorFromCloud,
    onSectorDelete: deleteSectorFromCloudLocal,
    onPolygonUpdate: upsertPolygonFromCloud,
    onPolygonDelete: deletePolygonFromCloudLocal,
    onSearchCircleUpdate: upsertSearchCircleFromCloud,
    onSearchCircleDelete: deleteSearchCircleFromCloudLocal,
    onActieUpdate: upsertActieFromCloud, // Fix 329
    onActieDelete: deleteActieFromCloudLocal
  });
  if(reload){
    // Eerst polygon labels verwijderen (zijn losse tooltips op de map)
    polygonsGroup.getLayers().forEach(layer => {
      if(layer._labelTooltip){ try{ map.removeLayer(layer._labelTooltip); }catch{} layer._labelTooltip = null; }
    });
    markersGroup.clearLayers(); linesGroup.clearLayers(); circlesGroup.clearLayers(); handlesGroup.clearLayers(); polygonsGroup.clearLayers();
    searchCircleGroup.clearLayers(); allSearchCircles=[]; // Fix 275
    allLines.forEach(l=>{ if(l._distLabel){ try{map.removeLayer(l._distLabel);}catch{} } });
    allActies.clear(); _actieId = null; // Fix 329
    if(_potFocusId){ _potFocusId=null; document.getElementById('pot-focus-banner')?.remove(); _updateSimpleModeButtonVisibility(); } // Fix 264: focus is gebonden aan dit gebied/jaar
  allMarkers=[]; allLines=[]; allSectors=[];
  }
  setStatus(statusSW, `Scope: ${base}`, 'ok');
  try { map.setMaxBounds(null); } catch {} // Fix 304: grens van vorig gebied loslaten
  _loadAreaBounds(normalizeZone(group), String(year)).then(() => _onPolygonsChanged());
  zoomToZone(group);
  updateHeaderScope(group, year);
}
// ======================= DOMContentLoaded: alles starten =======================
// ======================= Account verwijder-verzoek =======================
async function _requestAccountDeletion() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;

  // Eigen gestylede modal — geen browser confirm/alert
  return new Promise(resolve => {
    const existing = document.getElementById('delete-account-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'delete-account-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9500;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5)';
    modal.innerHTML = `
      <div style="background:#fff;border-radius:12px;padding:24px;width:320px;max-width:92vw;box-shadow:0 8px 32px rgba(0,0,0,.25)">
        <div style="font-size:28px;text-align:center;margin-bottom:12px">🗑️</div>
        <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;text-align:center">Account verwijderen?</h3>
        <p style="font-size:13px;color:#475569;margin:0 0 16px;line-height:1.6">
          Je account wordt gemarkeerd voor verwijdering. Een beheerder verwerkt je verzoek zo snel mogelijk.<br><br>
          Je kaartdata blijft bewaard voor de monitoring.
        </p>
        <div style="display:flex;gap:8px">
          <button id="del-cancel" style="flex:1;padding:10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-size:14px;color:#475569">Annuleren</button>
          <button id="del-confirm" style="flex:1;padding:10px;border-radius:8px;border:none;background:#dc2626;color:#fff;cursor:pointer;font-size:14px;font-weight:600">Verwijderen</button>
        </div>
        <div id="del-status" style="font-size:12px;color:#64748b;margin-top:10px;min-height:16px;text-align:center"></div>
      </div>`;
    document.body.appendChild(modal);

    modal.querySelector('#del-cancel').onclick = () => { modal.remove(); resolve(false); };

    modal.querySelector('#del-confirm').onclick = async () => {
      const btn = modal.querySelector('#del-confirm');
      const status = modal.querySelector('#del-status');
      btn.disabled = true; btn.textContent = '⏳ Bezig…';
      try {
        await setDoc(doc(_db, 'roles', uid), {
          deletionRequested: true,
          deletionRequestedAt: new Date().toISOString(),
        }, { merge: true });
        // Toon bevestiging in modal
        modal.querySelector('div > div').innerHTML = `
          <div style="font-size:28px;text-align:center;margin-bottom:12px">${iconHtml('nest_geruimd',16)}</div>
          <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;text-align:center">Verzoek ingediend</h3>
          <p style="font-size:13px;color:#475569;margin:0 0 20px;text-align:center;line-height:1.6">
            Een beheerder verwerkt je verzoek zo snel mogelijk.
          </p>
          <button id="del-close" style="width:100%;padding:10px;border-radius:8px;border:none;background:#0aa879;color:#fff;cursor:pointer;font-size:14px;font-weight:600">Sluiten</button>`;
        modal.querySelector('#del-close').onclick = () => { modal.remove(); };
        const adminDelBtn = document.getElementById('admin-request-delete');
        if (adminDelBtn) { adminDelBtn.textContent = '⏳ Verwijdering aangevraagd'; adminDelBtn.disabled = true; }
        resolve(true);
      } catch(e) {
        btn.disabled = false; btn.textContent = 'Verwijderen';
        status.textContent = 'Mislukt: ' + e.message;
        status.style.color = '#dc2626';
        resolve(false);
      }
    };
  });
}
window._requestAccountDeletion = _requestAccountDeletion;

// ======================= Changelog =======================
// CHANGELOG staat in changelog.js — voeg nieuwe fixes daar bovenaan toe
// Fix 289: versielabel onderin de help altijd gelijk aan de nieuwste changelog-entry
// (stond vast op "v161"). Dus: bij elke fix een entry bovenaan changelog.js toevoegen.
(function _setHelpVersion(){
  if (typeof CHANGELOG === 'undefined' || !CHANGELOG[0]) return;
  ['help-version','menu-version'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = CHANGELOG[0].version;
  });
})();

function openChangelog() {
  const existing = document.getElementById('changelog-modal');
  if (existing) { existing.remove(); return; }

  // Groepeer per categorie
  const cats = {};
  CHANGELOG.forEach(e => {
    if (!cats[e.category]) cats[e.category] = [];
    cats[e.category].push(e);
  });

  const catIcons = { Kaart:'🗺️', Filter:'🔽', Acties:'📋', Overzicht:'📊', GBIF:'🌍', Gebieden:'📍', Account:'👤', Privacy:'🔒', Uiterlijk:'🎨', Algemeen:'ℹ️' };

  let html = '';
  Object.entries(cats).forEach(([cat, entries]) => {
    html += `<div style="margin-bottom:16px">
      <div style="font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">${catIcons[cat]||'•'} ${cat}</div>`;
    entries.forEach(e => {
      html += `<div style="padding:8px 10px;background:#f8fafc;border-radius:6px;margin-bottom:4px;border-left:3px solid #0aa879">
        <div style="font-size:12px;color:#94a3b8;margin-bottom:2px">${e.version}</div>
        <div style="font-size:13px;color:#1e293b;line-height:1.5">${e.text}</div>
      </div>`;
    });
    html += '</div>';
  });

  const modal = document.createElement('div');
  modal.id = 'changelog-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9100;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.45)';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px 16px 0 0;width:100%;max-width:480px;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 -4px 32px rgba(0,0,0,.2)">
      <div style="padding:16px 20px 12px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;flex-shrink:0">
        <div>
          <div style="font-size:16px;font-weight:700;color:#0f172a">🆕 Verbeteringen</div>
          <div style="font-size:12px;color:#94a3b8;margin-top:2px">Wat is er nieuw in HoornaarZoeken</div>
        </div>
        <button id="changelog-close" style="background:none;border:none;font-size:20px;cursor:pointer;color:#64748b;padding:4px">✕</button>
      </div>
      <div style="overflow-y:auto;padding:16px 20px;flex:1">${html}</div>
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if(e.target===modal) modal.remove(); });
  document.getElementById('changelog-close').addEventListener('click', () => modal.remove());

  // Sidebar sluiten op mobiel
  window._setSidebar?.(false);
}

function _showDemoWelcome() {
  const existing = document.getElementById('demo-welcome-modal');
  if (existing) return; // al getoond

  const modal = document.createElement('div');
  modal.id = 'demo-welcome-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9800;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:28px 26px;width:360px;max-width:100%;box-shadow:0 12px 40px rgba(0,0,0,.3);text-align:center">
      <div style="font-size:48px;margin-bottom:12px">🐝</div>
      <h2 style="margin:0 0 8px;font-size:20px;color:#0f172a">Welkom bij HoornaarZoeken!</h2>
      <div style="display:inline-block;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;padding:3px 10px;border-radius:12px;margin-bottom:16px">Demo account</div>
      <p style="font-size:14px;color:#475569;line-height:1.7;margin:0 0 14px;text-align:left">
        Je bent ingelogd met het <strong>demo account</strong>, ingesteld op de gemeenten
        <strong>Wageningen</strong> en <strong>Rhenen</strong>.
      </p>
      <p style="font-size:14px;color:#475569;line-height:1.7;margin:0 0 14px;text-align:left">
        Je mag alles uitproberen — iconen plaatsen, zichtlijnen tekenen, het overzicht bekijken en filters instellen.
      </p>
      <p style="font-size:14px;color:#475569;line-height:1.7;margin:0 0 14px;text-align:left">
        💡 <strong>Tip:</strong> lees eerst de <strong>Help</strong> — klik op het
        <span style="background:#f1f5f9;border-radius:4px;padding:1px 6px;font-size:13px">?</span>
        knopje rechtsboven in de app.
      </p>
      <p style="font-size:13px;font-weight:700;color:#0f172a;margin:0 0 10px;text-align:left">
        Hoe wil je de app proberen?
      </p>
      <button id="demo-welcome-simple" style="width:100%;padding:13px;border-radius:10px;border:2px solid #0aa879;background:#f0fdf4;color:#0aa879;font-size:14px;font-weight:700;cursor:pointer;letter-spacing:.3px;margin-bottom:8px;display:flex;align-items:center;justify-content:center;gap:8px">
        🧩 Eenvoudige modus <span style="font-weight:400;font-size:12px">(stap voor stap)</span>
      </button>
      <button id="demo-welcome-expert" style="width:100%;padding:13px;border-radius:10px;border:none;background:#0aa879;color:#fff;font-size:15px;font-weight:700;cursor:pointer;letter-spacing:.3px">
        ⭐ Expert modus <span style="font-weight:400;font-size:12px">(volledige kaart)</span>
      </button>
      <div style="font-size:11px;color:#94a3b8;margin-top:8px">Kan je later altijd nog wisselen.</div>
      <div style="text-align:center;margin-top:12px;font-size:11px;color:#94a3b8;display:flex;align-items:center;justify-content:center;gap:6px">gemaakt door <img src="./images/digidave-logo.jpg" alt="DigiDave" style="height:22px;opacity:0.65;vertical-align:middle"></div>
    </div>`;
  document.body.appendChild(modal);
  // Fix 220: modus-keuze — gebruikt de overlay-functies rechtstreeks i.p.v. te wachten op
  // de _swApplyMode() die verderop in de boot-flow draait, want die kan al gepasseerd zijn
  // tegen de tijd dat de gebruiker hier klikt.
  document.getElementById('demo-welcome-simple').addEventListener('click', () => {
    modal.remove();
    _swShowFromSidebar(); // zet override op 'simple' én toont de wizard meteen
  });
  document.getElementById('demo-welcome-expert').addEventListener('click', () => {
    modal.remove();
    _swSetOverride('expert');
    _swHide(); // zorgt dat de wizard-overlay zeker verborgen is, ook als die al actief was
  });
  modal.addEventListener('click', e => { if(e.target === modal) modal.remove(); });
}

// ======================= Fix 209: Eenvoudige modus (wizard) =======================
// Volledig los bovenop de bestaande app: kaart/sidebar blijven gewoon geladen op de
// achtergrond, er komt alleen een full-screen overlay overheen. Zo is "Expert modus"
// direct beschikbaar zonder herladen — precies andersom (van simpel naar expert) werkt hetzelfde.

const SW_MODE_KEY = 'hornetapp_mode_override'; // 'simple' | 'expert' | niet gezet = volg profielinstelling

function _swGetOverride() {
  const v = localStorage.getItem(SW_MODE_KEY);
  return (v === 'simple' || v === 'expert') ? v : null;
}
function _swSetOverride(mode) {
  if (mode) localStorage.setItem(SW_MODE_KEY, mode);
  else localStorage.removeItem(SW_MODE_KEY);
}
function _swEffectiveSimple() {
  const ov = _swGetOverride();
  if (ov) return ov === 'simple';
  return _simpleModeDefault;
}

const SW_TYPES = {
  hoornaar: { label: TYPE_LABEL.hoornaar + ' — ik zag een hoornaar', icon: iconHtml('hoornaar', 30) },
  lokpot:   { label: TYPE_LABEL.lokpot,                           icon: iconHtml('lokpot', 30) },
  gemerkt:  { label: 'Vliegrichting vastleggen',          icon: '🎯' },
  val:      { label: TYPE_LABEL.val,                              icon: iconHtml('val', 30) },
  nest:     { label: TYPE_LABEL.nest,                             icon: iconHtml('nest', 30) },
};
const SW_MARK_COLORS = [
  ['#ff0000', 'Rood'], ['#ffff00', 'Geel'], ['#0000ff', 'Blauw'], ['#00a651', 'Groen'],
  ['#ffffff', 'Wit'],  ['#ff8c00', 'Oranje'], ['#ff69b4', 'Roze'], ['#800080', 'Paars'],
  ['#90ee90', 'Lichtgroen'], ['#87ceeb', 'Lichtblauw'], ['#000000', 'Zwart'], // Fix 367
];
// Logische stappenreeksen per type, voor de voortgangsindicator ("Stap X van Y")
const SW_FLOW_STANDARD = ['type', 'location', 'detail', 'note', 'photo', 'confirm'];
const SW_FLOW_GEMERKT  = ['type', 'pot_pick', 'gemerkt_color', 'gemerkt_direction', 'gemerkt_time', 'note', 'photo', 'confirm'];
const SW_STEP_ALIAS = {
  location_confirm: 'location', location_map: 'location',
  gemerkt_compass: 'gemerkt_direction', gemerkt_direction_map: 'gemerkt_direction',
  gemerkt_time_confirm: 'gemerkt_time',
};

let _sw = null; // wizard-status; null = niet actief

function _swEnsureDom() {
  if (document.getElementById('simple-wizard-overlay')) return;
  const el = document.createElement('div');
  el.id = 'simple-wizard-overlay';
  el.style.cssText = 'position:fixed;inset:0;z-index:8000;background:#f1f5f9;display:none;flex-direction:column;'
    + 'font-family:inherit;-webkit-tap-highlight-color:transparent';
  el.innerHTML = `
    <div id="sw-header" style="flex:0 0 auto;padding:14px 14px;background:#0aa879;color:#fff;display:flex;align-items:center;justify-content:space-between;gap:8px">
      <div style="display:flex;align-items:center;gap:8px">
        <button id="sw-back" style="background:rgba(255,255,255,.2);border:none;color:#fff;padding:9px 14px;border-radius:9px;font-size:15px;font-weight:600;cursor:pointer">‹ Terug</button>
        <button id="sw-map" title="Bekijk de kaart" style="background:rgba(255,255,255,.2);border:none;color:#fff;padding:9px 11px;border-radius:9px;font-size:17px;cursor:pointer">🗺️</button>
      </div>
      <div id="sw-progress" style="font-size:13px;opacity:.95;font-weight:700"></div>
      <div style="display:flex;align-items:center;gap:8px">
        <button id="sw-help" aria-label="Uitleg bij deze stap">?</button>
        <button id="sw-expert" style="background:rgba(255,255,255,.2);border:none;color:#fff;padding:9px 12px;border-radius:9px;font-size:12px;cursor:pointer">Expert modus →</button>
      </div>
    </div>
    <div id="sw-body" style="flex:1;overflow-y:auto;padding:22px 18px 40px;display:flex;flex-direction:column;gap:14px"></div>`;
  document.body.appendChild(el);
  el.querySelector('#sw-expert').addEventListener('click', () => { _swSetOverride('expert'); _swHide(); });
  el.querySelector('#sw-back').addEventListener('click', () => _swBack());
  el.querySelector('#sw-help').addEventListener('click', () => _swToggleHint()); // Fix 319
  // Fix 282: kaart-icoon in de header — vanuit elke stap in 1 tik naar de kaart met meldingen.
  el.querySelector('#sw-map').addEventListener('click', () => { if (_sw && _sw.current !== 'nearby_map') _swGoto('nearby_map'); });
}

// Fix 211: grote, altijd-zichtbare knop linksonder om terug te keren naar eenvoudige modus.
// Alleen zichtbaar voor gebruikers van wie "eenvoudige modus" de standaard is (door Beheer
// ingesteld) én die nu naar expert modus zijn overgeschakeld — zodat ze niet in de zijbalk
// hoeven te zoeken. Voor gewone expert-gebruikers blijft dit onzichtbaar.
function _swEnsureFab() {
  if (document.getElementById('sw-return-fab')) return;
  const fab = document.createElement('button');
  fab.id = 'sw-return-fab';
  fab.type = 'button';
  fab.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:7000;display:none;align-items:center;gap:9px;'
    + 'padding:14px 20px;border-radius:999px;border:none;background:#0aa879;color:#fff;font-size:16px;font-weight:700;'
    + 'box-shadow:0 4px 16px rgba(0,0,0,.35);cursor:pointer';
  fab.innerHTML = '<span style="font-size:22px">🧩</span><span>Eenvoudige modus</span>';
  fab.addEventListener('click', () => _swShowFromSidebar());
  document.body.appendChild(fab);
}
function _swUpdateFab() {
  _swEnsureFab();
  const fab = document.getElementById('sw-return-fab');
  if (!fab) return;
  // Fix 267: ook verbergen tijdens opsporing (dit is het losse, drijvende FAB-knopje —
  // een ander element dan de knop in de zijbalk die al in fix 266 werd afgedekt).
  fab.style.display = (_simpleModeDefault && !_swEffectiveSimple() && !_trackingMode && !_potFocusId) ? 'flex' : 'none';
}

function _swApplyMode() {
  _swEnsureDom();
  const overlay = document.getElementById('simple-wizard-overlay');
  if (!overlay) return;
  if (_swEffectiveSimple()) { overlay.style.display = 'flex'; _swStart(); }
  else { overlay.style.display = 'none'; }
  _swUpdateFab();
}
function _swHide() {
  const overlay = document.getElementById('simple-wizard-overlay');
  if (overlay) overlay.style.display = 'none';
  _swUpdateFab();
}
// Aanroepbaar vanuit de zijbalk of de FAB om terug te schakelen naar eenvoudige modus
// Fix 309: vrijwilliger kiest zelf of de app standaard in de eenvoudige modus start
function _syncSimpleDefaultCheckbox(){
  const cb = document.getElementById('chk-simple-default');
  if (cb) cb.checked = _swEffectiveSimple();
}
async function _setOwnSimpleDefault(on){
  _simpleModeDefault = !!on;
  _swSetOverride(null); // toestel-keuze vervalt: de eigen standaard geldt
  _swUpdateFab?.();
  try { await setDoc(doc(_db, 'roles', auth.currentUser.uid), { simpleMode: !!on }, { merge: true }); }
  catch { alert('Opslaan mislukt.'); }
  _syncSimpleDefaultCheckbox();
}
function _swShowFromSidebar() {
  _swSetOverride('simple');
  const overlay = document.getElementById('simple-wizard-overlay');
  if (overlay) { overlay.style.display = 'flex'; _swStart(); }
  _swUpdateFab();
}

function _swStart() {
  _sw = { stack: [], current: 'type', type: null, latlng: null, address: null, detail: {}, note: '', photoFile: null };
  _swRender();
}
function _swGoto(step) {
  if (_sw.current) _sw.stack.push(_sw.current);
  _sw.current = step;
  _swRender();
}
function _swBack() {
  if (!_sw || !_sw.stack.length) return;
  _sw.current = _sw.stack.pop();
  _swRender();
}
function _swBody() { return document.getElementById('sw-body'); }

function _swBigButton(label, icon, onClick, extraStyle='', compact=false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  const pad = compact ? '13px 14px' : '20px 16px';
  const fontSize = compact ? '16px' : '19px';
  const iconSize = compact ? '22px' : '30px';
  const gap = compact ? '11px' : '14px';
  btn.style.cssText = `width:100%;padding:${pad};border-radius:14px;border:2px solid #cbd5e1;background:#fff;`
    + `color:#0f172a;font-size:${fontSize};font-weight:700;display:flex;align-items:center;gap:${gap};cursor:pointer;`
    + 'text-align:left;box-shadow:0 1px 3px rgba(0,0,0,.08);' + extraStyle;
  btn.innerHTML = `<span style="font-size:${iconSize};line-height:1;flex:0 0 auto">${icon}</span><span>${label}</span>`;
  btn.addEventListener('click', onClick);
  return btn;
}
function _swTitle(text) {
  const h = document.createElement('div');
  h.style.cssText = 'font-size:23px;font-weight:800;color:#0f172a;line-height:1.25';
  h.textContent = text;
  return h;
}
function _swSubtitle(text) {
  const p = document.createElement('div');
  p.style.cssText = 'font-size:15px;color:#64748b;margin-top:-8px';
  p.textContent = text;
  return p;
}
async function _swLookupAddress(latlng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latlng.lat}&lon=${latlng.lng}&format=json&addressdetails=1`, { headers: { 'Accept-Language': 'nl' } });
    const d = await r.json();
    const a = d.address || {};
    const road = a.road || a.pedestrian || a.path || '';
    const nr   = a.house_number || '';
    const city = a.city || a.town || a.village || a.hamlet || '';
    return [road + (nr ? ' ' + nr : ''), city].filter(Boolean).join(', ') || null;
  } catch { return null; }
}

// ======================= Fix 319: rondleiding en persoonlijke help =======================
function _myCoordName(){
  const uid = auth.currentUser?.uid;
  const mine = (typeof _subareasOf === 'function' ? _subareasOf(uid) : []).map(l => l._props?.coordUid).find(Boolean);
  if (mine && _coordinators[mine]) return _coordinators[mine].name;
  const z = _currentZones[0];
  const any = Object.values(_coordinators).find(c => c.zones.includes(z));
  return any?.name || (z ? _zoneManagers[z] : '') || '';
}
function _myPlaceText(){
  const z = (_currentZones || []).map(x => ZONE_META?.[x]?.label || x).join(', ');
  const subs = (typeof _subareasOf === 'function' ? _subareasOf(auth.currentUser?.uid) : []).map(l => l._props?.label).filter(Boolean);
  return { zone: z || 'jouw gebied', sub: subs.join(', ') };
}
function _fillHelpPersonal(){
  try {
    const { zone, sub } = _myPlaceText();
    const zEl = document.getElementById('help-zone'); if (zEl) zEl.textContent = zone + (sub ? ` (deelgebied ${sub})` : '');
    const c = _myCoordName();
    const cEl = document.getElementById('help-coord'); if (cEl) cEl.textContent = c;
    const line = document.getElementById('help-coord-line'); if (line) line.style.display = c ? '' : 'none';
    const ask = document.getElementById('help-coord-ask'); if (ask) ask.textContent = c ? ` (${c})` : '';
    const at = document.getElementById('help-tab-admin'); if (at) at.style.display = isStaff() ? '' : 'none';
  } catch {}
}
// Fix 352: rondleiding één keer per gebruiker (vlag in het eigen rol-document)
let _tourSeen = false;
async function _markTourSeen(){
  if (_tourSeen) return; _tourSeen = true;
  const uid = auth.currentUser?.uid; if (!uid) return;
  try { await setDoc(doc(_db, 'roles', uid), { tourSeen: true }, { merge: true }); } catch {}
}
// Eenmalige rondleiding (per gebruiker, per toestel) na acceptatie; opnieuw via de help
function _showTour(force){
  const uid = auth.currentUser?.uid; if (!uid) return;
  const key = 'hz_tour_' + uid;
  // Fix 352: alleen de eerste keer — ook op een ander toestel of in de geïnstalleerde app (tourSeen in de rol)
  if (!force && _tourSeen) return;
  try { if (!force && localStorage.getItem(key)) { _markTourSeen(); return; } } catch {}
  document.getElementById('hz-tour')?.remove();
  const name = (_currentDisplayName || '').split(' ')[0];
  const { zone, sub } = _myPlaceText();
  const coord = _myCoordName();
  const el = (t, cls, txt) => { const e = document.createElement(t); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const screens = [
    () => { const f = document.createDocumentFragment();
      f.append(el('div', 'hz-tour-ic', '🐝'), el('h2', null, name ? `Welkom, ${name}!` : 'Welkom!'), el('p', null, 'Samen zoeken we naar nesten van de Aziatische hoornaar.'));
      const b = el('div', 'hz-tour-box'); b.append(document.createTextNode('Je helpt in '), el('strong', null, zone)); if (sub) b.append(document.createTextNode(` · deelgebied ${sub}`)); f.append(b);
      if (coord) { const p = el('p'); p.append(document.createTextNode('Je coördinator is '), el('strong', null, coord), document.createTextNode('. Bij vragen kun je bij hem of haar terecht.')); f.append(p); }
      return f; },
    () => { const f = document.createDocumentFragment();
      f.append(el('h2', null, 'Zo werken we'), el('p', null, 'Samen zoeken we het nest. Zo gaat dat:'));
      const st = el('div', 'hz-tour-steps');
      [['1', 'Iemand zag een hoornaar. Die komt in de app.'], ['2', 'Jij hangt een lokpot op en houdt hem in de gaten.'], ['3', 'Je geeft een hoornaar een verfstip en kijkt waar hij heen vliegt.'], ['4', 'Zo vinden we samen het nest, en wordt het geruimd.']]
        .forEach(([n, t]) => { const r = el('div', 'hz-tour-step'); r.append(el('b', null, n), el('span', null, t)); st.appendChild(r); });
      f.append(st); return f; },
    () => { const f = document.createDocumentFragment();
      f.append(el('div', 'hz-tour-ic', '❓'), el('h2', null, 'Hulp nodig?'), el('p', null, 'Tik bovenin op het vraagteken. Daar staat stap voor stap wat je moet doen.'), el('p', null, 'In de eenvoudige modus staat bij elke stap ook een vraagteken met uitleg.'));
      return f; },
  ];
  let i = 0;
  const ov = el('div'); ov.id = 'hz-tour'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Rondleiding');
  const card = el('div', 'hz-tour-card'); ov.appendChild(card);
  const done = () => { try { localStorage.setItem(key, '1'); } catch {} _markTourSeen(); ov.remove(); };
  const draw = () => {
    card.replaceChildren(screens[i]());
    const dots = el('div', 'hz-dots'); screens.forEach((_, k) => dots.appendChild(el('i', k === i ? 'on' : '')));
    const next = el('button', 'hz-tour-next', i < screens.length - 1 ? 'Volgende' : 'Aan de slag'); next.type = 'button';
    next.addEventListener('click', () => { if (i < screens.length - 1) { i++; draw(); } else done(); });
    const skip = el('button', 'hz-tour-skip', i < screens.length - 1 ? 'Overslaan' : ''); skip.type = 'button';
    skip.addEventListener('click', done); if (i === screens.length - 1) skip.style.visibility = 'hidden';
    card.append(dots, next, skip); next.focus();
  };
  draw(); document.body.appendChild(ov);
}

// Fix 319: korte uitleg per stap van de eenvoudige modus (achter het ?-knopje)
const SW_HINTS = {
  type: 'Kies wat je wilt melden. Twijfel je? Kies "Waarneming". De coördinator kan het later aanpassen.',
  location: 'Sta je nu bij de plek? Tik op de bovenste knop. Ben je al weg? Kies "op de kaart" en schuif de kaart tot de pin goed staat.',
  location_confirm: 'Klopt de plek op het kaartje? Tik dan op de groene knop. Anders: kies de plek zelf.',
  location_map: 'Schuif de kaart met je vinger. De pin in het midden blijft staan. Staat hij goed? Tik op de groene knop.',
  detail: 'Vul in wat je weet. Weet je iets niet? Laat het leeg, dat is niet erg.',
  note: 'Wil je iets kwijt? Typ het hier. Dit mag ook leeg blijven.',
  photo: 'Een foto helpt, maar hoeft niet. Je kunt deze stap overslaan.',
  confirm: 'Kijk of alles klopt en tik op de groene knop om op te slaan.',
  pot_pick: 'Kies de lokpot waar de hoornaar vandaan vloog.',
  gemerkt_color: 'Welke kleur verfstip heeft de hoornaar? Kies die kleur.',
  gemerkt_direction: 'Kies hoe je de richting aangeeft: met het kompas van je telefoon, of op de kaart.',
  gemerkt_compass: 'Houd je telefoon plat en wijs in de richting waar de hoornaar heen vloog.',
  gemerkt_direction_map: 'Tik op de kaart in de richting waar de hoornaar heen vloog.',
  gemerkt_time: 'Hoe lang bleef de hoornaar weg voor hij terugkwam? Dat zegt hoe ver het nest ongeveer is.',
  gemerkt_time_confirm: 'Klopt de tijd? Tik dan op de groene knop.',
  nearby_map: 'Hier zie je wat er al gemeld is. Tik op een icoon voor meer informatie.',
};
function _swToggleHint(force){
  const body = _swBody(); if (!body || !_sw) return;
  const ex = body.querySelector('.sw-hint');
  if (ex) { ex.remove(); if (force !== true) return; }
  const txt = SW_HINTS[SW_STEP_ALIAS?.[_sw.current] || _sw.current] || SW_HINTS[_sw.current];
  if (!txt) return;
  const box = document.createElement('div'); box.className = 'sw-hint'; box.setAttribute('role', 'note');
  const t = document.createElement('div'); t.textContent = txt;
  const ok = document.createElement('button'); ok.type = 'button'; ok.textContent = 'Begrepen'; ok.addEventListener('click', () => box.remove());
  box.append(t, ok);
  body.insertBefore(box, body.firstChild);
}

function _swRender() {
  const body = _swBody();
  if (!body || !_sw) return;
  body.innerHTML = '';
  const hb = document.getElementById('sw-help'); // Fix 319
  if (hb) hb.style.visibility = (SW_HINTS[SW_STEP_ALIAS?.[_sw.current] || _sw.current] || SW_HINTS[_sw.current]) ? 'visible' : 'hidden';
  const backBtn = document.getElementById('sw-back');
  if (backBtn) backBtn.style.visibility = _sw.stack.length ? 'visible' : 'hidden';
  // Fix 282: kaart-knop verbergen als je al op een kaartscherm staat (zelf-navigatie heeft dan geen zin)
  const mapBtn = document.getElementById('sw-map');
  if (mapBtn) {
    const onMapStep = ['nearby_map', 'location_map', 'gemerkt_direction_map'].includes(_sw.current);
    mapBtn.style.visibility = onMapStep ? 'hidden' : 'visible';
  }
  const progEl = document.getElementById('sw-progress');
  if (progEl) {
    if (_sw.current === 'success' || _sw.current === 'pot_flights' || _sw.current === 'nearby_map') {
      progEl.textContent = '';
    } else {
      const flow = (_sw.type === 'gemerkt') ? SW_FLOW_GEMERKT : SW_FLOW_STANDARD;
      const logical = SW_STEP_ALIAS[_sw.current] || _sw.current;
      const idx = flow.indexOf(logical);
      progEl.textContent = idx >= 0 ? `Stap ${idx + 1} van ${flow.length}` : '';
    }
  }

  const renderers = {
    type: _swRenderType, location: _swRenderLocation, location_confirm: _swRenderLocationConfirm,
    location_map: _swRenderLocationMap, detail: _swRenderDetail, note: _swRenderNote,
    confirm: _swRenderConfirm, success: _swRenderSuccess,
    pot_pick: _swRenderPotPick, gemerkt_color: _swRenderGemerktColor, gemerkt_direction: _swRenderGemerktDirection,
    gemerkt_compass: _swRenderGemerktCompass, gemerkt_direction_map: _swRenderGemerktDirectionMap,
    gemerkt_time: _swRenderGemerktTime, gemerkt_time_confirm: _swRenderGemerktTimeConfirm,
    pot_flights: _swRenderPotFlights, nearby_map: _swRenderNearbyMap, photo: _swRenderPhoto,
  };
  (renderers[_sw.current] || _swRenderType)(body);
}

function _swRenderType(body) {
  body.appendChild(_swTitle('Wat wil je melden?'));
  body.appendChild(_swSubtitle('Kies wat het beste past.'));
  const list = document.createElement('div');
  list.style.cssText = 'display:flex;flex-direction:column;gap:9px';
  Object.entries(SW_TYPES).forEach(([type, meta]) => {
    list.appendChild(_swBigButton(meta.label, meta.icon, () => {
      _sw.type = type;
      _swGoto(type === 'gemerkt' ? 'pot_pick' : 'location');
    }, '', /*compact=*/true));
  });
  body.appendChild(list);
  const spacer = document.createElement('div'); spacer.style.height = '2px';
  body.appendChild(spacer);
  body.appendChild(_swBigButton('Bekijk de kaart hier in de buurt', '🗺️', () => _swGoto('nearby_map'),
    'border-color:#94a3b8;background:#f8fafc;color:#475569', /*compact=*/true));
}

// Fix 283: dezelfde 3 kaartlagen (OSM/satelliet/Mapbox) en het laatst gekozen type als
// in de expert-modus (zie initMap(), Fix 259) — zodat de meldingen-kaart in de
// eenvoudige modus er niet anders uitziet dan de kaart die je kent uit expert-modus.
const MAP_MODE_KEY = 'hornetapp_map_mode';
function _createPreviewTileLayers() {
  const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap-bijdragers'
  });
  const satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: '© Esri — satelliet'
  });
  const mapboxLayer = L.tileLayer('https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/256/{z}/{x}/{y}{r}?access_token=' + MAPBOX_TOKEN, {
    maxZoom: 22, tileSize: 256, attribution: '© <a href="https://www.mapbox.com/about/maps/">Mapbox</a> © OpenStreetMap-bijdragers'
  });
  const byMode = { osm: osmLayer, mapbox: mapboxLayer, sat: satLayer };
  let mode = 'osm';
  try { const saved = localStorage.getItem(MAP_MODE_KEY); if (saved && byMode[saved]) mode = saved; } catch {}
  return byMode[mode];
}

// Fix 212: alleen-bekijken kaart, gecentreerd op de huidige locatie — laat zien wat er
// in de buurt al gemeld/geplaatst is (waarnemingen, vallen, lokpotten, nesten, vliegrichtingen).
// Fix 283: gebruikt nu dezelfde kaartlaag, iconen, zichtlijn-balletjes en sector-bogen
// (met echte hoeken i.p.v. vaste 30°) als de expert-modus, inclusief het verbergen van
// zichtlijnen/balletjes/bogen boven 500m schaal — dus "zelfde iconen en werkwijze".
function _swRenderNearbyMap(body) {
  body.appendChild(_swTitle('Wat is hier al bekend?'));
  body.appendChild(_swSubtitle('Waarnemingen, vallen, lokpotten, nesten en vliegrichtingen in de buurt. Tik op een icoon voor details.'));

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;flex:1;min-height:380px;border-radius:14px';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'sw-nearby-map';
  mapDiv.style.cssText = 'width:100%;height:100%;min-height:380px;border-radius:14px;overflow:hidden;border:2px solid #cbd5e1';
  mapWrap.appendChild(mapDiv);
  body.appendChild(mapWrap);

  const statusEl = document.createElement('div');
  statusEl.style.cssText = 'font-size:13px;color:#94a3b8;text-align:center;min-height:16px';
  statusEl.textContent = _isDemoAccount() ? '' : '🔄 Locatie zoeken…';
  body.appendChild(statusEl);

  const startCenter = map ? map.getCenter() : L.latLng(52.1, 5.3);
  const nMap = L.map('sw-nearby-map', { zoomControl: true, attributionControl: false }).setView(startCenter, 15);
  _createPreviewTileLayers().addTo(nMap);
  // Fix 283: eigen startBallPane, net als de hoofdkaart (Fix 253/266/270) — zodat de
  // balletjes bij het begin van een zichtlijn ook hier nooit klikken op het icoon eronder
  // kunnen blokkeren.
  nMap.createPane('startBallPane');
  const previewBallPaneEl = nMap.getPane('startBallPane');
  previewBallPaneEl.style.zIndex = 550;
  previewBallPaneEl.style.pointerEvents = 'none';
  setTimeout(() => nMap.invalidateSize(), 60);

  // Fix 283: iconen zoom-afhankelijk maken op het éigen zoomniveau van déze kaart
  // (i.p.v. altijd het zoomniveau van de — hier onzichtbare — hoofdkaart), zodat in- en
  // uitzoomen hier precies hetzelfde gedrag geeft als in expert-modus.
  const markerClones = [];
  allMarkers.forEach(m => {
    const meta = m._meta || {};
    if (!markersGroup.hasLayer(m)) return; // respecteer actieve filters
    const ll = m.getLatLng();
    const clone = L.marker(ll, { icon: getIconForMarker(meta, nMap.getZoom()) }).addTo(nMap);
    // Fix 218: tik opent het volledige (alleen-lezen) eigenschappen-scherm — zelfde als
    // in expert-modus — zodat je meer ziet dan alleen de datum: aantal, opmerking, foto,
    // eventuele bron (GBIF/waarneming.nl), enz.
    clone.on('click', () => {
      openPropModal({ type: meta.type, init: { ...meta, _latlng: ll }, readOnly: true, onSave: null });
    });
    markerClones.push({ clone, meta });
  });

  // Fix 283: zelfde regel als op de hoofdkaart (Fix 269/270/272) — het startballetje van
  // een zichtlijn toont alleen als het bijbehorende lokpot-icoon zelf niet zichtbaar is
  // (anders staat het balletje overbodig bovenop het icoon).
  const visiblePotIds = _computeVisiblePotIds();
  const lineClones = [];
  allLines.forEach(l => {
    const latlngs = l.getLatLngs ? l.getLatLngs() : null;
    if (!latlngs || latlngs.length !== 2) return;
    const meta = l._meta || {};
    const color = meta.color || '#ffcc00';
    const line = L.polyline(latlngs, { color, weight: _getLineWeight() }).addTo(nMap);
    const w = _getLineWeight();
    const r = w * 2 * 3; // zelfde formule als _syncLineStartBall()
    const ball = L.circleMarker(latlngs[0], {
      radius: r, color, weight: 0, fillColor: color, fillOpacity: 1, interactive: false, pane: 'startBallPane'
    });
    if (!visiblePotIds.has(meta.potId)) ball.addTo(nMap);
    lineClones.push({ line, ball, meta });
    const sm = l._sector?._meta;
    if (sm) {
      const sector = createSectorLayer({
        id: 'preview_' + sm.id, pot: sm.pot, distance: sm.distance, color: sm.color || color,
        bearing: sm.bearing, rInner: sm.rInner, rOuter: sm.rOuter,
        angleLeft: sm.angleLeft, angleRight: sm.angleRight, steps: sm.steps || 36
      });
      sector.setStyle({ fillOpacity: _getSectorOpacity() });
      sector.addTo(nMap);
      lineClones[lineClones.length - 1].sector = sector;
    }
  });

  // Fix 283: zelfde "verberg boven 500m"-regel als de hoofdkaart (Fix 241/250) — en het
  // balletje mag alleen terugkomen als het ook origineel zichtbaar hoorde te zijn
  // (potje-icoon niet zichtbaar).
  const _ballShouldShow = new Map();
  lineClones.forEach(({ ball, meta }) => _ballShouldShow.set(ball, !visiblePotIds.has(meta.potId)));
  const _refreshScale = () => {
    const showLines = _scaleMetersForMap(nMap) < LINES_MAX_SCALE_M;
    lineClones.forEach(({ line, ball, sector }) => {
      line.setStyle({ opacity: showLines ? 1 : 0 });
      const wantBall = showLines && _ballShouldShow.get(ball);
      const inB = nMap.hasLayer(ball);
      if (wantBall && !inB) ball.addTo(nMap);
      if (!wantBall && inB) nMap.removeLayer(ball);
      if (sector) sector.setStyle({ fillOpacity: showLines ? _getSectorOpacity() : 0 });
    });
  };
  const _refreshIcons = () => {
    const z = nMap.getZoom();
    markerClones.forEach(({ clone, meta }) => clone.setIcon(getIconForMarker(meta, z)));
  };
  nMap.on('zoomend moveend', _refreshScale);
  nMap.on('zoomend', _refreshIcons);
  _refreshScale();

  // Fix 363: je laatste melding licht ook op deze kaart op (max 10 min), en de kaart opent erop
  const _hl = _newHlCurrent();
  let _hlLL = null;
  if (_hl) {
    const mc = markerClones.find(c => c.meta?.id === _hl.id), lc = lineClones.find(c => c.meta?.id === _hl.id);
    _hlLL = mc ? mc.clone.getLatLng() : (lc ? lc.line.getLatLngs()[1] : null);
    if (_hlLL) {
      let parts = [];
      const draw = () => {
        parts.forEach(x => nMap.removeLayer(x));
        if (Date.now() >= _hl.until) { parts = []; return; }
        const o = mc?.clone.options.icon?.options || {};
        const dy = (mc && Array.isArray(o.iconSize) && Array.isArray(o.iconAnchor)) ? Math.round(o.iconSize[1] / 2 - o.iconAnchor[1]) : 0;
        parts = _makeNewHalo(_hlLL, dy); parts.forEach(x => x.addTo(nMap));
      };
      draw(); nMap.on('zoomend', draw);
      setTimeout(draw, Math.max(0, _hl.until - Date.now()) + 50);
      nMap.setView(_hlLL, 17);
    }
  }

  // Fix 221: voor het demo-account geen GPS gebruiken — anders centreert de kaart op de
  // échte locatie van de tester i.p.v. binnen het toegewezen demo-gebied te blijven.
  if (navigator.geolocation && !_isDemoAccount()) {
    navigator.geolocation.getCurrentPosition(pos => {
      const userLL = L.latLng(pos.coords.latitude, pos.coords.longitude);
      L.circleMarker(userLL, { radius: 8, color: '#2563eb', weight: 2, fillColor: '#60a5fa', fillOpacity: 0.9 }).addTo(nMap).bindPopup('📍 Jouw locatie');
      if (!_hlLL) nMap.setView(userLL, 16); // Fix 363: met een nieuwe melding blijft de kaart daarop
      statusEl.textContent = '';
    }, () => { statusEl.textContent = '⚠️ Kon geen locatie vinden — kaart toont het laatst bekeken gebied.'; }, { enableHighAccuracy: true, timeout: 8000 });
  } else {
    statusEl.textContent = '';
  }

  body.appendChild(_swBigButton('Terug', '⬅️', () => _swBack(), 'border-color:#0aa879'));
}

function _swRenderLocation(body) {
  body.appendChild(_swTitle('Waar is dit?'));
  const statusEl = document.createElement('div');
  statusEl.style.cssText = 'font-size:15px;color:#475569;min-height:20px';
  if (_isDemoAccount()) {
    // Fix 221: GPS uitgeschakeld voor het demo-account — anders zou testdata op de
    // WERKELIJKE locatie van de tester terechtkomen, mogelijk buiten (of zelfs binnen,
    // en dan niet meer te onderscheiden van) de gebieden waar dit demo-account voor bedoeld is.
    body.appendChild(_swSubtitle('Demo-account: wijs de plek zelf aan binnen het demo-gebied.'));
    body.appendChild(_swBigButton('Ik wijs het zelf aan op de kaart', '🗺️', () => _swGoto('location_map'), 'border-color:#0aa879'));
    body.appendChild(statusEl);
    return;
  }
  body.appendChild(_swSubtitle('Sta je er nu bij? Gebruik dan gewoon je huidige locatie.'));
  body.appendChild(_swBigButton('Gebruik mijn huidige locatie', '📍', () => {
    statusEl.textContent = '🔄 Locatie zoeken…';
    if (!navigator.geolocation) { statusEl.textContent = '⚠️ Geen locatie beschikbaar op dit toestel — wijs de plek zelf aan.'; return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        _sw.latlng = L.latLng(pos.coords.latitude, pos.coords.longitude);
        _sw.address = null;
        _swGoto('location_confirm');
        _swLookupAddress(_sw.latlng).then(addr => { _sw.address = addr; if (_sw.current === 'location_confirm') _swRender(); });
      },
      () => { statusEl.textContent = '⚠️ Kon geen locatie vinden. Wijs de plek zelf aan op de kaart.'; },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  }, 'border-color:#0aa879'));
  body.appendChild(_swBigButton('Ik wijs het zelf aan op de kaart', '🗺️', () => _swGoto('location_map')));
  body.appendChild(statusEl);
}

function _swRenderLocationConfirm(body) {
  body.appendChild(_swTitle('Klopt deze locatie?'));
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border:2px solid #0aa879;border-radius:14px;padding:18px;font-size:17px;color:#0f172a;display:flex;gap:12px;align-items:flex-start';
  const addrTxt = _sw.address || (_sw.latlng ? `${_sw.latlng.lat.toFixed(5)}, ${_sw.latlng.lng.toFixed(5)}` : '📍 adres ophalen…');
  card.innerHTML = `<span style="font-size:26px;flex:0 0 auto">📍</span><span>${escHtml(addrTxt)}</span>`;
  body.appendChild(card);
  if (_sw.latlng && !_inArea(_sw.latlng)) { // Fix 304: GPS-plek ver buiten het gebied
    const warn = document.createElement('div');
    warn.style.cssText = 'background:#fee2e2;border:2px solid #dc2626;border-radius:14px;padding:14px;font-size:15px;color:#7f1d1d';
    warn.textContent = _areaMsg();
    body.appendChild(warn);
  } else
  body.appendChild(_swBigButton('Ja, dit is de juiste plek', '✅', () => _swGoto('detail'), 'border-color:#0aa879;background:#0aa879;color:#fff'));
  body.appendChild(_swBigButton('Nee, ik wijs het zelf aan', '🗺️', () => _swGoto('location_map')));
}

function _swRenderLocationMap(body) {
  body.appendChild(_swTitle('Wijs de plek aan'));
  body.appendChild(_swSubtitle('Schuif de kaart tot de pin op de juiste plek staat.'));
  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;height:340px;flex:0 0 auto;border-radius:14px';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'sw-pick-map';
  mapDiv.style.cssText = 'width:100%;height:100%;border-radius:14px;overflow:hidden;border:2px solid #cbd5e1';
  mapWrap.appendChild(mapDiv);
  const pin = document.createElement('div');
  pin.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:38px;'
    + 'pointer-events:none;z-index:1000;filter:drop-shadow(0 2px 3px rgba(0,0,0,.4))';
  pin.textContent = '📍';
  mapWrap.appendChild(pin);
  body.appendChild(mapWrap);

  const startCenter = _sw.latlng || (map ? map.getCenter() : L.latLng(52.1, 5.3));
  const pickMap = L.map('sw-pick-map', { zoomControl: true, attributionControl: false }).setView(startCenter, _sw.latlng ? 17 : 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(pickMap);
  setTimeout(() => pickMap.invalidateSize(), 60);
  if (!_sw.latlng && navigator.geolocation && !_isDemoAccount()) {
    navigator.geolocation.getCurrentPosition(pos => { pickMap.setView([pos.coords.latitude, pos.coords.longitude], 17); }, () => {}, { timeout: 8000 });
  }

  body.appendChild(_swBigButton('Bevestig deze plek', '✅', () => {
    const center = pickMap.getCenter();
    if (!_inArea(center)) { _showAreaBlocked(); return; } // Fix 304
    _sw.latlng = center;
    _sw.address = null;
    _swGoto('detail');
    _swLookupAddress(center).then(addr => { _sw.address = addr; });
  }, 'border-color:#0aa879;background:#0aa879;color:#fff'));
}

function _swRenderDetail(body) {
  if (_sw.type === 'hoornaar') return _swRenderDetailAantal(body);
  if (_sw.type === 'val')      return _swRenderDetailValtype(body);
  if (_sw.type === 'nest')     return _swRenderDetailNesttype(body);
  _swGoto('note'); // lokpot: geen extra vraag meer nodig (zender-vraag verwijderd)
}
function _swRenderDetailAantal(body) {
  body.appendChild(_swTitle('Hoeveel hoornaars zag je?'));
  let n = _sw.detail.aantal || 1;
  const counter = document.createElement('div');
  counter.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:26px;margin:14px 0';
  counter.innerHTML = `
    <button type="button" id="sw-aantal-min" style="width:58px;height:58px;border-radius:50%;border:2px solid #cbd5e1;background:#fff;font-size:30px;cursor:pointer;line-height:1">−</button>
    <div id="sw-aantal-val" style="font-size:42px;font-weight:800;min-width:64px;text-align:center">${n}</div>
    <button type="button" id="sw-aantal-plus" style="width:58px;height:58px;border-radius:50%;border:2px solid #cbd5e1;background:#fff;font-size:30px;cursor:pointer;line-height:1">+</button>`;
  body.appendChild(counter);
  const valEl = counter.querySelector('#sw-aantal-val');
  counter.querySelector('#sw-aantal-min').addEventListener('click', () => { n = Math.max(1, n - 1); valEl.textContent = n; });
  counter.querySelector('#sw-aantal-plus').addEventListener('click', () => { n = n + 1; valEl.textContent = n; });
  body.appendChild(_swBigButton('Volgende', '➡️', () => { _sw.detail.aantal = n; _swGoto('note'); }, 'border-color:#0aa879;background:#0aa879;color:#fff'));
}
function _swRenderDetailValtype(body) {
  body.appendChild(_swTitle('Wat voor val heb je geplaatst?'));
  VAL_TYPES.forEach(([val, label, icon]) => { // Fix 340: gedeelde lijst
    body.appendChild(_swBigButton(label, icon, () => { _sw.detail.valtype = val; _swGoto('note'); }));
  });
}
function _swRenderDetailNesttype(body) {
  body.appendChild(_swTitle('Wat voor nest is het?'));
  body.appendChild(_swSubtitle('Weet je het niet zeker? Kies gewoon je beste inschatting.'));
  [['embryonaal', 'Embryonaal — klein, net begonnen', '🥚'],
   ['primair', 'Primair — laag bij de grond', '🪺'],
   ['secundair', 'Secundair — hoog, in een boom', '🌳'],
   ['verlaten', 'Verlaten — leeg nest', '👻']].forEach(([val, label, icon]) => {
    body.appendChild(_swBigButton(label, icon, () => { _sw.detail.nesttype = val; _swGoto('note'); }));
  });
}

// ── Fix 210: "Hoornaar gemerkt bij een lokpot" — mini-wizard rond het bestaande
// zichtlijn/sector-datamodel (potId, kleur, richting, afstand), zodat het resultaat
// identiek is aan een zichtlijn die via het expert-contextmenu wordt aangemaakt. ──

function _swBearingToLabel(deg) {
  const d = ((deg % 360) + 360) % 360;
  const dirs = ['N','NNO','NO','ONO','O','OZO','ZO','ZZO','Z','ZZW','ZW','WZW','W','WNW','NW','NNW'];
  return dirs[Math.round(d / 22.5) % 16];
}

function _swRenderPotPick(body) {
  body.appendChild(_swTitle('Bij welk potje zag je de hoornaar?'));
  body.appendChild(_swSubtitle('Tik op het potje op de kaart. Bestaande vliegrichtingen zie je er meteen bij.'));

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;flex:1;min-height:320px;border-radius:14px';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'sw-pot-map';
  mapDiv.style.cssText = 'width:100%;height:100%;min-height:320px;border-radius:14px;overflow:hidden;border:2px solid #cbd5e1';
  mapWrap.appendChild(mapDiv);
  body.appendChild(mapWrap);

  const infoEl = document.createElement('div');
  infoEl.style.cssText = 'font-size:14px;color:#475569;min-height:20px;text-align:center';
  body.appendChild(infoEl);

  const confirmBtn = _swBigButton('Ga verder met dit potje', '➡️', () => {
    if (!_sw.potMarker) return;
    _sw.latlng = _sw.potMarker.getLatLng();
    _swGoto('gemerkt_color');
  }, 'border-color:#0aa879;background:#0aa879;color:#fff');
  confirmBtn.style.display = 'none';
  body.appendChild(confirmBtn);

  const flightsBtn = _swBigButton('Vliegrichtingen van dit potje bekijken', '👀', () => {
    if (!_sw.potMarker) return;
    _swGoto('pot_flights');
  }, '');
  flightsBtn.style.display = 'none';
  body.appendChild(flightsBtn);

  const center = map ? map.getCenter() : L.latLng(52.1, 5.3);
  const potMap = L.map('sw-pot-map', { zoomControl: true, attributionControl: false }).setView(center, 16);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(potMap);
  setTimeout(() => potMap.invalidateSize(), 60);

  const pots = allMarkers.filter(m => (m._meta || {}).type === 'lokpot');
  const bounds = [];
  let selectedCircle = null;

  pots.forEach(potMarker => {
    const ll = potMarker.getLatLng();
    bounds.push(ll);
    const potId = potMarker._meta?.potId;
    // Bestaande vliegrichtingen + het bijbehorende zoekgebied (kwart cirkel) alvast tonen
    allLines.filter(l => (l._meta || {}).potId === potId).forEach(l => {
      const latlngs = l.getLatLngs ? l.getLatLngs() : null;
      if (latlngs && latlngs.length === 2) {
        L.polyline(latlngs, { color: l._meta?.color || '#ffcc00', weight: 2, opacity: 0.85 }).addTo(potMap);
      }
      const sm = l._sector?._meta;
      if (sm) {
        createSectorLayer({
          id: 'preview_' + sm.id, pot: sm.pot, distance: sm.distance, color: sm.color || l._meta?.color || '#ffcc00',
          bearing: sm.bearing, rInner: sm.rInner, rOuter: sm.rOuter,
          angleLeft: 30, angleRight: 30, steps: sm.steps || 36
        }).addTo(potMap);
      }
    });
    const circle = L.circleMarker(ll, { radius: 12, color: '#78350f', weight: 2, fillColor: '#f59e0b', fillOpacity: 0.9 }).addTo(potMap);
    circle.on('click', () => {
      _sw.potMarker = potMarker;
      if (selectedCircle) selectedCircle.setStyle({ color: '#78350f', fillColor: '#f59e0b' });
      circle.setStyle({ color: '#0aa879', fillColor: '#0aa879' });
      selectedCircle = circle;
      const note = potMarker._meta?.note || '';
      infoEl.textContent = '';
      const _ic = document.createElement('span');
      _ic.style.cssText = 'display:inline-block;vertical-align:middle;margin-right:6px';
      _ic.innerHTML = iconHtml('lokpot', 18);
      infoEl.append(_ic, 'Potje geselecteerd' + (note ? ' — ' + note : ''));
      confirmBtn.style.display = 'flex';
      flightsBtn.style.display = 'flex';
    });
  });

  if (bounds.length) potMap.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
  else infoEl.textContent = '⚠️ Geen lokpotten gevonden in dit gebied.';

  // Fix 212/221: centreer op de huidige locatie i.p.v. uit te zoomen naar ALLE potjes in de zone —
  // zo zie je meteen het dichtstbijzijnde potje, ook als er potjes ver weg in hetzelfde gebied staan.
  // Voor het demo-account NIET doen: dat zou de kaart naar de échte locatie van de tester
  // verplaatsen, mogelijk ver buiten (of verwarrend middenin) het toegewezen demo-gebied.
  if (navigator.geolocation && !_isDemoAccount()) {
    navigator.geolocation.getCurrentPosition(pos => {
      const userLL = L.latLng(pos.coords.latitude, pos.coords.longitude);
      L.circleMarker(userLL, { radius: 7, color: '#2563eb', weight: 2, fillColor: '#60a5fa', fillOpacity: 0.9 }).addTo(potMap);
      potMap.setView(userLL, 16);
    }, () => {}, { enableHighAccuracy: true, timeout: 8000 });
  }
}

function _swRenderGemerktColor(body) {
  body.appendChild(_swTitle('Welke kleur is de markering?'));
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:12px';
  SW_MARK_COLORS.forEach(([hex, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const borderCol = (hex === '#ffffff') ? '#cbd5e1' : hex;
    btn.style.cssText = `padding:18px 10px;border-radius:14px;border:3px solid ${borderCol};background:#fff;`
      + 'display:flex;flex-direction:column;align-items:center;gap:8px;cursor:pointer;font-size:15px;font-weight:700;color:#0f172a';
    btn.innerHTML = `<span style="width:36px;height:36px;border-radius:50%;background:${hex};border:2px solid #cbd5e1"></span><span>${label}</span>`;
    btn.addEventListener('click', () => { _sw.detail.color = hex; _swGoto('gemerkt_direction'); });
    grid.appendChild(btn);
  });
  body.appendChild(grid);
}

function _swRenderGemerktDirection(body) {
  body.appendChild(_swTitle('Welke richting vloog hij op?'));
  body.appendChild(_swSubtitle('Vanaf het potje gezien.'));
  body.appendChild(_swBigButton('Gebruik kompas', '🧭', () => _swGoto('gemerkt_compass'), 'border-color:#0aa879'));
  body.appendChild(_swBigButton('Wijs op de kaart aan', '🗺️', () => _swGoto('gemerkt_direction_map')));
}

function _swRenderGemerktCompass(body) {
  body.appendChild(_swTitle('Richt de telefoon op de vliegrichting'));
  body.appendChild(_swSubtitle('Houd hem plat, bovenkant wijst dezelfde kant op als de hoornaar vloog.'));
  const statusEl = document.createElement('div');
  statusEl.style.cssText = 'font-size:17px;color:#0f172a;font-weight:700;text-align:center;min-height:26px';
  statusEl.textContent = 'Klaar? Start de meting.';
  body.appendChild(statusEl);

  const startBtn = _swBigButton('Start meting (3 sec)', '🧭', () => {
    startBtn.disabled = true; startBtn.style.opacity = '0.6';
    const doMeasure = () => {
      _swMeasureCompass(3,
        (remaining) => { statusEl.textContent = `Meten… ${remaining}s`; },
        (heading) => {
          startBtn.disabled = false; startBtn.style.opacity = '1';
          if (heading == null) { statusEl.textContent = '⚠️ Geen kompasdata — probeer opnieuw.'; return; }
          _sw.detail.bearing = heading;
          _swGoto('gemerkt_time');
        }
      );
    };
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then(state => {
        if (state === 'granted') doMeasure();
        else { statusEl.textContent = '⚠️ Geen toestemming voor kompas.'; startBtn.disabled = false; startBtn.style.opacity = '1'; }
      }).catch(() => { startBtn.disabled = false; startBtn.style.opacity = '1'; });
    } else {
      doMeasure();
    }
  }, 'border-color:#0aa879;background:#0aa879;color:#fff');
  body.appendChild(startBtn);
}

// Fix 216: losse, module-brede kopie — de bestaande circularMean() zit genest binnen
// _openSightLineModal (expert-modus) en was daardoor niet bereikbaar vanuit de wizard.
// Gevolg: zodra het kompas metingen binnenkreeg, crashte de berekening stil (ReferenceError
// in een setInterval-callback, dus geen zichtbare foutmelding) en kwam de wizard nooit verder.
function _swCircularMean(angles) {
  let sinSum = 0, cosSum = 0;
  for (const a of angles) {
    sinSum += Math.sin(a * Math.PI / 180);
    cosSum += Math.cos(a * Math.PI / 180);
  }
  const mean = Math.atan2(sinSum / angles.length, cosSum / angles.length) * 180 / Math.PI;
  return ((mean % 360) + 360) % 360;
}

function _swMeasureCompass(durationSec, onProgress, onDone) {
  const readings = [];
  let remaining = durationSec;
  const stop = _startLiveHeading((h) => { readings.push(h); });
  onProgress(remaining);
  const timer = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(timer);
      stop();
      if (!readings.length) { onDone(null); return; }
      const avg = _swCircularMean(readings);
      const offset = _isCompassOffsetEnabled() ? _getCompassOffsetLocal() : 0;
      onDone(Math.round((avg + offset + 360) % 360));
    } else {
      onProgress(remaining);
    }
  }, 1000);
}

function _swRenderGemerktDirectionMap(body) {
  body.appendChild(_swTitle('Wijs de richting aan'));
  body.appendChild(_swSubtitle('Tik op de kaart in de richting die de hoornaar op vloog.'));

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;flex:1;min-height:300px;border-radius:14px';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'sw-dir-map';
  mapDiv.style.cssText = 'width:100%;height:100%;min-height:300px;border-radius:14px;overflow:hidden;border:2px solid #cbd5e1';
  mapWrap.appendChild(mapDiv);
  body.appendChild(mapWrap);

  let pickedBearing = null;
  const confirmBtn = _swBigButton('Bevestig deze richting', '✅', () => {
    if (pickedBearing == null) return;
    _sw.detail.bearing = pickedBearing;
    _swGoto('gemerkt_time');
  }, 'border-color:#0aa879;background:#0aa879;color:#fff');
  confirmBtn.style.display = 'none';
  body.appendChild(confirmBtn);

  const pot = _sw.latlng;
  const dirMap = L.map('sw-dir-map', { zoomControl: true, attributionControl: false }).setView(pot, 16);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(dirMap);
  setTimeout(() => dirMap.invalidateSize(), 60);
  L.circleMarker(pot, { radius: 9, color: '#78350f', weight: 2, fillColor: '#f59e0b', fillOpacity: 1 }).addTo(dirMap);

  let guideLine = null;
  dirMap.on('click', (e) => {
    pickedBearing = bearingBetween(pot, e.latlng);
    if (guideLine) dirMap.removeLayer(guideLine);
    guideLine = L.polyline([pot, e.latlng], { color: _sw.detail.color || '#ff6600', weight: 3, dashArray: '6 6' }).addTo(dirMap);
    confirmBtn.style.display = 'flex';
  });
}

function _swRenderGemerktTime(body) {
  body.appendChild(_swTitle('Hoe lang vloog hij (heen + terug)?'));
  body.appendChild(_swSubtitle('Start zodra hij wegvliegt, stop zodra hij terugkomt bij het potje.'));

  let seconds = 0, running = false, timer = null;
  const display = document.createElement('div');
  display.style.cssText = 'font-size:56px;font-weight:800;text-align:center;color:#0f172a;font-variant-numeric:tabular-nums;cursor:pointer';
  display.title = 'Tik om de tijd zelf in te typen';
  display.textContent = '0:00';
  body.appendChild(display);

  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:12px';
  const startBtn = document.createElement('button');
  startBtn.type = 'button'; startBtn.textContent = '▶️ Start';
  startBtn.style.cssText = 'flex:1;padding:20px;border-radius:14px;border:none;background:#0aa879;color:#fff;font-size:18px;font-weight:700;cursor:pointer';
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button'; stopBtn.textContent = '⏹ Stop'; stopBtn.disabled = true;
  stopBtn.style.cssText = 'flex:1;padding:20px;border-radius:14px;border:2px solid #cbd5e1;background:#fff;color:#0f172a;font-size:18px;font-weight:700;cursor:pointer;opacity:0.5';
  btnRow.appendChild(startBtn); btnRow.appendChild(stopBtn);
  body.appendChild(btnRow);

  const fmtT = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const useSeconds = (s) => {
    _sw.detail.flightSeconds = s;
    _sw.detail.distance = Math.max(1, Math.round(s / (_flightSecondsPerMeter || 0.6)));
    _swGoto('gemerkt_time_confirm');
  };
  startBtn.addEventListener('click', () => {
    if (running) return; running = true;
    startBtn.disabled = true; startBtn.style.opacity = '0.5';
    stopBtn.disabled = false; stopBtn.style.opacity = '1';
    timer = setInterval(() => { seconds++; display.textContent = fmtT(seconds); }, 1000);
  });
  stopBtn.addEventListener('click', () => {
    if (!running) return; running = false; clearInterval(timer);
    stopBtn.disabled = true; stopBtn.style.opacity = '0.5';
    setTimeout(() => useSeconds(seconds), 400);
  });

  // Handmatige invoer — ook bruikbaar als de stopwatch niet gebruikt is (bv. tijd al genoteerd)
  body.appendChild(_swSubtitle('Of typ de tijd zelf in (minuten : seconden):'));
  const manualRow = document.createElement('div');
  manualRow.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:8px';
  const minInp = document.createElement('input');
  minInp.type = 'number'; minInp.min = '0'; minInp.placeholder = 'min';
  minInp.style.cssText = 'width:80px;padding:12px;border:2px solid #cbd5e1;border-radius:10px;font-size:20px;text-align:center';
  const sep = document.createElement('span'); sep.textContent = ':'; sep.style.cssText = 'font-size:24px;font-weight:800;color:#64748b';
  const secInp = document.createElement('input');
  secInp.type = 'number'; secInp.min = '0'; secInp.max = '59'; secInp.placeholder = 'sec';
  secInp.style.cssText = 'width:80px;padding:12px;border:2px solid #cbd5e1;border-radius:10px;font-size:20px;text-align:center';
  manualRow.appendChild(minInp); manualRow.appendChild(sep); manualRow.appendChild(secInp);
  body.appendChild(manualRow);
  body.appendChild(_swBigButton('Gebruik deze tijd', '➡️', () => {
    const m = parseInt(minInp.value, 10) || 0;
    const s = parseInt(secInp.value, 10) || 0;
    const total = m * 60 + s;
    if (total <= 0) { minInp.focus(); return; }
    if (running) { clearInterval(timer); }
    useSeconds(total);
  }, 'border-color:#0aa879;background:#0aa879;color:#fff'));

  // Tik op de grote tijd-weergave om die ook meteen als invoer over te nemen
  display.addEventListener('click', () => {
    if (running) return;
    minInp.value = Math.floor(seconds / 60);
    secInp.value = seconds % 60;
    minInp.focus();
  });
}

function _swRenderGemerktTimeConfirm(body) {
  body.appendChild(_swTitle('Klopt deze afstand?'));
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border:2px solid #0aa879;border-radius:14px;padding:22px;text-align:center';
  card.innerHTML = `<div style="font-size:15px;color:#64748b">Vliegtijd: ${_sw.detail.flightSeconds || 0} sec</div>`
    + `<div id="sw-dist-val" style="font-size:40px;font-weight:800;color:#0f172a;margin-top:6px">${_sw.detail.distance} m</div>`;
  body.appendChild(card);
  body.appendChild(_swBigButton('Ja, dat klopt', '✅', () => _swGoto('note'), 'border-color:#0aa879;background:#0aa879;color:#fff'));

  body.appendChild(_swSubtitle('Klopt het niet helemaal? Pas de afstand hier aan:'));
  const adjustWrap = document.createElement('div');
  adjustWrap.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:16px';
  const distValEl = card.querySelector('#sw-dist-val');
  const minus = document.createElement('button'); minus.type = 'button'; minus.textContent = '−10 m';
  minus.style.cssText = 'padding:14px 18px;border-radius:10px;border:2px solid #cbd5e1;background:#fff;font-size:15px;font-weight:700;cursor:pointer';
  const plus = document.createElement('button'); plus.type = 'button'; plus.textContent = '+10 m';
  plus.style.cssText = 'padding:14px 18px;border-radius:10px;border:2px solid #cbd5e1;background:#fff;font-size:15px;font-weight:700;cursor:pointer';
  minus.addEventListener('click', () => { _sw.detail.distance = Math.max(10, _sw.detail.distance - 10); distValEl.textContent = `${_sw.detail.distance} m`; });
  plus.addEventListener('click', () => { _sw.detail.distance = _sw.detail.distance + 10; distValEl.textContent = `${_sw.detail.distance} m`; });
  adjustWrap.appendChild(minus); adjustWrap.appendChild(plus);
  body.appendChild(adjustWrap);
  body.appendChild(_swBigButton('Verder met deze afstand', '➡️', () => _swGoto('note')));
}

function _swRenderPotFlights(body) {
  body.appendChild(_swTitle('Vliegrichtingen van dit potje'));
  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;flex:1;min-height:360px;border-radius:14px';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'sw-flights-map';
  mapDiv.style.cssText = 'width:100%;height:100%;min-height:360px;border-radius:14px;overflow:hidden;border:2px solid #cbd5e1';
  mapWrap.appendChild(mapDiv);
  body.appendChild(mapWrap);

  const potMarker = _sw.potMarker;
  if (!potMarker) { body.appendChild(_swBigButton('Terug', '⬅️', () => _swBack(), 'border-color:#0aa879')); return; }
  const pot = potMarker.getLatLng();
  const fMap = L.map('sw-flights-map', { zoomControl: true, attributionControl: false }).setView(pot, 16);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(fMap);
  setTimeout(() => fMap.invalidateSize(), 60);
  L.circleMarker(pot, { radius: 9, color: '#78350f', weight: 2, fillColor: '#f59e0b', fillOpacity: 1 }).addTo(fMap);
  const potId = potMarker._meta?.potId;
  const bounds = [pot];
  allLines.filter(l => (l._meta || {}).potId === potId).forEach(l => {
    const latlngs = l.getLatLngs();
    if (latlngs && latlngs.length === 2) { L.polyline(latlngs, { color: l._meta?.color || '#ffcc00', weight: 3 }).addTo(fMap); bounds.push(latlngs[1]); }
    const sm = l._sector?._meta;
    if (sm) {
      createSectorLayer({
        id: 'preview_' + sm.id, pot: sm.pot, distance: sm.distance, color: sm.color || l._meta?.color || '#ffcc00',
        bearing: sm.bearing, rInner: sm.rInner, rOuter: sm.rOuter,
        angleLeft: 30, angleRight: 30, steps: sm.steps || 36
      }).addTo(fMap);
    }
  });
  fMap.fitBounds(bounds, { padding: [40, 40], maxZoom: 18 });
  body.appendChild(_swBigButton('Terug naar potje kiezen', '⬅️', () => _swBack(), 'border-color:#0aa879'));
}

function _swRenderNote(body) {
  body.appendChild(_swTitle('Nog iets toevoegen?'));
  body.appendChild(_swSubtitle('Optioneel — mag ook leeg blijven.'));
  const ta = document.createElement('textarea');
  ta.maxLength = 5000; // Fix 296
  ta.value = _sw.note || '';
  ta.placeholder = 'Bijvoorbeeld: bij de grote eik naast het tuinhek';
  ta.style.cssText = 'width:100%;min-height:110px;padding:12px;border:2px solid #cbd5e1;border-radius:12px;font-size:16px;box-sizing:border-box;font-family:inherit';
  body.appendChild(ta);
  body.appendChild(_swBigButton('Volgende', '➡️', () => { _sw.note = ta.value.trim(); _swGoto('photo'); }, 'border-color:#0aa879;background:#0aa879;color:#fff'));
}

// Fix 212: optionele foto — compressie gebeurt lokaal (canvas) vóór het uploaden,
// zodat mobiele foto's (vaak 3-8 MB) niet onnodig veel opslag/data verbruiken.
function _compressImageFile(file, maxDim = 1280, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale); height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Compressie mislukt')), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Kon afbeelding niet laden')); };
    img.src = url;
  });
}
async function _saveActionPhoto(file, actionId) {
  console.log('[foto] compressie starten…', file.name, file.size, 'bytes');
  const blob = await Promise.race([
    _compressImageFile(file),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Foto verwerken duurde te lang (10s)')), 10000)),
  ]);
  console.log('[foto] compressie klaar, upload starten…', blob.size, 'bytes');
  const path = `action-photos/${actionId}.jpg`;
  const url = await uploadActionPhoto(blob, path);
  console.log('[foto] upload klaar:', url);
  return { url, path };
}

function _swRenderPhoto(body) {
  body.appendChild(_swTitle('Foto toevoegen?'));
  body.appendChild(_swSubtitle('Optioneel — mag ook overgeslagen worden. Zichtbaar voor alle vrijwilligers, dus liever geen mensen of kentekens in beeld.'));

  const preview = document.createElement('div');
  preview.style.cssText = 'display:flex;justify-content:center';
  if (_sw.photoFile) {
    const img = document.createElement('img');
    img.src = URL.createObjectURL(_sw.photoFile);
    img.style.cssText = 'max-width:100%;max-height:220px;border-radius:12px;border:2px solid #cbd5e1';
    preview.appendChild(img);
  }
  body.appendChild(preview);

  const fileInp = document.createElement('input');
  fileInp.type = 'file'; fileInp.accept = 'image/*'; fileInp.setAttribute('capture', 'environment');
  fileInp.style.display = 'none';
  body.appendChild(fileInp);

  const pickBtn = _swBigButton(_sw.photoFile ? 'Andere foto kiezen' : 'Maak of kies een foto', '📷', () => fileInp.click(), 'border-color:#0aa879');
  body.appendChild(pickBtn);

  fileInp.addEventListener('change', () => {
    const file = fileInp.files?.[0];
    if (!file) return;
    _sw.photoFile = file;
    _swRender(); // stap opnieuw tekenen met de gekozen foto als voorbeeld
  });

  body.appendChild(_swBigButton('Volgende', '➡️', () => _swGoto('confirm'), 'border-color:#0aa879;background:#0aa879;color:#fff'));
}

function _swRenderConfirm(body) {
  body.appendChild(_swTitle('Klopt dit?'));
  const meta = SW_TYPES[_sw.type];
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border-radius:14px;border:2px solid #e2e8f0;padding:18px;display:flex;flex-direction:column;gap:10px;font-size:16px;color:#0f172a';
  let rows = `<div style="display:flex;gap:10px;align-items:center;font-size:19px;font-weight:800"><span style="font-size:28px">${meta.icon}</span>${meta.label}</div>`;
  if (_sw.type !== 'gemerkt') rows += `<div>📍 ${escHtml(_sw.address) || (_sw.latlng ? `${_sw.latlng.lat.toFixed(5)}, ${_sw.latlng.lng.toFixed(5)}` : '')}</div>`;
  if (_sw.type === 'hoornaar') rows += `<div>🔢 Aantal: ${_sw.detail.aantal || 1}</div>`;
  if (_sw.type === 'val')      rows += `<div style="display:flex;align-items:center;gap:6px">${iconHtml('val',20)} Type: ${escHtml(_sw.detail.valtype || '-')}</div>`;
  if (_sw.type === 'nest')     rows += `<div style="display:flex;align-items:center;gap:6px">${iconHtml('nest',20)} Type: ${escHtml(_sw.detail.nesttype || '-')}</div>`;
  if (_sw.type === 'gemerkt') {
    const potNote = _sw.potMarker?._meta?.note || '';
    rows += `<div style="display:flex;align-items:center;gap:6px">${iconHtml('lokpot',20)} Potje: ${escHtml(potNote) || `${_sw.latlng.lat.toFixed(5)}, ${_sw.latlng.lng.toFixed(5)}`}</div>`;
    rows += `<div style="display:flex;align-items:center;gap:8px">🎨 Kleur: <span style="width:18px;height:18px;border-radius:50%;background:${safeColor(_sw.detail.color)};border:1px solid #cbd5e1;display:inline-block"></span></div>`;
    rows += `<div>🧭 Richting: ${_swBearingToLabel(_sw.detail.bearing || 0)} (${Math.round(_sw.detail.bearing || 0)}°)</div>`;
    rows += `<div>📏 Afstand: ${_sw.detail.distance || 0} m</div>`;
  }
  if (_sw.note) rows += `<div>📝 ${escHtml(_sw.note)}</div>`;
  card.innerHTML = rows;
  if (_sw.photoFile) {
    const photoWrap = document.createElement('div');
    const img = document.createElement('img');
    img.src = URL.createObjectURL(_sw.photoFile);
    img.style.cssText = 'max-width:100%;max-height:160px;border-radius:10px;border:1px solid #e2e8f0;margin-top:4px';
    photoWrap.appendChild(img);
    card.appendChild(photoWrap);
  }
  body.appendChild(card);
  const saveBtn = _swBigButton('Opslaan', '✅', async () => {
    saveBtn.disabled = true; saveBtn.style.opacity = '0.6';
    const origLabel = saveBtn.querySelector('span:last-child');
    if (_sw.photoFile && origLabel) origLabel.textContent = 'Foto uploaden…';
    try { await _swSave(); _swGoto('success'); }
    catch (e) {
      saveBtn.disabled = false; saveBtn.style.opacity = '1';
      if (origLabel) origLabel.textContent = 'Opslaan';
      alert('Opslaan mislukt: ' + e.message);
    }
  }, 'border-color:#0aa879;background:#0aa879;color:#fff');
  body.appendChild(saveBtn);
}

async function _swSave() {
  let photo = null;
  if (_sw.photoFile) {
    try { photo = await _saveActionPhoto(_sw.photoFile, genId('photo')); }
    catch (e) { throw new Error('Foto uploaden mislukt: ' + e.message); }
  }
  if (_sw.type === 'gemerkt') return _swSaveGemerkt(photo);
  const vals = { date: nowISODate(), by: _currentDisplayName || '', note: _sw.note || '' };
  if (photo) { vals.photoUrl = photo.url; vals.photoPath = photo.path; }
  if (_sw.type === 'hoornaar') vals.aantal = _sw.detail.aantal || 1;
  if (_sw.type === 'val' && _sw.detail.valtype)     vals.valtype   = _sw.detail.valtype;
  if (_sw.type === 'nest' && _sw.detail.nesttype)   vals.nesttype  = _sw.detail.nesttype;
  const m = createMarkerWithPropsAt(_sw.latlng, _sw.type, vals);
  persistMarker(m);
  _markNew(m._meta.id); // Fix 351
  _logAction(_sw.type, vals, m);
}

// Fix 210: bouwt een zichtlijn + sector op precies dezelfde manier als de expert-flow
// (startSightLine met kompasrichting), zodat het resultaat niet te onderscheiden is.
function _swSaveGemerkt(photo) {
  const potLatLng = _sw.latlng;
  const potMarker = _sw.potMarker;
  const dist  = Math.max(1, _sw.detail.distance || 1);
  const brg   = ((_sw.detail.bearing || 0) % 360 + 360) % 360;
  const color = _sw.detail.color || '#ffcc00';
  const potId = potMarker?._meta?.potId || null;
  const potMeta = { lat: potLatLng.lat, lng: potLatLng.lng, id: potId };

  const endLatLng = destinationPoint(potLatLng, dist, brg);
  const id = genId('flight');
  const line = L.polyline([potLatLng, endLatLng], { color, weight: _getLineWeight() }).addTo(linesGroup);
  line._meta = { id, type: 'flight', pot: potMeta, potId, potMarkerId: potMarker?._meta?.id || null, // Fix 300
    distance: dist, color, bearing: brg, note: _sw.note || '' };
  if (photo) { line._meta.photoUrl = photo.url; line._meta.photoPath = photo.path; }
  registerLine(line);
  _syncLineStartBall(line); linesGroup.addLayer(line._startBall);
  _syncStartBall(line);
  line._distLabel = L.tooltip({ permanent: true, direction: 'right', offset: [8, 0], className: 'line-label' })
    .setContent(`${dist} m`).setLatLng(endLatLng).addTo(map);

  const rInner = Math.max(1, dist - 25), rOuter = dist + 25;
  const sector = createSectorLayer({
    id: genId('sect'), pot: potMeta, distance: dist, color, bearing: brg,
    rInner, rOuter, angleLeft: 30, angleRight: 30, steps: 36, flightId: id
  }).addTo(circlesGroup);
  registerSector(sector); line._sector = sector; sector._line = line;
  attachSightLineInteractivity(line);
  _markPotHasLines(potMarker, true); // Fix 301: eerst de vlag op de lokpot
  persistLine(line); persistSector(sector);
  _markNew(id); // Fix 351
}

// ======================= Fix 351: nieuwe melding 10 min oplichten =======================
// Alleen op het toestel van de maker (localStorage), niets in de cloud. Een pulserende ring
// rond de pin (of het eindpunt van een zichtlijn) zodat je je melding snel terugvindt.
const NEW_HL_KEY = 'hornetapp_new_highlight', NEW_HL_MS = 10 * 60 * 1000;
const newHlGroup = L.layerGroup();
const _newHalos = new Map();
function _newHlLoad() {
  try { const o = JSON.parse(localStorage.getItem(NEW_HL_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; }
  catch { return {}; }
}
function _newHlStore(o) { try { localStorage.setItem(NEW_HL_KEY, JSON.stringify(o)); } catch {} }
function _markNew(id) {
  if (!id) return;
  // Fix 361: alleen je laatste melding licht op (max 10 min); een nieuwe vervangt de vorige
  _newHlStore({ [String(id)]: Date.now() + NEW_HL_MS });
  // Fix 364: de ring staat alleen op de kaart van de eenvoudige modus, niet in expert-modus
}
function _newHlTarget(id) {
  const m = allMarkers.find(x => x._meta?.id === id);
  if (m) {
    if (!(markersGroup.hasLayer(m) && map.hasLayer(markersGroup))) return null;
    // ring om het midden van het icoon (een speld staat boven zijn punt)
    const o = m.options.icon?.options || {}, sz = o.iconSize, an = o.iconAnchor;
    const dy = (Array.isArray(sz) && Array.isArray(an)) ? Math.round(sz[1] / 2 - an[1]) : 0;
    return { ll: m.getLatLng(), dy };
  }
  const l = allLines.find(x => x._meta?.id === id);
  if (l) { const ll = l.getLatLngs(); return (linesGroup.hasLayer(l) && map.hasLayer(linesGroup) && ll.length) ? { ll: ll[ll.length - 1], dy: 0 } : null; }
  return null;
}
// ring + label (Fix 361); ook gebruikt op de kaart van de eenvoudige modus (Fix 363)
function _makeNewHalo(ll, dy) {
  const ring = L.marker(ll, { interactive: false, keyboard: false, zIndexOffset: -500,
    icon: L.divIcon({ className: 'hz-new-halo', html: '<span></span><span></span>', iconSize: [64, 64], iconAnchor: [32, 32 - dy] }) });
  const lbl = L.marker(ll, { interactive: false, keyboard: false, zIndexOffset: 2000,
    icon: L.divIcon({ className: 'hz-new-label', html: '<b>Jouw nieuwe melding</b>', iconSize: [0, 0], iconAnchor: [0, 36 - dy] }) });
  return [ring, lbl];
}
// id van je laatste melding uit de eenvoudige modus zolang die nog oplicht, anders null
function _newHlCurrent() {
  const o = _newHlLoad(), now = Date.now();
  const e = Object.entries(o).find(([, u]) => typeof u === 'number' && u > now);
  return e ? { id: e[0], until: e[1] } : null;
}
function _refreshNewHalos() {
  let halo_lbl;
  const o = _newHlLoad(), now = Date.now(); let changed = false;
  for (const [id, until] of Object.entries(o)) {
    if (typeof until !== 'number' || until <= now) { delete o[id]; changed = true; }
  }
  if (changed) _newHlStore(o);
  for (const [id, halo] of _newHalos) {
    if (!(id in o)) { newHlGroup.removeLayer(halo); if (halo._hzLabel) newHlGroup.removeLayer(halo._hzLabel); _newHalos.delete(id); }
  }
  for (const id of Object.keys(o)) {
    const t = _newHlTarget(id);
    let halo = _newHalos.get(id);
    if (halo && t && halo._hzDy !== t.dy) { newHlGroup.removeLayer(halo); if (halo._hzLabel) newHlGroup.removeLayer(halo._hzLabel); _newHalos.delete(id); halo = null; }
    if (!t) { if (halo) { newHlGroup.removeLayer(halo); if (halo._hzLabel) newHlGroup.removeLayer(halo._hzLabel); _newHalos.delete(id); } continue; }
    if (!halo) {
      [halo, halo_lbl] = _makeNewHalo(t.ll, t.dy);
      halo._hzDy = t.dy; halo._hzLabel = halo_lbl;
      newHlGroup.addLayer(halo); newHlGroup.addLayer(halo._hzLabel); _newHalos.set(id, halo);
    } else if (!halo.getLatLng().equals(t.ll)) { halo.setLatLng(t.ll); halo._hzLabel?.setLatLng(t.ll); }
  }
}
function _startNewHighlights() {
  // Fix 364: geen ring op de expert-kaart; alleen verlopen regels opruimen
  const o = _newHlLoad(), now = Date.now(); let ch = false;
  for (const [id, u] of Object.entries(o)) if (typeof u !== 'number' || u <= now) { delete o[id]; ch = true; }
  if (ch) _newHlStore(o);
}

function _swRenderSuccess(body) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;text-align:center';
  wrap.innerHTML = '<div style="font-size:64px">✅</div><div style="font-size:24px;font-weight:800;color:#0f172a">Gelukt! Je melding is opgeslagen.</div>';
  body.appendChild(wrap);
  // Fix 282: naast opnieuw melden, ook een duidelijke weg terug naar het keuzemenu
  // (van waaruit ook de kaart met meldingen bereikbaar is) en een directe kaart-knop.
  body.appendChild(_swBigButton('Terug naar het keuzemenu', '➕', () => _swStart(), 'border-color:#0aa879;background:#0aa879;color:#fff'));
  body.appendChild(_swBigButton('Bekijk de kaart met meldingen', '🗺️', () => { _swStart(); _swGoto('nearby_map'); }));
}

async function boot(){
  await _loadZonesFromFirestore();
  await _loadFlightSettings();
  initMap();
  initUIBindings();
  initWakeLock();
  _restoreFilterState(); // Fix 256: laatst ingestelde filters terugzetten, vóór de eerste applyFilters()-aanroep
  _updateFilterBadge(); // Fix 251: badge meteen correct tonen als opsporingsmodus al aan stond
  const selYear = $('sel-year');
  const saved = readScope() || { year: DEFAULT_YEAR, group: DEFAULT_GROUP };
  // Jaar dropdown vullen: 2020 t/m huidig jaar (nieuwste bovenaan)
  if(selYear){
    selYear.innerHTML = '';
    const curY = new Date().getFullYear();
    for(let y = curY; y >= 2020; y--){
      const opt = document.createElement('option');
      opt.value = String(y); opt.textContent = String(y);
      selYear.appendChild(opt);
    }
    selYear.value = saved.year;
    if(!selYear.value) selYear.value = DEFAULT_YEAR;
  }
  // sel-group NIET als vaste variabele opslaan: _fillZoneDropdown() vervangt het element later
  const getSelGroup = () => $('sel-group');
  const getSelYear  = () => $('sel-year');
  if(getSelGroup()) getSelGroup().value = saved.group;

  // Fix 103: auto-wissel bij wijziging jaar of gebied (geen Toepassen-knop meer nodig)
  function _doScopeChange() {
    const y = getSelYear()?.value || DEFAULT_YEAR;
    const g = getSelGroup()?.value || DEFAULT_GROUP;
    activateScope(y, g, /*reload=*/true);
    _loadFlightSettings(normalizeZone(g)); // herlaad vliegtijd voor nieuwe zone
    window._setSidebar?.(false);
  }
  // jaar: change event op het select element
  if(selYear) selYear.addEventListener('change', _doScopeChange);
  // gebied: change event, ook na _fillZoneDropdown (delegeer via document)
  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'sel-group') _doScopeChange();
  });
  // apply-scope knop: nog steeds beschikbaar als fallback maar verbergen
  const applyBtn = $('apply-scope');
  if (applyBtn) applyBtn.style.display = 'none';
  activateScope(saved.year, saved.group, /*reload=*/true);
  applyFilters();
  _startNewHighlights(); // Fix 351
  try { _grensInit(); } catch {} // Fix 377
  // Roles doc controleren: aanmaken als pending bij eerste login, daarna displayName + zones laden
  _initUserRole();
  _loadZoneManagers();
}

// Laad alle managers uit roles collectie en bouw zone→naam map
async function _loadZoneManagers() {
  // Fix 323: de rollenlijst is alleen leesbaar voor goedgekeurde gebruikers
  if (!_currentRole || _currentRole === 'pending') return;
  try {
    const snap = await getDocs(collection(_db, 'roles'));
    snap.forEach(d => {
      const data = d.data();
      if (data.role === 'volunteer') { // Fix 306
        _volunteers[d.id] = { name: data.displayName || '?', zones: (data.zones || []).map(z => normalizeZone(z)) };
      }
      if (data.role === 'coordinator') { // Fix 303
        _coordinators[d.id] = { name: data.displayName || '?', zones: (data.zones || []).map(z => normalizeZone(z)) };
      }
      if (data.role === 'manager' && Array.isArray(data.zones)) {
        data.zones.forEach(z => {
          const norm = normalizeZone(z);
          if (norm && !_zoneManagers[norm]) {
            _zoneManagers[norm] = data.displayName || '?';
          }
        });
      }
    });
    console.log('[app] zone managers geladen:', Object.keys(_zoneManagers).length, 'zones');
    // Fix 319: rondleiding de eerste keer (vrijwilliger en coördinator)
    setTimeout(() => { if (_currentRole === 'volunteer') _showTour(false); }, 3000); // Fix 352: alleen vrijwilligers
    // Fix 313 (testversie): rood tellertje op ⚙️ bij nieuwe aanmeldingen voor jouw gebied
    setTimeout(() => { // Fix 314: altijd (was testversie)
      if (!isStaff()) return;
      let n = 0;
      snap.forEach(d => { const x = d.data(); if (x.role === 'pending' && (_currentRole === 'admin' || _currentZones.includes(normalizeZone(x.requestedZone || '')))) n++; });
      const btn = document.getElementById('btn-admin'); if (!btn) return;
      btn.querySelector('.hz-badge')?.remove();
      if (n) { const b = document.createElement('span'); b.className = 'hz-badge'; b.textContent = String(n); btn.appendChild(b); }
    }, 2500);
  } catch(e) {
    console.warn('[app] _loadZoneManagers fout:', e);
  }
}

// ======================= Overzicht rapport =======================
let _reportDays = 7; // huidig geselecteerd aantal dagen

// Punt-in-polygoon check (ray casting)
function pointInPolygon(lat, lng, latlngs) {
  let inside = false;
  const x = lng, y = lat;
  for (let i = 0, j = latlngs.length - 1; i < latlngs.length; j = i++) {
    const xi = latlngs[i].lng, yi = latlngs[i].lat;
    const xj = latlngs[j].lng, yj = latlngs[j].lat;
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

// ======================= Fix 353: nest gevonden → nest geruimd (één icoon) =======================
// Een nest wordt niet meer als losse melding geruimd: hetzelfde nest gaat over naar 'nest_geruimd'.
// Mag: coördinator en hoger, en wie het nest meldde (zonder termijn).
function _canRuimNest(meta){
  if (!canWrite() || meta?.type !== 'nest') return false;
  return isStaff() || (!!meta.createdBy && meta.createdBy === auth.currentUser?.uid);
}
// Fix 359: methodes met icoon (vaste app-tekst); handmatig = bij embryonale of kleine primaire nesten
const RUIM_METHODES = [['wegzuigen', 'Wegzuigen', '🌪️'], ['inspuiten', 'Inspuiten', '💉'], ['handmatig', 'Handmatig', '🧤'], ['anders', 'Anders', '❓']];
// Fix 359: bij Nest geruimd staan datum/door van het gevonden nest en het nesttype in een inklapbaar blok
let _nestDetailHome = null;
function _arrangeNestDetails(type, init){
  const det = document.getElementById('pm-nest-details'), slot = document.getElementById('pm-nest-slot');
  const two = document.getElementById('pm-date')?.closest('.pm-two'), nt = document.getElementById('pm-nesttype-row');
  if (!det || !slot || !two || !nt) return;
  if (!_nestDetailHome) { // eenmalig: plekjes onthouden om terug te zetten
    const a = document.createComment('pm-two'), b = document.createComment('pm-nesttype');
    two.before(a); nt.before(b); _nestDetailHome = { a, b };
  }
  const geruimd = type === 'nest_geruimd';
  const dl = document.getElementById('pm-date-lbl'), bl = document.getElementById('pm-by-lbl');
  if (dl) dl.textContent = geruimd ? 'Gevonden op' : 'Datum';
  if (bl) bl.textContent = geruimd ? 'Gevonden door' : 'Door';
  if (geruimd) {
    slot.append(two, nt); det.style.display = ''; det.open = false;
    const sum = document.getElementById('pm-nest-sum');
    if (sum) sum.textContent = '🪹 Nest gevonden' + (init.date ? ' op ' + init.date : '') + (init.by ? ' door ' + init.by : '');
  } else {
    _nestDetailHome.a.after(two); _nestDetailHome.b.after(nt); det.style.display = 'none';
  }
}
function _openRuimModal(marker){
  const meta = marker._meta || {};
  if (!_canRuimNest(meta)) return;
  document.getElementById('hz-ruim-modal')?.remove();
  const el = (t, css, txt) => { const e = document.createElement(t); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const ov = el('div', 'position:fixed;inset:0;z-index:9300;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:16px');
  ov.id = 'hz-ruim-modal'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Nest geruimd melden');
  const box = el('div', 'background:#fff;border-radius:14px;padding:18px 20px;width:340px;max-width:100%;display:flex;flex-direction:column;gap:12px;box-shadow:0 12px 40px rgba(0,0,0,.3)');
  const h = el('h3', 'margin:0;font-size:16px;display:flex;align-items:center;gap:8px'); h.innerHTML = iconHtml('nest_geruimd', 16); h.appendChild(document.createTextNode(' Nest geruimd melden'));
  box.append(h, el('div', 'font-size:12px;color:#64748b', `Nest gevonden op ${meta.date || '?'}${meta.by ? ' door ' + meta.by : ''}. Het icoon wordt daarna '${TYPE_LABEL.nest_geruimd}'.`));
  const lab = (t, inp) => { const l = el('label', 'display:flex;flex-direction:column;gap:4px;font-size:13px;color:#334155', t); l.appendChild(inp); return l; };
  const fld = 'height:38px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:14px;background:#fff';
  const dt = el('input', fld); dt.type = 'date'; dt.value = nowISODate(); dt.max = nowISODate();
  const wie = el('input', fld); wie.type = 'text'; wie.maxLength = 100; wie.value = _currentDisplayName || '';
  const met = el('select', 'display:none'); met.id = 'hz-ruim-met'; met.appendChild(new Option('— kies —', ''));
  RUIM_METHODES.forEach(([v, t]) => met.appendChild(new Option(t, v)));
  const metIcons = el('div', 'display:flex;gap:6px'); metIcons.id = 'hz-ruim-met-icons'; // Fix 359
  const suc = el('div', 'display:flex;gap:16px;font-size:14px');
  const mkR = (v, t, on) => { const l = el('label', 'display:flex;align-items:center;gap:6px'); const r = el('input'); r.type = 'radio'; r.name = 'hz-ruim-succes'; r.value = v; r.checked = on; l.append(r, document.createTextNode(t)); return l; };
  suc.append(mkR('ja', 'Ja', true), mkR('nee', 'Nee', false));
  const sucWrap = el('div', 'display:flex;flex-direction:column;gap:4px;font-size:13px;color:#334155', 'Succesvol geruimd'); sucWrap.appendChild(suc);
  const metWrap = el('div', 'display:flex;flex-direction:column;gap:4px;font-size:13px;color:#334155', 'Methode'); metWrap.append(metIcons, met);
  box.append(lab('Datum ruiming', dt), lab('Geruimd door', wie), metWrap, sucWrap);
  const row = el('div', 'display:flex;gap:8px;margin-top:4px');
  const cancel = el('button', 'flex:1;height:42px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;font-size:14px;cursor:pointer', 'Annuleren'); cancel.type = 'button';
  const ok = el('button', 'flex:2;height:42px;border:0;border-radius:10px;background:#1a7a40;color:#fff;font-size:14px;font-weight:600;cursor:pointer', 'Opslaan'); ok.type = 'button'; ok.id = 'hz-ruim-ok';
  row.append(cancel, ok); box.appendChild(row); ov.appendChild(box); document.body.appendChild(ov);
  _renderIconChoice('hz-ruim-met-icons', 'hz-ruim-met', RUIM_METHODES, false); // Fix 359
  const close = () => ov.remove();
  cancel.onclick = close; ov.addEventListener('click', e => { if (e.target === ov) close(); });
  ov.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  dt.focus();
  ok.onclick = async () => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(dt.value) ? dt.value : nowISODate();
    if (meta.date && d < meta.date) { alert('De datum van de ruiming ligt vóór de datum waarop het nest gevonden is.'); return; }
    const fields = { type: 'nest_geruimd', ruimDate: d, ruimBy: (_currentDisplayName || '').slice(0, 100),
      ruimer: wie.value.replace(/\s+/g, ' ').trim().slice(0, 100), methode: met.value || '',
      succes: box.querySelector('input[name="hz-ruim-succes"]:checked')?.value === 'nee' ? 'nee' : 'ja' };
    ok.disabled = true;
    const before = { ...meta };
    Object.assign(meta, fields); marker.setIcon(getIconForMarker(meta));
    try { await patchMarkerInCloud(meta.id, fields); close(); try { attachMarkerPopup(marker); } catch {} applyFilters(); }
    catch { Object.keys(meta).forEach(k => delete meta[k]); Object.assign(meta, before); marker.setIcon(getIconForMarker(meta)); ok.disabled = false; alert('Opslaan is niet gelukt. Probeer het later opnieuw.'); }
  };
}
async function _undoRuim(marker){
  const meta = marker._meta || {};
  if (!isStaff() || meta.type !== 'nest_geruimd') return;
  if (!confirm('Ruiming ongedaan maken? Het icoon wordt weer "' + TYPE_LABEL.nest + '".')) return;
  const fields = { type: 'nest', ruimDate: null, ruimBy: null, ruimer: null, methode: null, succes: null };
  const before = { ...meta };
  meta.type = 'nest'; ['ruimDate', 'ruimBy', 'ruimer', 'methode', 'succes'].forEach(k => delete meta[k]);
  marker.setIcon(getIconForMarker(meta));
  try { await patchMarkerInCloud(meta.id, fields); try { attachMarkerPopup(marker); } catch {} applyFilters(); }
  catch { Object.assign(meta, before); marker.setIcon(getIconForMarker(meta)); alert('Opslaan is niet gelukt.'); }
}

function emptyCount() { return { waarnemingen:0, lokpotten:0, nesten:0, geruimd:0, vallen:0 }; }
function addCount(c, type) {
  if (type==='hoornaar') c.waarnemingen++;
  else if (type==='lokpot') c.lokpotten++;
  else if (type==='nest') c.nesten++;
  else if (type==='nest_geruimd') { c.nesten++; c.geruimd++; } // Fix 353: een geruimd nest is ook een gevonden nest
  else if (type==='val') c.vallen++;
}
function rowTotal(c) { return c.waarnemingen+c.lokpotten+c.nesten+c.vallen; } // Fix 353: geruimd zit al in nesten

// Fix 329: opsporingsacties in het overzicht (aantal, uitkomst, gemiddelde duur)
function _emptyActieStats() { return { n:0, nest:0, geen_nest:0, gestopt:0, open:0, mins:0, nDur:0 }; }
function _renderActieStats(list) {
  if (!list.length) return '';
  const fmtDur = (s) => { if (!s.nDur) return '\u2013'; const m = s.mins / s.nDur; return m >= 60 ? Math.floor(m / 60) + ' u ' + Math.round(m % 60) + ' min' : Math.round(m) + ' min'; };
  const td = (v, b) => '<td style="text-align:center;padding:3px 4px;' + (b ? 'font-weight:700;' : '') + 'color:' + (v ? '#1e293b' : '#cbd5e1') + '">' + (v || '\u2013') + '</td>';
  const row = (label, x, bold) => '<tr style="border-bottom:1px solid #f1f5f9' + (bold ? ';background:#f8fafc' : '') + '"><td style="padding:3px 4px;' + (bold ? 'font-weight:700' : '') + '">' + escHtml(label) + '</td>'
    + td(x.n, bold) + td(x.nest, bold) + td(x.geen_nest, bold) + td(x.gestopt, bold) + td(x.open, bold)
    + '<td style="text-align:center;padding:3px 4px;color:#475569">' + fmtDur(x) + '</td></tr>';
  let h = '<div style="margin-top:14px;margin-bottom:4px;font-size:12px;font-weight:700;color:#1e293b">🎯 Opsporingsacties</div>'
    + '<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr style="border-bottom:2px solid #e2e8f0;color:#94a3b8">'
    + '<th style="text-align:left;padding:3px 4px">Gebied</th><th style="padding:3px 4px">Acties</th><th style="padding:3px 4px">Nest gevonden</th>'
    + '<th style="padding:3px 4px">Geen nest</th><th style="padding:3px 4px">Gestopt</th><th style="padding:3px 4px">Loopt nog</th><th style="padding:3px 4px">Gem. duur</th></tr></thead><tbody>';
  const tot = _emptyActieStats();
  list.forEach(x => { h += row(x.zone, x, false); Object.keys(tot).forEach(k => { tot[k] += x[k]; }); });
  if (list.length > 1) h += row('Totaal', tot, true);
  return h + '</tbody></table>';
}

function renderCountCells(c) {
  const v = (n, col) => '<td style="text-align:center;padding:3px 4px;color:' + (n?col:'#cbd5e1') + '">' + (n||'\u2013') + '</td>';
  return v(c.waarnemingen,'#cc2222') + v(c.lokpotten,'#2d6b50') + v(c.nesten,'#334466') + v(c.geruimd,'#1a7a40') + v(c.vallen,'#8b6030');
}

async function loadReport(days, targetId = 'report-content', excludeGbif = false, reportYear = null) {
  _reportDays = days;
  const el = document.getElementById(targetId);
  if (!el) return;
  el.innerHTML = '<span style="color:#94a3b8">Laden...</span>';

  try {
    const year = reportYear || $('sel-year')?.value || DEFAULT_YEAR;
    // Admin ziet alle zones, manager/volunteer alleen eigen toegewezen zones
    const zones = (_currentRole === 'admin')
      ? Object.keys(ZONE_META)
      : _currentZones.filter(z => ZONE_META[z]);
    const dateFrom = getDateFrom(days);
    const isToday = days === 'today';
    const todayStr = new Date().toISOString().slice(0,10);

    const periodLabel = isToday ? 'vandaag'
      : days===7?'afgelopen week':days===14?'afgelopen 2 weken'
      : days===30?'afgelopen maand':days===365?'afgelopen jaar':`afgelopen ${days} dagen`;

    let html = `<div style="color:#64748b;font-size:11px;margin-bottom:8px">${periodLabel}</div>`;

    const HDR = `<table style="width:100%;border-collapse:collapse;font-size:11px">
      <thead><tr style="border-bottom:2px solid #e2e8f0;color:#94a3b8">
        <th style="text-align:left;padding:3px 4px">Gebied / Polygoon</th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="${TYPE_LABEL.hoornaar} — hoornaar gezien"><span style="font-size:15px">${iconHtml('hoornaar',18)}</span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="${TYPE_LABEL.lokpot}"><span style="font-size:15px">${iconHtml('lokpot',18)}</span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="${TYPE_LABEL.nest}"><span style="font-size:15px">${iconHtml('nest',20)}</span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="${TYPE_LABEL.nest_geruimd}"><span style="font-size:15px">${iconHtml('nest_geruimd',16)}</span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="${TYPE_LABEL.val}"><span style="font-size:15px">${iconHtml('val',18)}</span></th>
      </tr></thead><tbody>`;

    let totAll = emptyCount();
    let anyData = false;
    const actieStats = []; // Fix 329

    for (const zone of zones) {
      const base = 'maps/' + year + '/' + zone + '/data';

      // Polygonen en markers parallel ophalen
      const [markerSnap, polySnap, actieSnap] = await Promise.all([
        getDocs(collection(_db, base, 'markers')),
        getDocs(collection(_db, base, 'polygons')),
        getDocs(collection(_db, base, 'acties')).catch(() => null) // Fix 329
      ]);
      // Fix 329: opsporingsacties in deze periode (op startdatum)
      const ac = _emptyActieStats();
      actieSnap?.forEach(d => {
        const x = d.data();
        if (x.demo === true) return;
        const day = String(x.startedAt || '').slice(0, 10);
        if (isToday ? day !== todayStr : (dateFrom && day && day < dateFrom)) return;
        ac.n++;
        if (x.open !== false) ac.open++;
        else if (Object.hasOwn(ACTIE_RESULTS, x.result)) ac[x.result]++;
        if (x.open === false && x.closedAt && x.startedAt) {
          const mins = (new Date(x.closedAt) - new Date(x.startedAt)) / 60000;
          if (mins > 0 && mins < 24 * 60) { ac.mins += mins; ac.nDur++; }
        }
      });
      if (ac.n) actieStats.push({ zone, ...ac });

      // Markers filteren op periode en optioneel GBIF uitsluiten
      const markers = [];
      markerSnap.forEach(d => {
        const data = d.data();
        if (data.demo === true) return; // demo-account-data telt nooit mee in de tellingen
        if (excludeGbif && data.source === 'GBIF') return;
        if (isToday) {
          if (!data.date || data.date !== todayStr) return;
        } else if (dateFrom && data.date && data.date < dateFrom) return;
        markers.push(data);
      });

      // Polygonen opbouwen
      const polys = [];
      polySnap.forEach(d => {
        const data = d.data();
        if (data.demo === true) return; // demo-account-polygonen niet in het overzicht
        if (data.latlngs && data.latlngs.length > 2) {
          polys.push({ label: data.label || '(geen naam)', latlngs: data.latlngs, count: emptyCount() });
        }
      });
      const zoneCount = emptyCount();
      const outsideCount = emptyCount(); // markers buiten alle polygonen

      // Markers toewijzen aan polygoon of 'buiten'
      markers.forEach(m => {
        let matched = false;
        for (const poly of polys) {
          if (pointInPolygon(m.lat, m.lng, poly.latlngs)) {
            addCount(poly.count, m.type);
            matched = true;
            break;
          }
        }
        if (!matched) addCount(outsideCount, m.type);
        addCount(zoneCount, m.type);
      });

      if (rowTotal(zoneCount) === 0 && polys.length === 0) continue;
      anyData = true;

      // Zone kopregel
      html += `<tr style="background:#f1f5f9">
        <td colspan="6" style="padding:5px 4px;font-weight:700;color:#1e293b;font-size:12px">${zone}</td>
      </tr>`;

      // Polygoon rijen
      polys.forEach(poly => {
        if (rowTotal(poly.count) === 0) return; // skip lege polygonen
        html += `<tr style="border-bottom:1px solid #f1f5f9">
          <td style="padding:3px 4px 3px 12px;color:#475569">↳ ${escHtml(poly.label)}</td>
          ${renderCountCells(poly.count)}
        </tr>`;
      });

      // Buiten polygonen (indien van toepassing)
      if (rowTotal(outsideCount) > 0) {
        html += `<tr style="border-bottom:1px solid #f1f5f9">
          <td style="padding:3px 4px 3px 12px;color:#94a3b8;font-style:italic">↳ buiten polygonen</td>
          ${renderCountCells(outsideCount)}
        </tr>`;
      }

      // Zone subtotaal
      html += `<tr style="border-bottom:2px solid #e2e8f0">
        <td style="padding:3px 4px;color:#64748b;font-size:11px">totaal ${zone}</td>
        ${renderCountCells(zoneCount)}
      </tr>`;

      // Optellen bij eindtotaal
      totAll.waarnemingen+=zoneCount.waarnemingen; totAll.lokpotten+=zoneCount.lokpotten;
      totAll.nesten+=zoneCount.nesten; totAll.geruimd+=zoneCount.geruimd; totAll.vallen+=zoneCount.vallen;
    }

    if (!anyData) {
      el.innerHTML = '<span style="color:#94a3b8;font-size:12px">Geen meldingen in deze periode.</span>' + _renderActieStats(actieStats);
      return;
    }

    html += `<tr style="font-weight:700;color:#1e293b;background:#f8fafc">
      <td style="padding:5px 4px">Totaal</td>
      ${renderCountCells(totAll)}
    </tr>`;
    html += '</tbody></table>';
    el.innerHTML = HDR + html + _renderActieStats(actieStats);

  } catch(e) {
    console.warn('[rapport] fout:', e);
    el.innerHTML = '<span style="color:#ef4444;font-size:12px">Laden mislukt: ' + e.message + '</span>';
  }
}

function initReportSection() {
  // Fix 102: overzicht verplaatst naar beheer scherm (modal tab)
  const section = document.getElementById('report-section');
  if (section) section.style.display = 'none';
  // Custom event listener zodat admin.js loadReport kan aanroepen via modal
  window.addEventListener('hornet:loadReport', (e) => {
    const { days, targetId, excludeGbif, year } = e.detail || {};
    loadReport(days || 7, targetId || 'report-content-modal', !!excludeGbif, year || null);
  });
}

async function _initUserRole() {
  try {
    const uid   = auth.currentUser?.uid;
    const email = auth.currentUser?.email;
    if (!uid) return;

    const ref  = doc(_db, 'roles', uid);
    let snap = await getDoc(ref);

    if (!snap.exists()) {
      // Fix 285: aanvraaggegevens (naam, plaats, reden) uit het registratieformulier.
      // Ontbreken ze (bijv. Google-login via het Inloggen-tabblad), dan eerst vragen.
      let reqInfo = null;
      try { reqInfo = JSON.parse(sessionStorage.getItem('reg_request') || 'null'); } catch {}
      // Fix 308: ook het gebied moet gekozen zijn (registratieformulier vraagt dat niet: kan pas na inloggen)
      if (!reqInfo || !reqInfo.name || !reqInfo.place || !reqInfo.reason || reqInfo.zone === undefined) {
        _showRequestForm(email, reqInfo, async (info) => {
          sessionStorage.setItem('reg_request', JSON.stringify(info));
          await _initUserRole();
        });
        return;
      }
      // Eerste login — pending aanmaken zodat admin hem kan accepteren
      console.log('[app] nieuw account, pending aanmaken');
      // Aanvraaggegevens apart bewaren (collectie accessRequests: alleen beheer + jezelf kunnen
      // dit lezen — roles is leesbaar voor alle ingelogde gebruikers). Tijdelijk: wordt door
      // beheer gewist bij accepteren/weigeren (niet bewaard).
      try {
        await setDoc(doc(_db, 'accessRequests', uid), {
          name: reqInfo.name, place: reqInfo.place, reason: reqInfo.reason,
          zone: reqInfo.zone || '', // Fix 308: alleen staf van dit gebied (en admin) leest mee
          email: email || '', createdAt: new Date().toISOString(),
        });
      } catch (e) { console.warn('[app] aanvraaggegevens opslaan mislukt', e); }
      // Fix 311: e-mailadres niet meer in de openbare rollenlijst, maar afgeschermd in userPrivate
      try { await setDoc(doc(_db, 'userPrivate', uid), { email: email || '' }); }
      catch (e) { console.warn('[app] privégegevens opslaan mislukt'); }
      await setDoc(ref, {
        role:        'pending',
        emailHash:   await emailHash(email || ''),
        displayName: auth.currentUser?.displayName || reqInfo.name || '',
        requestedZone: reqInfo.zone || '', // Fix 308
        createdAt:   new Date().toISOString(),
      });
      sessionStorage.removeItem('reg_request');
      // Opnieuw ophalen ter verificatie
      snap = await getDoc(ref);
      if (!snap.exists()) {
        console.error('[app] pending aanmaken mislukt — doc bestaat nog steeds niet');
        _showPendingScreen(email);
        return;
      }
      console.log('[app] pending aangemaakt');
    }

    const data = snap.data();

    // ── PENDING: kaart blokkeren, pending scherm tonen ──────────────────────
    if (!data?.role || data.role === 'pending') {
      // [debug removed]
      _showPendingScreen(email);
      return; // stop hier — geen kaart laden
    }

    // displayName laden
    if (data?.displayName) {
      _currentDisplayName = data.displayName;
    }
    // Rol en zones opslaan — zones eerst herladen zodat nieuwe zones beschikbaar zijn
    _currentRole  = data?.role || '';
    _loadZoneManagers(); // Fix 323: pas laden als de rol bekend (en goedgekeurd) is
    _tourSeen = data?.tourSeen === true; // Fix 352
    _simpleModeDefault = data?.simpleMode === true; // Fix 209: door beheer ingestelde standaard (Eenvoudige modus)
    setTimeout(_syncSimpleDefaultCheckbox, 0); // Fix 309
    updateHeaderRole(_currentRole, data?.displayName || auth.currentUser?.displayName || '');
    const rawZones = Array.isArray(data?.zones) ? data.zones : [];
    // Zones herladen om nieuwe gebieden mee te nemen, daarna filteren
    await _loadZonesFromFirestore();
    _currentZones = rawZones.map(normalizeZone).filter(z => ZONE_META[z]);

    // Beheer knop tonen voor admin, manager en volunteer (Fix 102)
    if (canWrite()) { // Fix 302: ook deelgebied-coördinator
      $('btn-admin')?.classList.remove('hidden');
    }
    // Geoman tekenen: alleen tonen voor admin en manager
    if (!canEdit()) {
      try { map.pm.addControls({ drawRectangle:false, drawPolygon:false, editMode:false, dragMode:false, removalMode:false, rotateMode:false, position:'topleft' }); } catch{}
    }
    // Overzicht rapport tonen (admin/manager)
    initReportSection();
    // Actie-log laden vanuit Firestore
    _loadActivityLog();
    // Opruimen corrupte sectoren na korte delay zodat alle data geladen is
    setTimeout(() => _cleanupOrphanSectors(), 3000);

    // Demo account welkomstpopup
    if (_isDemoAccount()) {
      _showDemoWelcome();
    }

    // Zones laden en dropdown vullen, daarna scope activeren
    if (_currentZones.length) {
      const activeZone = _fillZoneDropdown(_currentZones);
      const year = $('sel-year')?.value || DEFAULT_YEAR;
      _loadFlightSettings(activeZone); // laad vliegtijd voor actief gebied
      activateScope(year, activeZone, /*reload=*/true);
    }

    // Fix 257: nu pas de opgeslagen weergave toepassen — activateScope() kan hierboven
    // en/of eerder tijdens initUIBindings() al gedraaid hebben, dit is het eerste moment
    // waarop we zeker weten dat er geen verdere automatische scope-wissel meer aankomt.
    _applySavedViewOnce();

    // Fix 209: eenvoudige modus (wizard) tonen indien dit voor deze gebruiker geldt
    _swApplyMode();

  } catch (e) {
    console.warn('[app] _initUserRole mislukt:', e.message);
    // Bij netwerk/permission fout: toon pending scherm als veilige fallback
    _showPendingScreen(auth.currentUser?.email);
  }
}

// Fix 285: aanvraagformulier op het wachtscherm voor nieuwe accounts zonder aanvraaggegevens
function _showRequestForm(email, prefill, onSubmit) {
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.remove('hidden');
  document.getElementById('pending-info')?.classList.add('hidden');
  document.getElementById('request-form')?.classList.remove('hidden');
  const nameEl = document.getElementById('req-name');
  if (nameEl && !nameEl.value) nameEl.value = prefill?.name || auth.currentUser?.displayName || '';
  // Fix 308: gegevens uit het registratieformulier al invullen; alleen het gebied nog kiezen
  if (prefill?.place) { const el = document.getElementById('req-place'); if (el && !el.value) el.value = prefill.place; }
  if (prefill?.reason) { const el = document.getElementById('req-reason'); if (el && !el.value) el.value = prefill.reason; }
  const zoneSel = document.getElementById('req-zone');
  if (zoneSel && zoneSel.options.length <= 1) {
    getDoc(doc(_db, 'config', 'zones')).then(snap => {
      const list = (snap.exists() && Array.isArray(snap.data().zones)) ? snap.data().zones : Object.keys(ZONE_META).map(k => ({ key: k, label: ZONE_META[k].label }));
      list.filter(z => z && z.key).sort((a, b) => String(a.label || a.key).localeCompare(String(b.label || b.key))).forEach(z => {
        const o = document.createElement('option'); o.value = String(z.key).slice(0, 60); o.textContent = z.label || z.key; zoneSel.appendChild(o);
      });
      const o = document.createElement('option'); o.value = '-'; o.textContent = 'Weet ik niet / anders'; zoneSel.appendChild(o);
    }).catch(() => {});
  }
  const err = document.getElementById('req-error');
  const btn = document.getElementById('req-submit');
  if (btn) btn.onclick = async () => {
    const name   = document.getElementById('req-name')?.value.trim();
    const place  = document.getElementById('req-place')?.value.trim();
    const reason = document.getElementById('req-reason')?.value.trim();
    const zone   = document.getElementById('req-zone')?.value || '';
    const fail = (m) => { if (err) { err.textContent = m; err.classList.remove('hidden'); } };
    if (!name || !place || !reason) return fail('Vul je naam, woonplaats en de reden van je aanvraag in.');
    if (!zone) return fail('Kies het gebied waarin je wilt helpen (of "Weet ik niet").');
    if (reason.length < 10) return fail('Geef iets meer toelichting bij de reden van je aanvraag.');
    err?.classList.add('hidden');
    btn.disabled = true;
    try {
      await onSubmit({ name: name.slice(0, 100), place: place.slice(0, 100), reason: reason.slice(0, 500), zone: zone === '-' ? '' : zone.slice(0, 60) });
    } finally { btn.disabled = false; }
  };
  const lo = document.getElementById('req-logout');
  if (lo) lo.onclick = () => document.getElementById('pending-logout')?.click();
}

function _showPendingScreen(email) {
  // Kaart verbergen, pending scherm tonen via main.js functie
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.remove('hidden');
  document.getElementById('request-form')?.classList.add('hidden');
  document.getElementById('pending-info')?.classList.remove('hidden');
  const emailEl = document.getElementById('pending-email');
  if(emailEl) emailEl.textContent = email ? `Ingelogd als: ${email}` : '';
}

function _fillZoneDropdown(zones) {
  const sel = $('sel-group');
  if (!sel) return;
  // Vervang input+datalist door een select met alleen de toegestane zones
  const parent = sel.parentElement;
  // Verwijder oude datalist indien aanwezig
  document.getElementById('groups')?.remove();
  // Bouw nieuwe select
  const newSel = document.createElement('select');
  newSel.id = 'sel-group';
  newSel.className = sel.className || '';
  zones.forEach(z => {
    const opt = document.createElement('option');
    opt.value = z;
    opt.textContent = ZONE_META[z]?.label || z;
    newSel.appendChild(opt);
  });
  sel.replaceWith(newSel);
  // Herstel opgeslagen keuze indien die in de lijst staat, anders eerste zone
  const saved = readScope();
  const savedNorm = saved?.group ? normalizeZone(saved.group) : null;
  const activeZone = (savedNorm && zones.includes(savedNorm)) ? savedNorm : zones[0];
  newSel.value = activeZone;
  console.log('[app] zone dropdown gevuld:', zones.length, 'zones → actief:', activeZone);
  return activeZone;  // teruggeven zodat aanroeper scope kan activeren
}

export { boot };
