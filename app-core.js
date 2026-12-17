// app-core.js — Fix 290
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
import { getFirestore, doc, getDoc, setDoc, collection, getDocs, addDoc, query, orderBy, where, limit, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { app } from './firebase.js';
import { MAPBOX_TOKEN } from './config.js';
const _db = getFirestore(app);

// displayName van ingelogde gebruiker (opgehaald uit roles/{uid})
let _currentDisplayName = '';
let _currentRole   = '';
let _currentZones  = [];   // genormaliseerde zones van ingelogde gebruiker
let _zoneManagers  = {};   // { 'Zeist': 'Jan de Vries', ... } — geladen bij boot
let _simpleModeDefault = false; // Fix 209: door beheer ingestelde standaard (roles/{uid}.simpleMode)
function canEdit()   { return _currentRole === 'admin' || _currentRole === 'manager'; }  // polygonen/gebieden
function getZoneManagerName(zoneId) {
  const z = normalizeZone(zoneId || '') || normalizeZone($('sel-group')?.value || DEFAULT_GROUP);
  const name = _zoneManagers[z] || null;
  if(!name) console.log('[app] geen beheerder gevonden voor zone:', z);
  return name;
}
function canWrite()  { return _currentRole === 'admin' || _currentRole === 'manager' || _currentRole === 'volunteer'; }  // iconen

import {
  setActiveScope,
  listenToCloudChanges,
  saveMarkerToCloud, deleteMarkerFromCloud,
  saveLineToCloud, deleteLineFromCloud,
  saveSectorToCloud, deleteSectorFromCloud,
  savePolygonToCloud, deletePolygonFromCloud,
  saveSearchCircleToCloud, deleteSearchCircleFromCloud
} from "./sync-engine.js";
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
  persistMarker(marker);
  _logAction?.('vlag', { colorKey }, marker);
}
function _clearSignalFlags(){
  // Fix 275: verwijdert alle momenteel geladen vlaggetjes voor iedereen (gedeeld) — niet
  // meer alleen lokaal wissen.
  allMarkers.filter(m => m._meta?.type==='vlag').slice().forEach(m => {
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
  const doc = {
    id: m.id, lat: ll.lat, lng: ll.lng, radius: circle.getRadius(),
    color: m.color || '#dc2626', by: m.by || null, date: m.date || null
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
    date: new Date().toISOString().slice(0,10)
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
    c._meta = { id: doc.id, color: doc.color||'#dc2626', by: doc.by||null, date: doc.date||null, demo: doc.demo===true };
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
  }
  _updateSearchCircleGroupVisibility();
}
function deleteSearchCircleFromCloudLocal(id){
  const c = allSearchCircles.find(x=>x._meta?.id===id);
  if(c){ searchCircleGroup.removeLayer(c); allSearchCircles = allSearchCircles.filter(x=>x!==c); }
}
function _updateSearchCircleGroupVisibility(){
  if(_trackingMode || _potFocusId){
    searchCircleGroup.addTo(map);
    // Fix 278: nu de laag zeker op de kaart staat, editing (opnieuw) inschakelen voor
    // alle cirkels — ook degene die eerder (nog verborgen) vanuit Firestore geladen zijn.
    allSearchCircles.forEach(c => _enableSearchCircleEditing(c));
  } else {
    allSearchCircles.forEach(c => { try{ c.pm?.disable(); }catch{} });
    map.removeLayer(searchCircleGroup);
  }
}

// Fix 274: klein invoervenster voor het nummer — voor het plaatsen van een NIEUWE
// vrijwilliger-pin (existingMarker leeg), of het wijzigen van een bestaande
// (existingMarker meegegeven). Suggereert bij nieuw plaatsen automatisch het
// eerstvolgende vrije nummer.
function _openVpinNumberModal(latlng, existingMarker=null){
  const existing = document.getElementById('vpin-modal');
  if(existing) existing.remove();
  const existingNums = allMarkers.filter(m=>m._meta?.type==='vpin' && m!==existingMarker).map(m=>m._meta.nummer).filter(n=>typeof n==='number');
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
      finishPoly: 'Klik op het eerste (rode) punt om de polygoon te sluiten, of gebruik de knop "Voltooien"',
      finishRect: 'Klik om te voltooien',
      startCircle: 'Klik om het middelpunt van de cirkel te plaatsen',
      finishCircle: 'Klik om de cirkel te voltooien',
      placeCircleMarker: 'Klik om een cirkelmarkering te plaatsen',
      placeText: 'Klik om tekst te plaatsen',
    },
    actions: {
      finish: 'Voltooien',
      finishMode: 'Voltooien',
      cancel: 'Annuleren',
      removeLastVertex: 'Laatste punt verwijderen',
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
      if (e.target === _locBtnEl) requestCompass();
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
    snappable: true,
    snapDistance: 30,     // was standaard 20px — groter vangbereik, makkelijker exact aan laten sluiten
    snapSegment: true,    // snap ook naar lijnstukken van andere polygonen, niet alleen hoekpunten
    snapMiddle: true       // snap ook naar het midden van bestaande lijnstukken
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
  map.on('pm:drawstart', ({ workingLayer }) => {
    if (!workingLayer) return;
    workingLayer.on('pm:vertexadded', (ev) => {
      // Eerste vertex (index 0 van de eerste/enige ring) een rode kleur geven
      const ring = (workingLayer._markers || [])[0] || [];
      const firstMarker = ring[0];
      if (ring.length === 1 && firstMarker) {
        const el = firstMarker.getElement?.();
        if (el) {
          el.style.background = '#e53e3e';
          el.style.borderColor = '#c53030';
          el.title = 'Eerste punt — klik hier of dubbelklik om de polygoon te sluiten';
        }
      }
    });
  });
  // Create polygonen → initialiseren + opslaan naar cloud
  map.on('pm:create', (e)=>{
    const layer=e.layer;
    if(e.shape==='Polygon' || e.shape==='Rectangle'){
      polygonsGroup.addLayer(layer);
      initPolygon(layer);
      persistPolygon(layer);
    } else {
      layer.remove();
    }
  });
  // Kaart‑click/contextmenu → nieuw‑icoon menu (alleen wanneer niet aan het tekenen)
  let drawing=false;
  map.on('pm:drawstart',()=>drawing=true);
  map.on('pm:drawend', ()=>drawing=false);
  // Desktop: contextmenu (rechtermuisknop)
  map.on('contextmenu', e=>{
    if(shouldDebounce()) return;
    if(drawing) return;
    openMapContextMenu(e.latlng, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });

  // Mobiel: long press (600ms zonder beweging) → contextmenu
  let _lpTimer = null, _lpMoved = false, _lpLatLng = null, _lpXY = null;
  map.on('mousedown touchstart', e => {
    _lpMoved = false;
    _lpLatLng = e.latlng;
    _lpXY = { x: e.originalEvent?.touches?.[0]?.clientX ?? e.originalEvent?.clientX ?? 0,
               y: e.originalEvent?.touches?.[0]?.clientY ?? e.originalEvent?.clientY ?? 0 };
    clearTimeout(_lpTimer);
    _lpTimer = setTimeout(() => {
      if (!_lpMoved && !drawing && !shouldDebounce()) {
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
  const helpOpen = () => { if(helpOverlay) helpOverlay.classList.add('open'); };
  const helpClose = () => { if(helpOverlay) helpOverlay.classList.remove('open'); };
  document.getElementById('btn-help')?.addEventListener('click', helpOpen);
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
  helpOverlay?.querySelectorAll('.help-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      helpOverlay.querySelectorAll('.help-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('help-volunteer').style.display = btn.dataset.tab === 'volunteer' ? '' : 'none';
      document.getElementById('help-admin').style.display     = btn.dataset.tab === 'admin'     ? '' : 'none';
    });
  });
  updateSWStatus();
  updateHeaderHeightVar();
  window.addEventListener('resize', updateHeaderHeightVar, {passive:true});
  document.getElementById('btn-changelog')?.addEventListener('click', openChangelog);
  document.getElementById('btn-simple-mode')?.addEventListener('click', () => _swShowFromSidebar());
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
  { label: 'Deze week',     days: 7       },
  { label: '2 weken',       days: 14      },
  { label: '3 weken',       days: 21      },
  { label: 'Maand',         days: 30      },
  { label: 'Half jaar',     days: 183     },
  { label: 'Jaar',          days: 365     },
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

// Icoon afbeeldingen — base64 PNG gebaseerd op gebruikersiconen
const IMG = {
  hoornaar_full:  '<img src="data:image/png;base64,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" width="30" height="36" style="display:inline-block;vertical-align:middle">',
  hoornaar_small: '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAAWCAYAAADNX8xBAAAE7UlEQVR42m2Ua2wUVRTH/3Nnd2en+6bdbp+0S0voCygPm1I1xVJoFVKwumtiYquf1BCMETRAJMNCDMQoYCsmmvDSGEw3IUQUBERaqLSxYKu25WEp9EW7fWxf2+3OzM5cP7RbS+B+ujfnnN/NOed/DoPZQwHmkGtJjgyaKak0bCDRF7Z7G6cFgHgAFQADgO7ZklGoZRDPEqVvYIr+Uf1Lh4hZ4xPno+KUzBBV81iWnjt8qdcvCCDZ7S7mytCfmzg9Hek3dTZ4vVCeFosaF9i/D0StisBduXF296rYLa4sGAHAnZeY78pPSo/4N+8zZJ+oTNFH3gQABAHE7YVqsoqmB6c0+QDgbRkYsZlMZUHToh+LVqTUaDj+0/DUSAgA7n3NpRmt8uI3U7skQZhhEADweKBSAYzzXaWW0THptFW/EAAvEs6ZsHiFzexIyaRR1h7/hE5DKQzcAmV9c5x0DntBPR6oj9WI0pn7SAMSxE5S0dqsVglnDGtEnYUnLDs6PdTT0T5km+4+Of4GZ1ZbHOWopxSEYWZAJAJiGFCvGySmAH3Hj+ke/lBnXK3TcCZneuap+IWLKwxak7x+Oe/86oQRjnLUC8L/kMdAANCWBQoAe66GTqssH7MoVpsYUNgBCZq6jHijQSOLWQfrJr58WrM0c6nVgGXcUK7vZIt/bdMFEhS5ODgtNTT5hj7WE3KzlPdrgjxblrUh5m5x1kTcix7p55oasG73jAwIpWAikK7v2WKbnVl+t0snhhW5pL4vPJSVnn6hwG73nekWR3kNcgI+JS3OEbb3nyRutxsKFUCoMC+z3hPa3NaDuj0AcLjEdvTbcpMXcBgybIacmaaYFxwtNe2rLjVfAYDbBzTbu4+zJXM1bvnEkMPxqhNaVcrcJl7cUWBOWxZNO1gS3uoLKX3tStxnk5Py2FpN/25Jz0fFWHRnewJ0w85LE5fvVHFFHFSHJGo6yfAoyOi49vfMbeJFALBCOsLpVNrrCzdmZ5CtrhI5/dVnghnrljBl8mi4V5LFIb0sVQHQZLwn/tbXI/8UCJBpzNfRrjzDC99t4umxcnODAzBAm1tRVFiiWJ3Lds266b/ZZKw5+5qZvr+Ce2f+pDIRidd6CsnGtU0NSxdqV94fZ488y/kDgWy+8sGYNYl2jl4rMIS6mx5AP24z3E+O0e2+3TPt6x61Lq1qGRj2ukAIakE8HqjPPX/zFauVX82aokhOcmjCN4m7j6aYSXBTSk6q/EgfhXvDErmxMkn0hQgZt0abHHEOZSsD0LZBMKQ9dkaENktUhSnaBplVL6bEBidMhOjTZNlh8SuK7KOOoB9rzAyNdyaqJMaK6pDWrOgM/FuVKdB76hAmXi+UykLojXb7S8My15ie5N+parl/Wgc0Nzg5HEy2BIctetUwGELsoERu+jRRTWucI2dE8J54u3lhwpL41LkR4QJQVK1x77VH8aW2BWqiqLBtb9+S7vj70WzpR/JgN3K7xmD9K6hcztkcaOqTtMt2nG7dPxbWbouOThh+Yl7oeZjvVetfjyy6z/OR2LiRGawtAj20Chsifv8eYjc/rIJzfiwBACqAnP8inevs0JeJY7geMW5vRN/tcfblLolUfHALl2pcYCkFExhX6jCtXVf/YbRpbjzo7E66KlhSW/ZzRRHwfBsACPM+BYBmgc9r3GXMimzY/wAF5RKYIodq4QAAAABJRU5ErkJggg==" width="18" height="22" style="display:inline-block;vertical-align:middle">',
  nest_full:  '<img src="data:image/png;base64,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" width="28" height="36" style="display:inline-block;vertical-align:middle">',
  nest_small:  '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAUCAYAAACEYr13AAAEHElEQVR4nG1TfWiVdRR+zu/33vtuuzndh7rcR21lyECcOtRwOleTUjECuzPa0rJQpKmhyJKE1+u00A38aiFaFBUF12pqMSes2iVRapmlaSmuOS/Zdp1zu7u7u+/X7/THdkWh89/5ep7nwHkI/xMMEBgAAQRwsh56c94sD9xaF+gr299RBwNELetKlhZM0NbHEmhWQuswTb2r4v1QbHSF0Lq5LH8cEjMcRy1NkUI3XTQvPNjxbZKIjq+ZsSw7DXuFkFNSvHLIYh4YTrgjyuUBnVR2mi5dj1fL6Iu7WtxyD6QJeVFIjsIWNyqOnO+jpLxDz0/LykrXcpkdX4ZyOJ41KdeVsnGYce7aIG+vjN0waWL2DNeRBVJTDwumyXFLfUW/T5+eZz/p7S09ct4GAARZ7r/5yg4NWJNwVLZwbc1NJCIu4b23dh7fnSQ865+Xmh6O5tIP5eVaRXu7+8u6Ui1UUDQzTU9tElKUDgzG4DouQIAUAlIwHNP6Hq6qTb147e9NrddNBoSoCIWcYFWVKD1y3rYsay6zUxqNjpger85eXQczYFkOx4YSTto431MJqZVtar1url0720OAIgYEMfi3qgWPlhz7sevzN55p+7dg4tOardhWithVcJVrK0mID8frdjW07DtTOXNKWduFWwwIQYCqb1y14FpJ3q+tL8yrfqnpdOVQf3SzaVvkWKYNSbbPl+LJD/f/sauhZd+J6vmrL5fk/lRfvzIfAAsA8I1Yk3pSvRPCU3M+O12z6LUde07uE467MW2czyM04XkkfOfPmnM9lcdWzK35Jyfj4zsP6XkqMlhESYBBF2ftaLwnkuLhcGHmBy0vzl9Tt7v5UG5XpLMofKdzeVNryalZk5bcnZrz6W1dqkQ0dr2vHxcAgIJBv/T7g6px58ovBLgqZtlWvhR6diS2bfmpq4eRzvTN3KmvRyb69oaFMH2SdMt0927fc7KuvLxcE5cvFzMRMTt8QAhJXoBveuSQbbuLqLt7gC7dvNut01CXchI6oI2MWL29kf5GANTeHnJFIBBQfr9fdvyFn12io4/lZKYUd/efWPHhd8821MwpbK4u27Chqe3weEWr0gWkNRzfeuijM7cNwyCipNEYxAAtbljsC25cVsuFhZPra+YUvlo959LBLUv45MvlWzkzM/3r6oVVAMAGRPIj6Z59DYMQCIAA9WXtssrbGSmne0xbKOJEgUemeHtji1YfbQsZxcXegP+KQwEoBkaZYRhEY6dUZmSIzqLoEzmOOuWYdr49YiJB4pMLj09Zv+XWVasiEHIBwDBAOwJgsGHckzMqbzQ/YFTnvbvtuXfe3rR4nQFDEICg3y/vnzWAB3bBzMQAMYPwP8GAYOYHe1emTcvCGDrfh2gYhggG/XKMlR4AGVPZOXv2+P8AuvrzpeuV45oAAAAASUVORK5CYII=" width="16" height="20" style="display:inline-block;vertical-align:middle">',
  nest_geruimd_full:  '<img src="data:image/png;base64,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" width="28" height="36" style="display:inline-block;vertical-align:middle">',
  nest_geruimd_small: '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABEAAAAWCAYAAAAmaHdCAAAE5UlEQVR42l1UWWxUZRT+/v+/987cdkr31k6H1ZalQ+m000gFTBEkBqNFgyNr1Ig2Eh/whaAGvdaIRB80oj4UTcAgEdvIWkQMESpohS7IYl2ILQiF0pZC25m7zF2ODzBGOU/n5Mt3Tr6zMdxlpIEfQy1PxfO7C4g1N7upuPWlmiomOW9YDk4u+qRjc1MsJtg3aytnFahije3SnkEDp+q2dup3J66vj8qrVanKJ7xltkeTHQc7juZ27H3sWlQcKOp02d7nKlaNzxRfCIlhxPAsj+F3IuqxiekyZ64gNwtMzM7LUAr7R+0TlkPrT94wuxqau5OpIgwAXo2V5Ef9aoWqYJItMEFhTMhGcshRfdU2YyvH4kZdNrFBlqGWSoKXSUQ5nDGXSax/xHT2sfNlZYHgNVPk3OwZ+a+E9z54ca1sGyu5bURMm9rGksmmt9/Z99kdmG9bVzGutJ8eTjq4yPSqmRcEg9SbxhdMP362t/H1pbNNv2+H3ydKTcuB5biQOQByYep2l6rry1/ecuTCpWmVwWJf8hABQmzIz5+XpipzcxL2g5OXROyh3MDONEkqGtMt27Yd5jgu8zx4lu06Al5oVFGeeKEk1DNneGS7SFfKTcf9jgHASKS8cRyj+ptZCrZHi5AIqN44SeHEOZKWBcuywAEYgJftEX+6vQ95I0mMkLcl63T3OkYAZ4DXs+i+9slXRyuH8lTsqr1XJBQFiuPCZYAgQsJ1IcV1PNveZ98zZotLGUrLpBNnllAsJsSbAHI2Lq88V5a3wW9acknvTV48OMbOZstIcAYfEWxFhmJZWHXqCoIDOmufkcu/rA7Ja8qn76zYvlvnDCBb2KrfRdqhSBCd4QJWfMPAM2euI0sIGGk+CMPEivY+FA/oaCvJ5Aem5sNne1N6FD2bAcQAgIjYuxuX9kiymGQIeItP9/Ho+QFcG5+JPdEg6jqvInRlFJ3Tc7FvZqGrEvGxUb1r88dHqjUNnGtarcQYI+LisCQ4WDzp7Z+ej66ZhSga0lH//V8IDSXwSzgfB8KFUFyQJAmmqmrz7ZWp5RIw3wNaQZy/b3tUL3PGPUmio9PyWWn/GDLGLMTTZBwaH4BuWl5BepqIJ8zLGEp8SATGWKvLGxoaPE3T+GsNX/3p2d5uNSfAZdP0nmy7iIy4hcGAjEDcwerOfuRyQZbnMH04/nbD561mc3OMAyABAK3HWkHdMXEik30L5i5cffp6UejvW3QqV+FbpmahSJExrfeWXWp5vCMgPtq09eimjvqovOiVI86/B5jalV5M9AerMloU0MJfgwH6tFiFokhM8sneij+GefnlOOC6R9pcvmxOd/dwisdTzuHCWemF0ayDiiQtHFCltv3VITsULGA56enJTEXiu2bkn9TJ24UM/0OVCms5PqE8mwFeEyA4A7yfQjXqA0HaoypiQdyy9xf++Pg8ePx5z0qaVtJU9LjVYblyXfqZ31YkjGSTP025vzoPLR1ToplPAS62Taz1G5XlB2lulPRIeLeGWonotsyN6x6Z8db6xY/GYjEFACgWEzFA6JGyr2luFZlVM1s7otFMGJHyk1RTSUZFuLkRUZkARgDXNI3/7/cS2B2MaaiVjIpwM9VEyIiEz8GIhH9OVISPNSIqsztNThE1TeOaViulBpAaAgGsEVHZiIRbExXhH/4BTRw+aPkvjewAAAAASUVORK5CYII=" width="17" height="22" style="display:inline-block;vertical-align:middle">',
  lokpot_full:  '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMCA0MCIgd2lkdGg9IjMwIiBoZWlnaHQ9IjQwIj48cmVjdCB4PSIzLjUiIHk9IjEwIiB3aWR0aD0iMjMiIGhlaWdodD0iMjgiIHJ4PSI2IiBmaWxsPSIjZThmMWY2IiBmaWxsLW9wYWNpdHk9Ii45MiIgc3Ryb2tlPSIjMzM0MTU1IiBzdHJva2Utd2lkdGg9IjEuNiIvPjxwYXRoIGQ9Ik01IDI0aDIwdjhhNSA1IDAgMCAxLTUgNUgxMGE1IDUgMCAwIDEtNS01eiIgZmlsbD0iI2Y1OWUwYiIvPjxwYXRoIGQ9Ik01IDI0aDIwIiBzdHJva2U9IiNiNDUzMDkiIHN0cm9rZS13aWR0aD0iMSIvPjxwYXRoIGQ9Ik04LjUgMTV2MTMiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWNhcD0icm91bmQiIG9wYWNpdHk9Ii45Ii8+PHJlY3QgeD0iMS41IiB5PSIyIiB3aWR0aD0iMjciIGhlaWdodD0iOSIgcng9IjIuNSIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuNiIvPjxwYXRoIGQ9Ik02IDQuNXY0TTEwIDQuNXY0TTE0IDQuNXY0TTE4IDQuNXY0TTIyIDQuNXY0IiBzdHJva2U9IiNiMzAwMDAiIHN0cm9rZS13aWR0aD0iMS4xIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48cmVjdCB4PSIzLjUiIHk9IjMuNCIgd2lkdGg9IjIzIiBoZWlnaHQ9IjEuNiIgcng9Ii44IiBmaWxsPSIjZmZmIiBvcGFjaXR5PSIuMzUiLz48L3N2Zz4=" width="27" height="36" style="display:inline-block;vertical-align:middle;filter:drop-shadow(0 0 1.5px #fff) drop-shadow(0 1px 2px rgba(0,0,0,.45))">',
  lokpot_small:  '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMCA0MCIgd2lkdGg9IjMwIiBoZWlnaHQ9IjQwIj48cmVjdCB4PSIzLjUiIHk9IjEwIiB3aWR0aD0iMjMiIGhlaWdodD0iMjgiIHJ4PSI2IiBmaWxsPSIjZThmMWY2IiBmaWxsLW9wYWNpdHk9Ii45MiIgc3Ryb2tlPSIjMzM0MTU1IiBzdHJva2Utd2lkdGg9IjEuNiIvPjxwYXRoIGQ9Ik01IDI0aDIwdjhhNSA1IDAgMCAxLTUgNUgxMGE1IDUgMCAwIDEtNS01eiIgZmlsbD0iI2Y1OWUwYiIvPjxwYXRoIGQ9Ik01IDI0aDIwIiBzdHJva2U9IiNiNDUzMDkiIHN0cm9rZS13aWR0aD0iMSIvPjxwYXRoIGQ9Ik04LjUgMTV2MTMiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWNhcD0icm91bmQiIG9wYWNpdHk9Ii45Ii8+PHJlY3QgeD0iMS41IiB5PSIyIiB3aWR0aD0iMjciIGhlaWdodD0iOSIgcng9IjIuNSIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuNiIvPjxwYXRoIGQ9Ik02IDQuNXY0TTEwIDQuNXY0TTE0IDQuNXY0TTE4IDQuNXY0TTIyIDQuNXY0IiBzdHJva2U9IiNiMzAwMDAiIHN0cm9rZS13aWR0aD0iMS4xIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48cmVjdCB4PSIzLjUiIHk9IjMuNCIgd2lkdGg9IjIzIiBoZWlnaHQ9IjEuNiIgcng9Ii44IiBmaWxsPSIjZmZmIiBvcGFjaXR5PSIuMzUiLz48L3N2Zz4=" width="16" height="21" style="display:inline-block;vertical-align:middle;filter:drop-shadow(0 0 1.5px #fff) drop-shadow(0 1px 2px rgba(0,0,0,.45))">',
  val_full:  '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0NiAzOCIgd2lkdGg9IjQ2IiBoZWlnaHQ9IjM4Ij48ZGVmcz48Y2xpcFBhdGggaWQ9ImoiPjxwYXRoIGQ9Ik0xMyA1LjUgSDM3IGE2LjUgNi41IDAgMCAxIDYuNSA2LjUgVjIwIGE2LjUgNi41IDAgMCAxIC02LjUgNi41IEgxM1oiLz48L2NsaXBQYXRoPjwvZGVmcz48ZyB0cmFuc2Zvcm09InJvdGF0ZSgtNiAyMyAxOSkiPjwhLS0gdHdlZSBwb290amVzIHdhYXIgZGUgdmFsIG9wIGxldW50IC0tPjxwYXRoIGQ9Ik01LjUgMjUgTDIuMiAzNC44IEg4LjIgTDEyIDI3WiIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuMyIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxwYXRoIGQ9Ik0xNCAyNy41IEwxNyAzNC44IEgyMyBMMTkuNSAyNS41WiIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuMyIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwhLS0gZ2xhemVuIHBvdCBvcCB6aWpuIGthbnQgLS0+PHBhdGggZD0iTTEzIDUuNSBIMzcgYTYuNSA2LjUgMCAwIDEgNi41IDYuNSBWMjAgYTYuNSA2LjUgMCAwIDEgLTYuNSA2LjUgSDEzWiIgZmlsbD0iI2U4ZjFmNiIgZmlsbC1vcGFjaXR5PSIuOTUiLz48cmVjdCB4PSIxMyIgeT0iMTcuNSIgd2lkdGg9IjMyIiBoZWlnaHQ9IjEwIiBmaWxsPSIjZjU5ZTBiIiBjbGlwLXBhdGg9InVybCgjaikiLz48cGF0aCBkPSJNMTMgMTcuNSBINDQiIHN0cm9rZT0iI2I0NTMwOSIgc3Ryb2tlLXdpZHRoPSIuOSIgY2xpcC1wYXRoPSJ1cmwoI2opIi8+PHBhdGggZD0iTTIwIDkuMiBIMzYiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjgiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgb3BhY2l0eT0iLjkiLz48cGF0aCBkPSJNMTMgNS41IEgzNyBhNi41IDYuNSAwIDAgMSA2LjUgNi41IFYyMCBhNi41IDYuNSAwIDAgMSAtNi41IDYuNSBIMTNaIiBmaWxsPSJub25lIiBzdHJva2U9IiMzMzQxNTUiIHN0cm9rZS13aWR0aD0iMS41Ii8+PCEtLSB0cmVjaHRlcmRla3NlbCBtZXQgZ2FhdGplcyAtLT48ZWxsaXBzZSBjeD0iMTMiIGN5PSIxNiIgcng9IjguMiIgcnk9IjExLjIiIGZpbGw9IiNmZjFhMWEiIHN0cm9rZT0iIzdmMGQwZCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz48ZyBzdHJva2U9IiNmZmYzZjMiIHN0cm9rZS13aWR0aD0iMS4zIiBzdHJva2UtbGluZWNhcD0icm91bmQiIG9wYWNpdHk9Ii45NSI+PGxpbmUgeDE9IjE4LjcyIiB5MT0iMTYuMDAiIHgyPSIyMC4yMiIgeTI9IjE2LjAwIi8+PGxpbmUgeDE9IjE4LjM4IiB5MT0iMTguNzYiIHgyPSIxOS43OCIgeTI9IjE5LjM3Ii8+PGxpbmUgeDE9IjE3LjM4IiB5MT0iMjEuMTgiIHgyPSIxOC41MyIgeTI9IjIyLjM0Ii8+PGxpbmUgeDE9IjE1Ljg2IiB5MT0iMjIuOTgiIHgyPSIxNi42MSIgeTI9IjI0LjU0Ii8+PGxpbmUgeDE9IjEzLjk5IiB5MT0iMjMuOTQiIHgyPSIxNC4yNSIgeTI9IjI1LjcxIi8+PGxpbmUgeDE9IjEyLjAxIiB5MT0iMjMuOTQiIHgyPSIxMS43NSIgeTI9IjI1LjcxIi8+PGxpbmUgeDE9IjEwLjE0IiB5MT0iMjIuOTgiIHgyPSI5LjM5IiB5Mj0iMjQuNTQiLz48bGluZSB4MT0iOC42MiIgeTE9IjIxLjE4IiB4Mj0iNy40NyIgeTI9IjIyLjM0Ii8+PGxpbmUgeDE9IjcuNjIiIHkxPSIxOC43NiIgeDI9IjYuMjIiIHkyPSIxOS4zNyIvPjxsaW5lIHgxPSI3LjI4IiB5MT0iMTYuMDAiIHgyPSI1Ljc4IiB5Mj0iMTYuMDAiLz48bGluZSB4MT0iNy42MiIgeTE9IjEzLjI0IiB4Mj0iNi4yMiIgeTI9IjEyLjYzIi8+PGxpbmUgeDE9IjguNjIiIHkxPSIxMC44MiIgeDI9IjcuNDciIHkyPSI5LjY2Ii8+PGxpbmUgeDE9IjEwLjE0IiB5MT0iOS4wMiIgeDI9IjkuMzkiIHkyPSI3LjQ2Ii8+PGxpbmUgeDE9IjEyLjAxIiB5MT0iOC4wNiIgeDI9IjExLjc1IiB5Mj0iNi4yOSIvPjxsaW5lIHgxPSIxMy45OSIgeTE9IjguMDYiIHgyPSIxNC4yNSIgeTI9IjYuMjkiLz48bGluZSB4MT0iMTUuODYiIHkxPSI5LjAyIiB4Mj0iMTYuNjEiIHkyPSI3LjQ2Ii8+PGxpbmUgeDE9IjE3LjM4IiB5MT0iMTAuODIiIHgyPSIxOC41MyIgeTI9IjkuNjYiLz48bGluZSB4MT0iMTguMzgiIHkxPSIxMy4yNCIgeDI9IjE5Ljc4IiB5Mj0iMTIuNjMiLz48L2c+PGVsbGlwc2UgY3g9IjEzIiBjeT0iMTYiIHJ4PSI1LjciIHJ5PSI3LjUiIGZpbGw9IiNmZjFhMWEiIHN0cm9rZT0iIzdmMGQwZCIgc3Ryb2tlLXdpZHRoPSIxLjEiLz48ZWxsaXBzZSBjeD0iMTMuOCIgY3k9IjE2IiByeD0iNC40IiByeT0iNi4yIiBmaWxsPSIjNWEwYTBhIi8+PGVsbGlwc2UgY3g9IjE0LjgiIGN5PSIxNiIgcng9IjIuMiIgcnk9IjMuMSIgZmlsbD0iI2U4ZjFmNiIvPjwvZz48L3N2Zz4=" width="40" height="33" style="display:inline-block;vertical-align:middle;filter:drop-shadow(0 0 1.5px #fff) drop-shadow(0 1px 2px rgba(0,0,0,.45))">',
  val_small:  '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0NiAzOCIgd2lkdGg9IjQ2IiBoZWlnaHQ9IjM4Ij48ZGVmcz48Y2xpcFBhdGggaWQ9ImoiPjxwYXRoIGQ9Ik0xMyA1LjUgSDM3IGE2LjUgNi41IDAgMCAxIDYuNSA2LjUgVjIwIGE2LjUgNi41IDAgMCAxIC02LjUgNi41IEgxM1oiLz48L2NsaXBQYXRoPjwvZGVmcz48ZyB0cmFuc2Zvcm09InJvdGF0ZSgtNiAyMyAxOSkiPjwhLS0gdHdlZSBwb290amVzIHdhYXIgZGUgdmFsIG9wIGxldW50IC0tPjxwYXRoIGQ9Ik01LjUgMjUgTDIuMiAzNC44IEg4LjIgTDEyIDI3WiIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuMyIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxwYXRoIGQ9Ik0xNCAyNy41IEwxNyAzNC44IEgyMyBMMTkuNSAyNS41WiIgZmlsbD0iI2ZmMWExYSIgc3Ryb2tlPSIjN2YwZDBkIiBzdHJva2Utd2lkdGg9IjEuMyIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwhLS0gZ2xhemVuIHBvdCBvcCB6aWpuIGthbnQgLS0+PHBhdGggZD0iTTEzIDUuNSBIMzcgYTYuNSA2LjUgMCAwIDEgNi41IDYuNSBWMjAgYTYuNSA2LjUgMCAwIDEgLTYuNSA2LjUgSDEzWiIgZmlsbD0iI2U4ZjFmNiIgZmlsbC1vcGFjaXR5PSIuOTUiLz48cmVjdCB4PSIxMyIgeT0iMTcuNSIgd2lkdGg9IjMyIiBoZWlnaHQ9IjEwIiBmaWxsPSIjZjU5ZTBiIiBjbGlwLXBhdGg9InVybCgjaikiLz48cGF0aCBkPSJNMTMgMTcuNSBINDQiIHN0cm9rZT0iI2I0NTMwOSIgc3Ryb2tlLXdpZHRoPSIuOSIgY2xpcC1wYXRoPSJ1cmwoI2opIi8+PHBhdGggZD0iTTIwIDkuMiBIMzYiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjgiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgb3BhY2l0eT0iLjkiLz48cGF0aCBkPSJNMTMgNS41IEgzNyBhNi41IDYuNSAwIDAgMSA2LjUgNi41IFYyMCBhNi41IDYuNSAwIDAgMSAtNi41IDYuNSBIMTNaIiBmaWxsPSJub25lIiBzdHJva2U9IiMzMzQxNTUiIHN0cm9rZS13aWR0aD0iMS41Ii8+PCEtLSB0cmVjaHRlcmRla3NlbCBtZXQgZ2FhdGplcyAtLT48ZWxsaXBzZSBjeD0iMTMiIGN5PSIxNiIgcng9IjguMiIgcnk9IjExLjIiIGZpbGw9IiNmZjFhMWEiIHN0cm9rZT0iIzdmMGQwZCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz48ZyBzdHJva2U9IiNmZmYzZjMiIHN0cm9rZS13aWR0aD0iMS4zIiBzdHJva2UtbGluZWNhcD0icm91bmQiIG9wYWNpdHk9Ii45NSI+PGxpbmUgeDE9IjE4LjcyIiB5MT0iMTYuMDAiIHgyPSIyMC4yMiIgeTI9IjE2LjAwIi8+PGxpbmUgeDE9IjE4LjM4IiB5MT0iMTguNzYiIHgyPSIxOS43OCIgeTI9IjE5LjM3Ii8+PGxpbmUgeDE9IjE3LjM4IiB5MT0iMjEuMTgiIHgyPSIxOC41MyIgeTI9IjIyLjM0Ii8+PGxpbmUgeDE9IjE1Ljg2IiB5MT0iMjIuOTgiIHgyPSIxNi42MSIgeTI9IjI0LjU0Ii8+PGxpbmUgeDE9IjEzLjk5IiB5MT0iMjMuOTQiIHgyPSIxNC4yNSIgeTI9IjI1LjcxIi8+PGxpbmUgeDE9IjEyLjAxIiB5MT0iMjMuOTQiIHgyPSIxMS43NSIgeTI9IjI1LjcxIi8+PGxpbmUgeDE9IjEwLjE0IiB5MT0iMjIuOTgiIHgyPSI5LjM5IiB5Mj0iMjQuNTQiLz48bGluZSB4MT0iOC42MiIgeTE9IjIxLjE4IiB4Mj0iNy40NyIgeTI9IjIyLjM0Ii8+PGxpbmUgeDE9IjcuNjIiIHkxPSIxOC43NiIgeDI9IjYuMjIiIHkyPSIxOS4zNyIvPjxsaW5lIHgxPSI3LjI4IiB5MT0iMTYuMDAiIHgyPSI1Ljc4IiB5Mj0iMTYuMDAiLz48bGluZSB4MT0iNy42MiIgeTE9IjEzLjI0IiB4Mj0iNi4yMiIgeTI9IjEyLjYzIi8+PGxpbmUgeDE9IjguNjIiIHkxPSIxMC44MiIgeDI9IjcuNDciIHkyPSI5LjY2Ii8+PGxpbmUgeDE9IjEwLjE0IiB5MT0iOS4wMiIgeDI9IjkuMzkiIHkyPSI3LjQ2Ii8+PGxpbmUgeDE9IjEyLjAxIiB5MT0iOC4wNiIgeDI9IjExLjc1IiB5Mj0iNi4yOSIvPjxsaW5lIHgxPSIxMy45OSIgeTE9IjguMDYiIHgyPSIxNC4yNSIgeTI9IjYuMjkiLz48bGluZSB4MT0iMTUuODYiIHkxPSI5LjAyIiB4Mj0iMTYuNjEiIHkyPSI3LjQ2Ii8+PGxpbmUgeDE9IjE3LjM4IiB5MT0iMTAuODIiIHgyPSIxOC41MyIgeTI9IjkuNjYiLz48bGluZSB4MT0iMTguMzgiIHkxPSIxMy4yNCIgeDI9IjE5Ljc4IiB5Mj0iMTIuNjMiLz48L2c+PGVsbGlwc2UgY3g9IjEzIiBjeT0iMTYiIHJ4PSI1LjciIHJ5PSI3LjUiIGZpbGw9IiNmZjFhMWEiIHN0cm9rZT0iIzdmMGQwZCIgc3Ryb2tlLXdpZHRoPSIxLjEiLz48ZWxsaXBzZSBjeD0iMTMuOCIgY3k9IjE2IiByeD0iNC40IiByeT0iNi4yIiBmaWxsPSIjNWEwYTBhIi8+PGVsbGlwc2UgY3g9IjE0LjgiIGN5PSIxNiIgcng9IjIuMiIgcnk9IjMuMSIgZmlsbD0iI2U4ZjFmNiIvPjwvZz48L3N2Zz4=" width="22" height="18" style="display:inline-block;vertical-align:middle;filter:drop-shadow(0 0 1.5px #fff) drop-shadow(0 1px 2px rgba(0,0,0,.45))">',
};

function makeDivIcon(imgHtml, _bg, _border, size){
  // Voeg attrs toe aan img tags om browser "afbeelding opslaan" te blokkeren
  const safeHtml = imgHtml.replace(/<img /g,
    '<img draggable="false" oncontextmenu="return false" ');
  // Transparante overlay div over de img — vangt long-press events op
  // zodat de browser de onderliggende img niet als download-target ziet
  const overlay = '<div style="position:absolute;inset:0;z-index:1;-webkit-touch-callout:none;user-select:none;touch-action:none" oncontextmenu="return false"></div>';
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
const ICONS = {
  hoornaar:(a,sz='full')=>makeDivIcon(
    sz==='full'
      ? IMG.hoornaar_full + (a ? '<span style="font-size:10px;font-weight:900;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;line-height:1">\xD7'+a+'</span>' : '')
      : IMG.hoornaar_small,
    '','',sz),
  nest:(sz='full')=>makeDivIcon(
    sz==='full' ? IMG.nest_full          : IMG.nest_small,
    '','',sz),
  nest_geruimd:(sz='full')=>makeDivIcon(
    sz==='full' ? IMG.nest_geruimd_full  : IMG.nest_geruimd_small,
    '','',sz),
  lokpot:(sz='full')=>makeDivIcon(
    sz==='full' ? IMG.lokpot_full        : IMG.lokpot_small,
    '','',sz),
  val:(sz='full')=>makeDivIcon(
    sz==='full' ? IMG.val_full          : IMG.val_small,
    '','',sz),
  pending:(sz='full')=>makeDivIcon(sz==='full'?'\u23F3':'\u23F3','','',sz),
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

// ── Inline icoon HTML voor gebruik buiten kaart (filter, acties, overzicht) ──
function iconHtml(type, size=16) {
  const img = IMG[type+'_small'] || IMG[type+'_full'];
  if (img) return img.replace(/width="\d+"/, `width="${size}"`).replace(/height="\d+"/, `height="${size}"`);
  // Fallback emoji
  const em = { hoornaar:'🐝', nest:'🪹', nest_geruimd:'✅', lokpot:'🪤', val:'🪝', polygon:'⬡' };
  return em[type] || '📍';
}

// Stip-iconen: kleur + één letter als herkenbaarheid
const DOTS = {
  hoornaar: (sz)=>makeDotIcon('#cc2222', (sz===true||sz==='micro')?'':'W', sz==='micro'?5:sz===true?8:13),
  nest:     (sz)=>makeDotIcon('#334466', (sz===true||sz==='micro')?'':'N', sz==='micro'?5:sz===true?8:13),
  nest_geruimd:(sz)=>makeDotIcon('#1a7a40',(sz===true||sz==='micro')?'':'G', sz==='micro'?5:sz===true?8:13),
  lokpot:   (sz)=>makeDotIcon('#e11d1d', (sz===true||sz==='micro')?'':'L', sz==='micro'?5:sz===true?8:13),
  val:      (sz)=>makeDotIcon('#8b6030', (sz===true||sz==='micro')?'':'V', sz==='micro'?5:sz===true?8:13),
  pending:  (sz)=>makeDotIcon('#888888', (sz===true||sz==='micro')?'':'?', sz==='micro'?5:sz===true?8:13),
};

// Geeft juist icoon terug op basis van huidig zoomniveau
function getIconForMarker(meta, zoomOverride){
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
  if(!canWrite()) return;  // volunteer mag iconen plaatsen, pending/andere niet
  closeContextMenu();
  const el=document.createElement('div');
  el.className='ctx-menu';
  // Fix 267/268: tijdens opsporingsmodus ÉN opsporing-bij-één-potje tonen we ALLEEN de
  // vlaggetjes-opties (om zendersignaal te markeren) i.p.v. de normale iconen — die zijn
  // toch al verborgen in beide gevallen.
  if(_trackingMode || _potFocusId){
    const hasFlags = allMarkers.some(m => m._meta?.type==='vlag');
    // Fix 279: 'Dichtstbijzijnde cirkel verwijderen' toevoegen — direct op de cirkel zelf
    // lang-indrukken botst vaak met Geoman's eigen sleep/vergroot-handvatten (elke kleine
    // vingerbeweging tijdens het indrukken wordt dan als 'verslepen' geïnterpreteerd,
    // waardoor het contextmenu op de cirkel zelf onbetrouwbaar is). Dit werkt wel altijd.
    let nearestCircle = null, nearestDist = Infinity;
    allSearchCircles.forEach(c => {
      const d = latlng.distanceTo(c.getLatLng());
      if(d < nearestDist){ nearestDist = d; nearestCircle = c; }
    });
    const circleDeleteBtn = nearestCircle
      ? '<button data-act="delete_circle">🗑️ Dichtstbijzijnde zoekcirkel verwijderen</button>' : '';
    el.innerHTML=`<h4>📡 Signaal markeren</h4>
    <button data-flag="felgroen">🟢 Vlag: fel groen</button>
    <button data-flag="lichtgroen">🟢 Vlag: licht groen</button>
    <button data-flag="oranje">🟠 Vlag: oranje</button>
    ${hasFlags ? '<button data-flag="clear">🗑️ Alle vlaggetjes wissen</button>' : ''}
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
  el.innerHTML=`<h4>Nieuw icoon</h4>
  <button data-act="mk" data-type="hoornaar">Waarneming</button>
  <button data-act="mk" data-type="nest">Nest gevonden</button>
  <button data-act="mk" data-type="nest_geruimd">Nest geruimd</button>
  <button data-act="mk" data-type="lokpot">Lokpot</button>
  <button data-act="mk" data-type="val">Val geplaatst</button>`;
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
  closeContextMenu(); const isLokpot=(marker._meta||{}).type==='lokpot';
  const isVpin=(marker._meta||{}).type==='vpin';
  const isFocused = isLokpot && _potFocusId === marker._meta?.potId;
  const el=document.createElement('div'); el.className='ctx-menu';
  el.innerHTML=`<h4>Icoon</h4>
  ${canWrite() && !isVpin?'<button data-act="move">✋ Verplaatsen</button>':''}
  ${isVpin?'<button data-act="renumber">🔢 Nummer wijzigen</button>':'<button data-act="edit">✏️ Eigenschappen</button>'}
  ${isLokpot?'<button data-act="new_line">📐 Zichtlijn toevoegen</button>':''}
  ${isLokpot?`<button data-act="pot_focus">${isFocused ? '🎯 Opsporing stoppen' : '🎯 Opsporing starten hier'}</button>`:''}
  ${canWrite()?'<button data-act="delete">🗑️ Verwijderen</button>':''}`;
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
        openPropModal({ type: marker._meta.type, init: {...marker._meta, _latlng: marker.getLatLng()}, onSave:(vals)=>{ applyPropsToMarker(marker, vals); persistMarker(marker); }});
      } else if(act==='new_line'){
        startSightLine(marker);
      } else if(act==='pot_focus'){
        _setPotFocus(isFocused ? null : marker._meta?.potId);
      } else if(act==='delete'){
        deleteMarkerAndAssociations(marker);
        if(marker._meta?.id){ deleteMarkerFromCloud(marker._meta.id); }
      }
    },0);
  });
  document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
  document.addEventListener('keydown',escClose); document.addEventListener('click',closeContextMenuOnce,true);
}
function openLineContextMenu(line, x, y){
  closeContextMenu();
  const note = line._meta?.note || '';
  const isHidden = _hiddenLineIds.has(line._meta?.id);
  const el=document.createElement('div'); el.className='ctx-menu';
  el.innerHTML=`<h4>Zichtlijn</h4>
  <button data-act="color">🎨 Kleur</button>
  <button data-act="note">📝 Opmerking</button>
  <button data-act="toggle_visibility">${isHidden ? '👁️ Weer tonen' : '🙈 Verbergen (alleen bij mij)'}</button>
  <button data-act="fix_sector">🔧 Sector herstellen</button>
  <button data-act="delete">🗑️ Verwijderen</button>`;
  el.addEventListener('click',ev=>{
    const b=ev.target.closest('button'); if(!b) return; const act=b.dataset.act;
    closeContextMenu();
    if(act==='delete'){ deleteSightLine(line,true); }
    else if(act==='color'){ openColorModal(line._meta?.color||'#ffcc00', col=>{ setSightLineColor(line,col,true); }); }
    else if(act==='note'){ openLineNoteModal(line); }
    else if(act==='toggle_visibility'){ _toggleLineVisibility(line); }
    else if(act==='fix_sector'){
      // Verwijder en hermaak de sector voor deze lijn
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
  });
  document.body.appendChild(el); contextMenuEl=el; positionMenu(el,x,y);
  document.addEventListener('keydown',escClose); document.addEventListener('click',closeContextMenuOnce,true);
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
function openPropModal({type, init={}, onSave, readOnly=false}){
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
  const titles = { hoornaar:'Waarneming', nest:'Nest gevonden', nest_geruimd:'Nest geruimd', lokpot:'Lokpot', val:'Val geplaatst' };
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
  // Zenderactie — alleen bij lokpot
  const pmSenderRow = document.getElementById('pm-sender-row');
  if(pmSenderRow) pmSenderRow.style.display = (type==='lokpot' ? 'block' : 'none');
  if(type==='lokpot'){
    const senderVal = init.sender || 'nee';
    const jaEl = document.getElementById('pm-sender-ja');
    const neeEl = document.getElementById('pm-sender-nee');
    if(jaEl) jaEl.checked = (senderVal === 'ja');
    if(neeEl) neeEl.checked = (senderVal !== 'ja');
  }
  // Nesttype — alleen bij nest
  const pmNesttypeRow = document.getElementById('pm-nesttype-row');
  if(pmNesttypeRow) pmNesttypeRow.style.display = (type==='nest' ? 'block' : 'none');
  if(type==='nest'){
    const pmNesttype = document.getElementById('pm-nesttype');
    if(pmNesttype) pmNesttype.value = init.nesttype || '';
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
  }
  // Val-specifiek — alleen bij val
  const pmValRow = document.getElementById('pm-val-row');
  if(pmValRow) pmValRow.style.display = (type==='val' ? 'block' : 'none');
  if(type==='val'){
    const pmValtype      = document.getElementById('pm-valtype');
    const pmKoninginnen  = document.getElementById('pm-koninginnen');
    if(pmValtype)     pmValtype.value     = init.valtype     || '';
    if(pmKoninginnen) pmKoninginnen.value = init.koninginnen != null ? init.koninginnen : '';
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
          a.href = link; a.target = '_blank';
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
  ['pm-sender-ja','pm-sender-nee','pm-succes-ja','pm-succes-nee'].forEach(id=>{ const el=document.getElementById(id); if(el) el.disabled=ro; });
  if (pmPhotoRemove) pmPhotoRemove.style.display = (ro || !init.photoUrl) ? 'none' : 'inline-block';
  if(pmSave2) pmSave2.style.display = ro ? 'none' : '';
  if(pmCancel2) pmCancel2.textContent = ro ? 'Sluiten' : 'Annuleren';
  // Hint tonen bij read-only eigen markers (niet bij GBIF/import)
  const isImportMarker = init.source === 'GBIF' || init.source === 'waarneming.nl';
  let hintEl = document.getElementById('pm-edit-hint');
  if (!hintEl) {
    hintEl = document.createElement('div');
    hintEl.id = 'pm-edit-hint';
    hintEl.style.cssText = 'font-size:11px;color:#94a3b8;margin-top:8px;text-align:center';
    pmCancel2?.parentElement?.appendChild(hintEl);
  }
  hintEl.textContent = (ro && !isImportMarker && canWrite()) ? '✏️ Lang indrukken op het icoon om te wijzigen' : '';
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
      const jaEl2 = document.getElementById('pm-sender-ja');
      vals.sender = (jaEl2?.checked) ? 'ja' : 'nee';
    }
    if(type==='nest'){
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
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_hoornaar" checked/> <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAAWCAYAAADNX8xBAAAE7UlEQVR42m2Ua2wUVRTH/3Nnd2en+6bdbp+0S0voCygPm1I1xVJoFVKwumtiYquf1BCMETRAJMNCDMQoYCsmmvDSGEw3IUQUBERaqLSxYKu25WEp9EW7fWxf2+3OzM5cP7RbS+B+ujfnnN/NOed/DoPZQwHmkGtJjgyaKak0bCDRF7Z7G6cFgHgAFQADgO7ZklGoZRDPEqVvYIr+Uf1Lh4hZ4xPno+KUzBBV81iWnjt8qdcvCCDZ7S7mytCfmzg9Hek3dTZ4vVCeFosaF9i/D0StisBduXF296rYLa4sGAHAnZeY78pPSo/4N+8zZJ+oTNFH3gQABAHE7YVqsoqmB6c0+QDgbRkYsZlMZUHToh+LVqTUaDj+0/DUSAgA7n3NpRmt8uI3U7skQZhhEADweKBSAYzzXaWW0THptFW/EAAvEs6ZsHiFzexIyaRR1h7/hE5DKQzcAmV9c5x0DntBPR6oj9WI0pn7SAMSxE5S0dqsVglnDGtEnYUnLDs6PdTT0T5km+4+Of4GZ1ZbHOWopxSEYWZAJAJiGFCvGySmAH3Hj+ke/lBnXK3TcCZneuap+IWLKwxak7x+Oe/86oQRjnLUC8L/kMdAANCWBQoAe66GTqssH7MoVpsYUNgBCZq6jHijQSOLWQfrJr58WrM0c6nVgGXcUK7vZIt/bdMFEhS5ODgtNTT5hj7WE3KzlPdrgjxblrUh5m5x1kTcix7p55oasG73jAwIpWAikK7v2WKbnVl+t0snhhW5pL4vPJSVnn6hwG73nekWR3kNcgI+JS3OEbb3nyRutxsKFUCoMC+z3hPa3NaDuj0AcLjEdvTbcpMXcBgybIacmaaYFxwtNe2rLjVfAYDbBzTbu4+zJXM1bvnEkMPxqhNaVcrcJl7cUWBOWxZNO1gS3uoLKX3tStxnk5Py2FpN/25Jz0fFWHRnewJ0w85LE5fvVHFFHFSHJGo6yfAoyOi49vfMbeJFALBCOsLpVNrrCzdmZ5CtrhI5/dVnghnrljBl8mi4V5LFIb0sVQHQZLwn/tbXI/8UCJBpzNfRrjzDC99t4umxcnODAzBAm1tRVFiiWJ3Lds266b/ZZKw5+5qZvr+Ce2f+pDIRidd6CsnGtU0NSxdqV94fZ488y/kDgWy+8sGYNYl2jl4rMIS6mx5AP24z3E+O0e2+3TPt6x61Lq1qGRj2ukAIakE8HqjPPX/zFauVX82aokhOcmjCN4m7j6aYSXBTSk6q/EgfhXvDErmxMkn0hQgZt0abHHEOZSsD0LZBMKQ9dkaENktUhSnaBplVL6bEBidMhOjTZNlh8SuK7KOOoB9rzAyNdyaqJMaK6pDWrOgM/FuVKdB76hAmXi+UykLojXb7S8My15ie5N+parl/Wgc0Nzg5HEy2BIctetUwGELsoERu+jRRTWucI2dE8J54u3lhwpL41LkR4QJQVK1x77VH8aW2BWqiqLBtb9+S7vj70WzpR/JgN3K7xmD9K6hcztkcaOqTtMt2nG7dPxbWbouOThh+Yl7oeZjvVetfjyy6z/OR2LiRGawtAj20Chsifv8eYjc/rIJzfiwBACqAnP8inevs0JeJY7geMW5vRN/tcfblLolUfHALl2pcYCkFExhX6jCtXVf/YbRpbjzo7E66KlhSW/ZzRRHwfBsACPM+BYBmgc9r3GXMimzY/wAF5RKYIodq4QAAAABJRU5ErkJggg==" width="16" height="18" style="display:inline-block;vertical-align:middle"> Waarneming</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_nest" checked/> <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAUCAYAAACEYr13AAAEHElEQVR4nG1TfWiVdRR+zu/33vtuuzndh7rcR21lyECcOtRwOleTUjECuzPa0rJQpKmhyJKE1+u00A38aiFaFBUF12pqMSes2iVRapmlaSmuOS/Zdp1zu7u7u+/X7/THdkWh89/5ep7nwHkI/xMMEBgAAQRwsh56c94sD9xaF+gr299RBwNELetKlhZM0NbHEmhWQuswTb2r4v1QbHSF0Lq5LH8cEjMcRy1NkUI3XTQvPNjxbZKIjq+ZsSw7DXuFkFNSvHLIYh4YTrgjyuUBnVR2mi5dj1fL6Iu7WtxyD6QJeVFIjsIWNyqOnO+jpLxDz0/LykrXcpkdX4ZyOJ41KdeVsnGYce7aIG+vjN0waWL2DNeRBVJTDwumyXFLfUW/T5+eZz/p7S09ct4GAARZ7r/5yg4NWJNwVLZwbc1NJCIu4b23dh7fnSQ865+Xmh6O5tIP5eVaRXu7+8u6Ui1UUDQzTU9tElKUDgzG4DouQIAUAlIwHNP6Hq6qTb147e9NrddNBoSoCIWcYFWVKD1y3rYsay6zUxqNjpger85eXQczYFkOx4YSTto431MJqZVtar1url0720OAIgYEMfi3qgWPlhz7sevzN55p+7dg4tOardhWithVcJVrK0mID8frdjW07DtTOXNKWduFWwwIQYCqb1y14FpJ3q+tL8yrfqnpdOVQf3SzaVvkWKYNSbbPl+LJD/f/sauhZd+J6vmrL5fk/lRfvzIfAAsA8I1Yk3pSvRPCU3M+O12z6LUde07uE467MW2czyM04XkkfOfPmnM9lcdWzK35Jyfj4zsP6XkqMlhESYBBF2ftaLwnkuLhcGHmBy0vzl9Tt7v5UG5XpLMofKdzeVNryalZk5bcnZrz6W1dqkQ0dr2vHxcAgIJBv/T7g6px58ovBLgqZtlWvhR6diS2bfmpq4eRzvTN3KmvRyb69oaFMH2SdMt0927fc7KuvLxcE5cvFzMRMTt8QAhJXoBveuSQbbuLqLt7gC7dvNut01CXchI6oI2MWL29kf5GANTeHnJFIBBQfr9fdvyFn12io4/lZKYUd/efWPHhd8821MwpbK4u27Chqe3weEWr0gWkNRzfeuijM7cNwyCipNEYxAAtbljsC25cVsuFhZPra+YUvlo959LBLUv45MvlWzkzM/3r6oVVAMAGRPIj6Z59DYMQCIAA9WXtssrbGSmne0xbKOJEgUemeHtji1YfbQsZxcXegP+KQwEoBkaZYRhEY6dUZmSIzqLoEzmOOuWYdr49YiJB4pMLj09Zv+XWVasiEHIBwDBAOwJgsGHckzMqbzQ/YFTnvbvtuXfe3rR4nQFDEICg3y/vnzWAB3bBzMQAMYPwP8GAYOYHe1emTcvCGDrfh2gYhggG/XKMlR4AGVPZOXv2+P8AuvrzpeuV45oAAAAASUVORK5CYII=" width="16" height="20" style="display:inline-block;vertical-align:middle"> Nest</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_nest_geruimd" checked/> <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABEAAAAWCAYAAAAmaHdCAAAE5UlEQVR42l1UWWxUZRT+/v+/987cdkr31k6H1ZalQ+m000gFTBEkBqNFgyNr1Ig2Eh/whaAGvdaIRB80oj4UTcAgEdvIWkQMESpohS7IYl2ILQiF0pZC25m7zF2ODzBGOU/n5Mt3Tr6zMdxlpIEfQy1PxfO7C4g1N7upuPWlmiomOW9YDk4u+qRjc1MsJtg3aytnFahije3SnkEDp+q2dup3J66vj8qrVanKJ7xltkeTHQc7juZ27H3sWlQcKOp02d7nKlaNzxRfCIlhxPAsj+F3IuqxiekyZ64gNwtMzM7LUAr7R+0TlkPrT94wuxqau5OpIgwAXo2V5Ef9aoWqYJItMEFhTMhGcshRfdU2YyvH4kZdNrFBlqGWSoKXSUQ5nDGXSax/xHT2sfNlZYHgNVPk3OwZ+a+E9z54ca1sGyu5bURMm9rGksmmt9/Z99kdmG9bVzGutJ8eTjq4yPSqmRcEg9SbxhdMP362t/H1pbNNv2+H3ydKTcuB5biQOQByYep2l6rry1/ecuTCpWmVwWJf8hABQmzIz5+XpipzcxL2g5OXROyh3MDONEkqGtMt27Yd5jgu8zx4lu06Al5oVFGeeKEk1DNneGS7SFfKTcf9jgHASKS8cRyj+ptZCrZHi5AIqN44SeHEOZKWBcuywAEYgJftEX+6vQ95I0mMkLcl63T3OkYAZ4DXs+i+9slXRyuH8lTsqr1XJBQFiuPCZYAgQsJ1IcV1PNveZ98zZotLGUrLpBNnllAsJsSbAHI2Lq88V5a3wW9acknvTV48OMbOZstIcAYfEWxFhmJZWHXqCoIDOmufkcu/rA7Ja8qn76zYvlvnDCBb2KrfRdqhSBCd4QJWfMPAM2euI0sIGGk+CMPEivY+FA/oaCvJ5Aem5sNne1N6FD2bAcQAgIjYuxuX9kiymGQIeItP9/Ho+QFcG5+JPdEg6jqvInRlFJ3Tc7FvZqGrEvGxUb1r88dHqjUNnGtarcQYI+LisCQ4WDzp7Z+ej66ZhSga0lH//V8IDSXwSzgfB8KFUFyQJAmmqmrz7ZWp5RIw3wNaQZy/b3tUL3PGPUmio9PyWWn/GDLGLMTTZBwaH4BuWl5BepqIJ8zLGEp8SATGWKvLGxoaPE3T+GsNX/3p2d5uNSfAZdP0nmy7iIy4hcGAjEDcwerOfuRyQZbnMH04/nbD561mc3OMAyABAK3HWkHdMXEik30L5i5cffp6UejvW3QqV+FbpmahSJExrfeWXWp5vCMgPtq09eimjvqovOiVI86/B5jalV5M9AerMloU0MJfgwH6tFiFokhM8sneij+GefnlOOC6R9pcvmxOd/dwisdTzuHCWemF0ayDiiQtHFCltv3VITsULGA56enJTEXiu2bkn9TJ24UM/0OVCms5PqE8mwFeEyA4A7yfQjXqA0HaoypiQdyy9xf++Pg8ePx5z0qaVtJU9LjVYblyXfqZ31YkjGSTP025vzoPLR1ToplPAS62Taz1G5XlB2lulPRIeLeGWonotsyN6x6Z8db6xY/GYjEFACgWEzFA6JGyr2luFZlVM1s7otFMGJHyk1RTSUZFuLkRUZkARgDXNI3/7/cS2B2MaaiVjIpwM9VEyIiEz8GIhH9OVISPNSIqsztNThE1TeOaViulBpAaAgGsEVHZiIRbExXhH/4BTRw+aPkvjewAAAAASUVORK5CYII=" width="16" height="16" style="display:inline-block;vertical-align:middle"> Nest geruimd</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_lokpot" checked/> <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAl0lEQVR4nGNgGGyAEcbQ0tL6T64h165dY2SijnsYGAafQSwwxps3bygyaBB77dWrV4wMDAwM0/Zt2WJ+LkKZkMaTRivubuiYtIGBgYFh165dg9Brg88gFmyCrPE3uAjqvHwBhcuITc20fVu2EDIHFmMMDAwMu3btmoPVIAYGBgY3N7cUgq5CMghnGO3atWsOsYYwMDAwAABdNimIF3+3ngAAAABJRU5ErkJggg==" width="14" height="18" style="display:inline-block;vertical-align:middle"> Lokpot</label>
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_val" checked/> <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAASCAYAAABSO15qAAAC3ElEQVR4nHWST29TRxTFz52Z98ch2A55L5JtssFEDVmwQYBaFrDBG7o1Cz5A/BGytPgcLFi1imJRtYuuiiKxK0WIFUGBqlESxxA3JnbyYvu9NzOXRZwE8+dKVxpp5h7d8ztDALBShVx4DemnpSdZST9Hhg0ASQAswJLALijpg+9dfruzulKFvN+AAQDFAFED5i9g8mIhquww0Em0CD0H/8cpQs+l1iDWN7O+vztM7wJYvfQfBDASwKjSGze42d/vR9q4B4Zx5Ah0E4MjV2FvIsX6pI/I4gjtdQDXALzEsQAzQIRf5m7iduUnMZXPgfp99EhAEtBjwBeEdjaP9fW1zO3fVtTLBw+AWg0AIE426HTe4bxSXJqeRikMMRsGKAYBZsMApSAQwbkJHLR3b3W73R9qtVpar9fFmAWtNRlmNzUGlhmW+eQKRAQYA22MxRcliIjr9bqampqKoqj3WEkJAdLE4JOGZSIwl8tz1wuFwnkAWFtbo1MLxWKRGo2GieOkCUdCu1JxxqGTtr4j2HPI9/1zvu8vVKtV2Wg07JgFALCuysidfb7USTa1hIeRDbbMKuPJbWuzTHSh3W4TAP5KwAiQ3Iv48rvB+74vMmSPH8FYRjZ1/ykgC0B/PjMmQEQMQRh60ok9cs4EwOQJBUnEAI1BHEPKLNl3CASQPYNIBJaarRyalGH5uwIiNd1BKYc4o1zBfBoZkyBvaJJgb9hTucmJO8+e2TGBxcVFDQC/v3j+qLXd7LESHttjhAyACaST1EwXZqavzC38+BBgZqavNviwv28ECe2xMB6T8TDq0dkRKrHGZK/Oz8+N/o8Yg3jV80RsTbBaNMHHj71ESUXHSTIkwcyEM776l5UWZ3PilD6ApaWlfnOnde/5xpu/O8okzeRw0NKHw5aO4s34YPDH0z9/3drceFUul7OnyeEbValU5oNcztdanxFPgO0PW3EuDDP5fH53eXm5BYA+AVS7YWviAbXLAAAAAElFTkSuQmCC" width="16" height="18" style="display:inline-block;vertical-align:middle"> Val</label>

          <div style="border-top:1px solid #e2e8f0;margin-top:4px;padding-top:10px;display:flex;flex-direction:column;gap:8px">
            <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_show_lines" checked/> 🧭 Zichtlijnen tonen</label>
            <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="fm_show_polygons" checked/> ▭ Polygonen tonen</label>
          </div>

          <button id="fm_tracking_mode_btn" type="button" style="margin-top:6px;width:100%;padding:9px 12px;border-radius:8px;border:1px solid #e2e8f0;background:#f8fafc;color:#475569;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px">
            <span>🎯</span><span>Opsporingsmodus (alleen zichtlijnen)</span>
          </button>
          <div style="font-size:10px;color:#94a3b8;margin-top:-2px">Verbergt alle iconen én polygonen, toont alleen zichtlijnen. Alleen bij jou (lokaal).</div>

          <div style="border-top:1px solid #e2e8f0;margin-top:4px;padding-top:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span style="font-size:13px;color:#475569">Periode</span>
              <span id="fm_period_label" style="font-size:13px;font-weight:600;color:#0aa879">Alles</span>
            </div>
            <input type="range" id="fm_period_slider" min="0" max="7" value="0" style="width:100%;accent-color:#0aa879;cursor:pointer"/>
            <div style="display:flex;justify-content:space-between;margin-top:2px">
              <span style="font-size:10px;color:#94a3b8">Alles</span>
              <span style="font-size:10px;color:#94a3b8">1 jaar</span>
            </div>
          </div>
          <label style="display:flex;align-items:center;gap:8px;border-top:1px solid #e2e8f0;padding-top:10px"><input type="checkbox" id="fm_poly_outline"/> Polygonen alleen omtrek</label>
          <label style="display:flex;align-items:center;gap:8px;padding-top:4px"><input type="checkbox" id="fm_show_gbif"/> 🌍 Verberg GBIF waarnemingen</label>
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
      modal.querySelector('#fm_show_gbif').checked = false; // uit = GBIF zichtbaar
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
      const dstGbif=$('f_show_gbif'); if(dstGbif) dstGbif.checked=modal.querySelector('#fm_show_gbif').checked;
      applyFilters();
      refreshZoomVisibility();
      _closeFilterModal();
      _updateFilterBadge();
    });
    // Opsporingsmodus — Fix 251: verhuisd van de zijbalk naar hier, het is feitelijk een filter
    modal.querySelector('#fm_tracking_mode_btn').addEventListener('click', () => _setTrackingMode(!_trackingMode));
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
  const fo=$('f_poly_outline'); const fmFo=modal.querySelector('#fm_poly_outline');
  if(fo && fmFo) fmFo.checked=fo.checked;
  const fmGbif=modal.querySelector('#fm_show_gbif'); const dstGbifEl=$('f_show_gbif');
  if(fmGbif && dstGbifEl) fmGbif.checked=dstGbifEl.checked;
  _updateTrackingModeButton(); // knop-uiterlijk in het (net gemaakte of hergebruikte) modal bijwerken
  modal.style.display='flex';
}
function _closeFilterModal(){ const m=document.getElementById('filter-modal'); if(m) m.style.display='none'; }
function _updateFilterBadge(){
  const allTypes = ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot','f_type_val'].every(id=>$(id)?.checked!==false);
  const period = +($('f_period_slider')?.value||0);
  const gbifOn = !!$('f_show_gbif')?.checked;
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
    await addDoc(collection(_db, 'activity', uid, 'log'), {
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
    });
    console.log('[activity] opgeslagen:', type);
  } catch(e) { console.warn('[activity] opslaan mislukt:', e.code, e.message); }
}

function _logAction(type, meta, marker){
  const labels = { hoornaar:'Waarneming', nest:'Nest', nest_geruimd:'Nest geruimd', lokpot:'Lokpot', val:'Val', polygon:'Polygoon', vpin:'Vrijwilliger-pin', vlag:'Signaal-vlaggetje', searchcircle:'Zoekcirkel' };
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
    ? (canEdit() ? 'all' : 'own')
    : _actionLogScope;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - (_actionLogPeriod === 'week' ? 7 : 1));
  const cutoffStr = cutoff.toISOString().slice(0,10);

  try {
    let entries = [];

    if (effectiveScope === 'own' || !canEdit()) {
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
    } else {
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
    }

    entries.sort((a,b) => (b.ts?.seconds||0) - (a.ts?.seconds||0));

    const icons  = { hoornaar: iconHtml('hoornaar'), nest: iconHtml('nest'), nest_geruimd: iconHtml('nest_geruimd'), lokpot: iconHtml('lokpot'), val: iconHtml('val'), polygon:'⬡' };
    const labels = { hoornaar:'Waarneming', nest:'Nest', nest_geruimd:'Nest geruimd', lokpot:'Lokpot', val:'Val', polygon:'Polygoon' };
    _actionLog.length = 0;
    entries.forEach(e => {
      const ts = e.ts?.seconds ? new Date(e.ts.seconds*1000) : new Date();
      const liveMarker = e.markerId ? allMarkers.find(m => m._meta?.id === e.markerId) : null;
      _actionLog.push({
        icon: icons[e.type]||'📍', label: labels[e.type]||e.type,
        time: ts.toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'}),
        date: e.date, note: e.note||'', by: e.by||e.displayName||'',
        zone: e.zone||'', type: e.type, markerId: e.markerId,
        isOwn: e.uid===uid, marker: liveMarker||null, address: e.address||'',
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

  const canSeeAll = canEdit();
  const effectiveScope = (_actionLogScope==='auto') ? (canEdit()?'all':'own') : _actionLogScope;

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
        ? `<div style="font-size:11px;color:#64748b">${a.by}${a.zone?' · '+a.zone:''}</div>`
        : (a.zone ? `<div style="font-size:11px;color:#94a3b8">${a.zone}</div>` : '');
      rows += `<div data-idx="${idx}" class="al-row" style="display:flex;gap:8px;align-items:flex-start;padding:5px 4px;border-bottom:1px solid #f1f5f9;cursor:${a.marker?'pointer':'default'};border-radius:4px">
        <span style="font-size:15px;flex-shrink:0">${a.icon}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;color:#1e293b">${a.label}</div>
          ${a.address ? `<div style="font-size:11px;color:#0aa879;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">📍 ${a.address}</div>` : ''}
          ${a.note ? `<div style="font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${a.note}</div>` : ''}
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
  const typeLabel = m.type==='hoornaar'?(m.aantal?'Waarneming (\u00d7'+m.aantal+')':'Waarneming')
    :m.type==='nest'?'Nest gevonden':m.type==='nest_geruimd'?'Nest geruimd'
    :m.type==='lokpot'?'Lokpot':m.type==='val'?'Val geplaatst':'Icoon';
  const row = (lbl,val) => '<div style="display:flex;gap:6px;margin-top:4px"><span style="color:#94a3b8;font-size:11px;min-width:90px;flex-shrink:0">'+lbl+'</span><span style="font-size:12px;color:#1e293b;word-break:break-word">'+val+'</span></div>';
  const rowLink = (lbl,txt,href) => '<div style="display:flex;gap:6px;margin-top:4px"><span style="color:#94a3b8;font-size:11px;min-width:90px;flex-shrink:0">'+lbl+'</span><a href="'+href+'" target="_blank" style="font-size:12px;color:#0aa879;text-decoration:none">'+txt+'</a></div>';
  let rows = '';
  if(m.date) rows += row('Datum', m.date);
  if(m.by)   rows += row('Door', m.by);
  if(m.type==='hoornaar' && m.aantal) rows += row('Aantal', String(m.aantal));
  if(m.type==='lokpot' && m.sender)   rows += row('Zender', m.sender==='ja'?'Ja':'Nee');
  if(m.type==='nest' && m.nesttype)   rows += row('Nesttype', cap(m.nesttype));
  if(m.type==='nest_geruimd'){
    if(m.ruimer)  rows += row('Geruimd door', m.ruimer);
    if(m.methode) rows += row('Methode', cap(m.methode));
    if(m.succes)  rows += row('Succesvol', m.succes==='ja'?'Ja':'Nee');
  }
  if(m.type==='val'){
    if(m.valtype)           rows += row('Type val', cap(m.valtype));
    if(m.koninginnen!=null) rows += row('Koninginnen', String(m.koninginnen));
  }
  if(m.note) rows += '<div style="margin-top:5px;padding-top:4px;border-top:1px solid #e2e8f0;font-size:12px;color:#374151;font-style:italic">'+m.note+'</div>';
  if(m.photoUrl) rows += '<div style="margin-top:6px"><img src="'+m.photoUrl+'" style="max-width:100%;max-height:140px;border-radius:6px;border:1px solid #e2e8f0;display:block"/></div>';
  let srcRows = '';
  if(m.source==='GBIF' || m.source==='waarneming.nl'){
    const LIFE={'ADULT':'Volwassen','JUVENILE':'Juveniel','LARVA':'Larve','PUPA':'Pop','EGG':'Ei'};
    const SEX={'FEMALE':'Vrouwtje','MALE':'Mannetje'};
    srcRows += '<div style="margin-top:8px;padding-top:6px;border-top:1px solid #e2e8f0">';
    srcRows += '<div style="font-size:11px;font-weight:600;color:#64748b;margin-bottom:4px">\ud83d\udce1 Bron: '+m.source+'</div>';
    if(m.source==='GBIF'){
      if(m.gbifDataset)   srcRows += row('Dataset', m.gbifDataset);
      if(m.gbifLocality)  srcRows += row('Locatie', m.gbifLocality);
      if(m.gbifLifestage && LIFE[m.gbifLifestage]) srcRows += row('Stadium', LIFE[m.gbifLifestage]);
      if(m.gbifSex && SEX[m.gbifSex]) srcRows += row('Geslacht', SEX[m.gbifSex]);
      if(m.gbifBehavior)  srcRows += row('Gedrag', m.gbifBehavior);
      if(m.gbifCoordPrec) srcRows += row('Nauwkeurigheid', '\u00b1'+m.gbifCoordPrec+'m');
      if(m.gbifIssues)    srcRows += row('Issues', m.gbifIssues);
      if(m.gbifUrl)       srcRows += rowLink('GBIF link', 'Bekijk op gbif.org', m.gbifUrl);
    } else {
      if(m.location)         srcRows += row('Locatie', m.location);
      if(m.validationStatus) srcRows += row('Validatie', m.validationStatus);
      if(m.permalink)        srcRows += rowLink('Link', 'waarneming.nl', m.permalink);
    }
    srcRows += '</div>';
  }
  // Klik op marker opent eigenschappen in prop-modal (inclusief GBIF brondata)
  marker.unbindPopup();
  marker.unbindTooltip();
  marker.on('click', (e)=>{
    L.DomEvent.stopPropagation(e);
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
  if(vals.sender!==undefined){ m.sender=vals.sender; }
  if('photoUrl' in vals){
    if(vals.photoUrl){ m.photoUrl=vals.photoUrl; m.photoPath=vals.photoPath||null; }
    else { delete m.photoUrl; delete m.photoPath; }
  }
  if(m.type==='hoornaar'){ if(vals.aantal!=null) m.aantal=vals.aantal; else delete m.aantal; }
  if(m.type==='nest'){
    if(vals.nesttype) m.nesttype=vals.nesttype; else delete m.nesttype;
  }
  if(m.type==='nest_geruimd'){
    if(vals.ruimer)  m.ruimer=vals.ruimer;   else delete m.ruimer;
    if(vals.methode) m.methode=vals.methode; else delete m.methode;
    if(vals.succes)  m.succes=vals.succes;   else delete m.succes;
  }
  if(m.type==='val'){
    if(vals.valtype)           m.valtype=vals.valtype;         else delete m.valtype;
    if(vals.koninginnen!=null) m.koninginnen=vals.koninginnen; else delete m.koninginnen;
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
function deleteMarkerAndAssociations(marker){
  const meta=marker._meta||{};
  if(meta.type==='lokpot' && meta.potId){ removePotAssociations(meta.potId); }
  if(meta.photoPath){ deleteActionPhoto(meta.photoPath); } // Fix 215: foto opruimen uit Storage
  if(_potFocusId && meta.potId===_potFocusId){ _setPotFocus(null); } // Fix 264: focus opheffen als het gefocuste potje weg is
  markersGroup.removeLayer(marker); allMarkers = allMarkers.filter(m=>m!==marker);
}
// Fix 221: demo-account-herkenning — hergebruikt om testdata van dit account apart te
// markeren (demo:true), zodat het nooit met echte waarnemingen kan worden verward.
const DEMO_EMAIL = 'demo@hoornaarzoeken.nl';
function _isDemoAccount(){
  return (auth.currentUser?.email || '').toLowerCase() === DEMO_EMAIL;
}

function persistMarker(marker){
  const m=marker._meta||{}; if(!m.id) m.id=genId('mk'); marker._meta=m;
  const ll=marker.getLatLng();
  const doc = {
    id:m.id, type:m.type, lat:ll.lat, lng:ll.lng,
    date:m.date||null, by:m.by||null, aantal:m.aantal!=null? m.aantal:null,
    potId:m.potId||null, note:m.note||null, sender:m.sender||null,
    nesttype:m.nesttype||null,
    ruimer:m.ruimer||null, methode:m.methode||null, succes:m.succes||null,
    valtype:m.valtype||null, koninginnen:m.koninginnen!=null?m.koninginnen:null,
    photoUrl:m.photoUrl||null, photoPath:m.photoPath||null,
    nummer:m.nummer!=null?m.nummer:null, colorKey:m.colorKey||null
  };
  if(_isDemoAccount()) doc.demo = true;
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
function registerSector(sector){ if(!allSectors.includes(sector)) allSectors.push(sector); }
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
    // Sector zonder gekoppelde lijn
    const linkedLine = allLines.find(l => l._meta?.id === layer._meta?.flightId);
    if (!linkedLine) { toRemove.push(layer); return; }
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
function deleteSightLine(line, fromMenu=false){
  const id = line._meta?.id;
  if(line._meta?.photoPath){ deleteActionPhoto(line._meta.photoPath); } // Fix 215: foto opruimen uit Storage
  if(line._handle){ handlesGroup.removeLayer(line._handle); line._handle=null; }
  if(line._sector){ const sid=line._sector._meta?.id; if(sid){ deleteSectorFromCloud(sid); } circlesGroup.removeLayer(line._sector); line._sector=null; }
  if(line._distLabel){ try{ map.removeLayer(line._distLabel); }catch{} line._distLabel=null; }
  if(line._startBall){ linesGroup.removeLayer(line._startBall); line._startBall=null; }
  if(line.getTooltip()) line.unbindTooltip();
  linesGroup.removeLayer(line); allLines = allLines.filter(l=>l!==line);
  if(fromMenu && id){ deleteLineFromCloud(id); }
}
function attachSightLineInteractivity(line){
  const meta=line._meta||{}; if(meta.type!=='flight') return;
  const pot=L.latLng(meta.pot.lat,meta.pot.lng);
  const end=line.getLatLngs()[1];
  line.on('contextmenu',e=>{
    e.originalEvent?.preventDefault(); e.originalEvent?.stopPropagation();
    if(shouldDebounce()) return; openLineContextMenu(line, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });
  if(line._handle){ handlesGroup.removeLayer(line._handle); line._handle=null; }
  const handle=L.marker(end,{icon:makeHandleIcon(),draggable:true,zIndexOffset:1500}).addTo(handlesGroup);
  line._handle=handle;
  handle.on('contextmenu',e=>{
    e.originalEvent?.preventDefault(); e.originalEvent?.stopPropagation();
    if(shouldDebounce()) return; openLineContextMenu(line, e.originalEvent?.clientX||0, e.originalEvent?.clientY||0);
  });
  handle.on('drag',()=>{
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
        potId: lokpotMarker._meta?.potId||null, distance:dist, color:defaultColor, bearing:brg, note:note||''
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
      persistLine(line); persistSector(sector);
      return;
    }

    // Geen kompas: laat gebruiker op kaart klikken voor richting
    const tempGuide = L.polyline([potLatLng,potLatLng],{color:defaultColor,weight:2,dashArray:'4 4'}).addTo(map);
    const onMove = (e) => { tempGuide.setLatLngs([potLatLng,e.latlng]); };
    const onClick = (e) => {
      map.off('mousemove', onMove); map.off('click', onClick); tempGuide.remove();
      const clicked = e.latlng; const brg = bearingBetween(potLatLng, clicked);
      const endLatLng = destinationPoint(potLatLng, dist, brg);
      const id = genId('flight');
      const line = L.polyline([potLatLng, endLatLng],{color:defaultColor,weight:_getLineWeight()}).addTo(linesGroup);
      line._meta = { id, type:'flight',
        pot:{lat:potLatLng.lat,lng:potLatLng.lng,id:lokpotMarker._meta?.potId||null},
        potId: lokpotMarker._meta?.potId||null, distance:dist, color:defaultColor, bearing:brg, note:note||''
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
      persistLine(line); persistSector(sector);
    };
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
        <input id="sl-note" type="text" placeholder="bijv. richting spoor, hoge boom..."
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
    pot:m.pot||null, potId:m.potId||null,
    distance:m.distance||0, color:m.color||'#ffcc00', bearing:m.bearing||0,
    note: m.note||'', photoUrl: m.photoUrl||null, photoPath: m.photoPath||null,
    latlngs: ll.map(p=>({lat:p.lat,lng:p.lng}))
  };
  if(_isDemoAccount()) doc.demo = true;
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
    if(line._distLabel){ line._distLabel.setContent(`${dist} m`).setLatLng(constrained); }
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
  const lbl=layer._props?.label||''; const col=layer._props?.color||'#0aa879';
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
  layer.setStyle({ color: col, fillColor: col, fillOpacity: .2, weight: 3 });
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
    <p style="font-size:13px;color:#475569;margin:0 0 12px">Polygoon: <strong>${layer._props?.label||'(geen naam)'}</strong><br>Vanuit jaar: ${curYear}</p>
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
        await setDoc(doc(_db2, path), { id:newId, label:props.label||'', color:props.color||'#0aa879', latlngs, zoneId:group });
        done++;
        status.textContent = `✅ Gekopieerd naar ${yr}`;
      } catch(e){
        status.textContent = `❌ Fout bij ${yr}: ${e.message}`;
      }
    }
    okBtn.textContent = `✅ Klaar (${done} jaar${done!==1?'en':''})`;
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

function persistPolygon(layer){
  const id = layer._props?.id || genId('poly'); layer._props.id = id;
  const latlngs = layer.getLatLngs().flat(3).map(p=>({lat:p.lat,lng:p.lng}));
  // zoneId meeopslaan — nodig voor beheerder-opzoeken en zone filtering
  const zoneId = layer._props.zoneId || normalizeZone($('sel-group')?.value || '');
  if(!layer._props.zoneId) layer._props.zoneId = zoneId;
  const doc = { id, label:layer._props.label||'', color:layer._props.color||'#0aa879', latlngs, zoneId };
  if(_isDemoAccount()) doc.demo = true;
  savePolygonToCloud(doc);
}
// ======================= Unified contextmenu =======================
function openUnifiedContextMenu(opts){
  closeContextMenu();
  const el=document.createElement('div'); el.className='ctx-menu';
  let html='';
  if(opts.polygonLayer){
    const _mgr = getZoneManagerName(opts.polygonLayer._props?.zoneId);
    const _mgrTxt = _mgr ? ` <span style="font-size:11px;color:#64748b;font-weight:normal">(coördinator: ${_mgr})</span>` : '';
    if(canEdit()){
      html += `<h4>Polygoon${_mgrTxt}</h4>
    <button data-act="poly_label">✏️ Label wijzigen</button>
    <button data-act="poly_color">🎨 Kleur wijzigen</button>
    <button data-act="poly_edit">✍️ Vorm bewerken aan/uit</button>
    <button data-act="poly_copy">📋 Kopiëren naar jaar…</button>
    <button data-act="poly_delete">🗑️ Verwijderen</button>
    <hr/>`;
    } else {
      html += `<h4>Polygoon${_mgrTxt}</h4><hr/>`;
    }
  }
  if(canWrite()){
    html += `<h4>Nieuw icoon</h4>
    <button data-act="mk" data-type="hoornaar">Waarneming</button>
    <button data-act="mk" data-type="nest">Nest gevonden</button>
    <button data-act="mk" data-type="nest_geruimd">Nest geruimd</button>
    <button data-act="mk" data-type="lokpot">Lokpot</button>
    <button data-act="mk" data-type="val">Val geplaatst</button>`;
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
      if(act==='poly_label'){ const lbl=prompt('Polygoon label:', opts.polygonLayer._props?.label||''); if(lbl===null) return; opts.polygonLayer._props.label=lbl; refreshPolygonLabel(opts.polygonLayer); persistPolygon(opts.polygonLayer); }
      else if(act==='poly_color'){ openColorModal(opts.polygonLayer._props?.color||'#0aa879', col=>{ opts.polygonLayer._props.color=col; opts.polygonLayer.setStyle({ color: col, fillColor: col }); refreshPolygonLabel(opts.polygonLayer); persistPolygon(opts.polygonLayer); }); }
      else if(act==='poly_edit'){
        const layer = opts.polygonLayer;
        if(layer.pm?.enabled()) {
          layer.pm.disable();
          if(layer._pmEndEditHandler){ map.off('dblclick', layer._pmEndEditHandler); layer._pmEndEditHandler=null; }
          persistPolygon(layer);
        } else {
          layer.pm.enable();
          // Fix 208: luister op de KAART i.p.v. op de polygoonlaag zelf — tijdens bewerken
          // maakt Geoman het vlak van de polygoon vaak niet-interactief (alleen de hoekpunten
          // reageren dan nog), waardoor een dubbelklik middenin de vorm de laag nooit bereikte.
          const endEdit = (ev) => {
            if (!_pointInPolygonLayer(ev.latlng, layer)) return; // buiten deze polygoon: negeren, gewoon laten inzoomen
            if (ev.originalEvent) L.DomEvent.preventDefault(ev.originalEvent);
            layer.pm.disable();
            map.off('dblclick', endEdit);
            layer._pmEndEditHandler = null;
            persistPolygon(layer);
          };
          layer._pmEndEditHandler = endEdit;
          map.on('dblclick', endEdit);
        }
      }
      else if(act==='poly_copy'){ _copyPolygonToYear(opts.polygonLayer); }
      else if(act==='poly_delete'){ const id=opts.polygonLayer._props?.id; if(id){ deletePolygonFromCloud(id); } _removePolygonLayer(opts.polygonLayer); }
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
    showGbif: !$('f_show_gbif')?.checked,  // checkbox = verberg, dus omgekeerd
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
    row.innerHTML = `<span style="width:10px;height:10px;border-radius:50%;background:${m.color||'#ffcc00'};flex:0 0 auto"></span>
      <span style="flex:1;font-size:12px;color:#334155;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${m.distance||0} m${m.note ? ' — ' + String(m.note).replace(/</g,'&lt;') : ''}</span>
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
function _computePotFocusLineIds(potId){
  const ids = new Set();
  const focusLines = allLines.filter(l => l._meta?.potId === potId);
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
    banner.style.cssText = 'position:fixed;top:64px;left:50%;transform:translateX(-50%);z-index:900;'
      + 'background:#0aa879;color:#fff;padding:9px 16px;border-radius:999px;font-size:13px;font-weight:600;'
      + 'display:flex;align-items:center;gap:10px;box-shadow:0 3px 10px rgba(0,0,0,.25);white-space:nowrap';
    banner.innerHTML = `<span>🎯 Opsporing actief</span><button id="pot-focus-stop" style="border:none;background:rgba(255,255,255,.25);color:#fff;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer">Stoppen</button>`;
    document.body.appendChild(banner);
    banner.querySelector('#pot-focus-stop').addEventListener('click', () => _setPotFocus(null));
  }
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

function applyFilters(){
  const f=getActiveFilters();
  allMarkers.forEach(m=>{
    const meta=m._meta||{};
    let show;
    if(meta.type==='vpin' || meta.type==='vlag'){
      // Fix 274/275: vrijwilliger-pin en signaal-vlaggetje zijn een uitzondering — die
      // zijn juist ALLEEN zichtbaar tijdens opsporingsmodus/potfocus, omgekeerd aan alle
      // andere iconen.
      show = !!(_trackingMode || _potFocusId);
    } else {
      show=!!f[meta.type];
      // Fix 252: geen losse _trackingMode-overrule meer nodig — opsporingsmodus zet de
      // f_type_*-vinkjes zelf al uit, dus f[meta.type] is hierboven al correct false.
      // Fix 264: potfocus overrulet alles — alleen het gefocuste potje zelf blijft zichtbaar.
      // Fix 266: ook het gefocuste potje-icoon zelf verbergen — de startballetjes van de
      // zichtlijnen (die op dezelfde plek staan) zijn genoeg als visuele referentie.
      if(_potFocusId){ show = false; }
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
        ? { opacity: 1, fillOpacity: 0, weight: 4, color: col }
        : { opacity: 1, fillColor: col, fillOpacity: 0.2, weight: 3, color: col });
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
  const potFocusLineIds = _potFocusId ? _computePotFocusLineIds(_potFocusId) : null;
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
}

// Fix 256: laatst ingestelde filters onthouden tussen sessies (lokaal per toestel).
const FILTER_STATE_KEY = 'hornetapp_filter_state';
const FILTER_STATE_IDS = ['f_type_hoornaar','f_type_nest','f_type_nest_geruimd','f_type_lokpot',
  'f_type_val','f_show_lines','f_show_polygons','f_poly_outline','f_show_gbif'];
function _saveFilterState(){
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
      note: doc.note||'', sender: doc.sender||null,
      nesttype: doc.nesttype||null,
      ruimer: doc.ruimer||null, methode: doc.methode||null, succes: doc.succes||null,
      valtype: doc.valtype||null, koninginnen: doc.koninginnen!=null ? doc.koninginnen : null,
      photoUrl: doc.photoUrl||null, photoPath: doc.photoPath||null,
      nummer: doc.nummer!=null ? doc.nummer : null,
      colorKey: doc.colorKey||null,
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
    m._meta.sender = doc.sender||null;
    m._meta.nesttype = doc.nesttype||null;
    m._meta.ruimer = doc.ruimer||null;
    m._meta.methode = doc.methode||null;
    m._meta.succes = doc.succes||null;
    m._meta.valtype = doc.valtype||null;
    m._meta.koninginnen = doc.koninginnen!=null ? doc.koninginnen : null;
    m._meta.photoUrl = doc.photoUrl||null;
    m._meta.photoPath = doc.photoPath||null;
    m._meta.nummer = doc.nummer!=null ? doc.nummer : null;
    m._meta.colorKey = doc.colorKey||null;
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
    m.setIcon(getIconForMarker(m._meta));
  }
  attachMarkerPopup(m);
  applyFilters();
}
function deleteMarkerFromCloudLocal(id){
  const m = allMarkers.find(x=>x._meta?.id===id);
  if(m){ deleteMarkerAndAssociations(m); }
}
function upsertLineFromCloud(doc){
  let l = allLines.find(x=>x._meta?.id===doc.id);
  const latlngs = (doc.latlngs||[]).map(p=>L.latLng(p.lat,p.lng));
  if(!l){
    l = L.polyline(latlngs,{color:(doc.color||'#ffcc00'),weight:_getLineWeight()}).addTo(linesGroup);
    l._meta = { ...doc };
    registerLine(l);
    _syncLineStartBall(l); linesGroup.addLayer(l._startBall);
    _syncStartBall(l);
    const _ll = l.getLatLngs(); const _endPt = _ll[_ll.length-1];
    l._distLabel = L.tooltip({permanent:true,direction:'right',offset:[8,0],className:'line-label'})
      .setContent(`${doc.distance||0} m`)
      .setLatLng(_endPt)
      .addTo(map);
    attachSightLineInteractivity(l);
  } else {
    l.setLatLngs(latlngs);
    l._meta = { ...l._meta, ...doc };
    if(l._distLabel){ const _ull=l.getLatLngs(); l._distLabel.setContent(`${doc.distance||0} m`).setLatLng(_ull[_ull.length-1]); }
    _syncLineStartBall(l);
  }
  applyFilters();
}
function deleteLineFromCloudLocal(id){
  const l = allLines.find(x=>x._meta?.id===id);
  if(l) deleteSightLine(l,false);
}
function upsertSectorFromCloud(doc){
  // Valideer sector data — sla corrupte sectoren over
  if (!doc.pot?.lat || !doc.pot?.lng) return;
  if (!doc.rOuter || doc.rOuter <= 0 || doc.rOuter > 5000) return;
  if (doc.rInner == null || doc.rInner < 0) return;
  if (doc.bearing == null) return;

  const line = allLines.find(l=>l._meta?.id===doc.flightId);
  if(line && line._sector){ circlesGroup.removeLayer(line._sector); }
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
  if(p){ if(p._labelTooltip){ try{map.removeLayer(p._labelTooltip);}catch{} p._labelTooltip=null; } polygonsGroup.removeLayer(p); }
  const latlngs = (doc.latlngs||[]).map(pt=>L.latLng(pt.lat,pt.lng));
  const lp = L.polygon(latlngs).addTo(polygonsGroup);
  // Label altijd opslaan — refreshPolygonLabel bepaalt zichtbaarheid op basis van actief gebied
  lp._props = { id: doc.id, label: doc.label||'', color: doc.color||'#0aa879', zoneId: doc.zoneId||'', demo: doc.demo === true };
  initPolygon(lp);
}
function _removePolygonLayer(p){
  if(!p) return;
  if(p._labelTooltip){ try{ map.removeLayer(p._labelTooltip); }catch{} p._labelTooltip = null; }
  polygonsGroup.removeLayer(p);
}
function deletePolygonFromCloudLocal(id){
  const p = polygonsGroup.getLayers().find(x=>x._props?.id===id);
  _removePolygonLayer(p);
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
  admin:     '🔑 Admin',
  manager:   '🗂️ Coördinator',
  volunteer: '👷 Vrijwilliger',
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
    onSearchCircleDelete: deleteSearchCircleFromCloudLocal
  });
  if(reload){
    // Eerst polygon labels verwijderen (zijn losse tooltips op de map)
    polygonsGroup.getLayers().forEach(layer => {
      if(layer._labelTooltip){ try{ map.removeLayer(layer._labelTooltip); }catch{} layer._labelTooltip = null; }
    });
    markersGroup.clearLayers(); linesGroup.clearLayers(); circlesGroup.clearLayers(); handlesGroup.clearLayers(); polygonsGroup.clearLayers();
    searchCircleGroup.clearLayers(); allSearchCircles=[]; // Fix 275
    allLines.forEach(l=>{ if(l._distLabel){ try{map.removeLayer(l._distLabel);}catch{} } });
    if(_potFocusId){ _potFocusId=null; document.getElementById('pot-focus-banner')?.remove(); _updateSimpleModeButtonVisibility(); } // Fix 264: focus is gebonden aan dit gebied/jaar
  allMarkers=[]; allLines=[]; allSectors=[];
  }
  setStatus(statusSW, `Scope: ${base}`, 'ok');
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
          Je account wordt gemarkeerd voor verwijdering. Een coördinator verwerkt je verzoek zo snel mogelijk.<br><br>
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
          <div style="font-size:28px;text-align:center;margin-bottom:12px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABEAAAAWCAYAAAAmaHdCAAAE5UlEQVR42l1UWWxUZRT+/v+/987cdkr31k6H1ZalQ+m000gFTBEkBqNFgyNr1Ig2Eh/whaAGvdaIRB80oj4UTcAgEdvIWkQMESpohS7IYl2ILQiF0pZC25m7zF2ODzBGOU/n5Mt3Tr6zMdxlpIEfQy1PxfO7C4g1N7upuPWlmiomOW9YDk4u+qRjc1MsJtg3aytnFahije3SnkEDp+q2dup3J66vj8qrVanKJ7xltkeTHQc7juZ27H3sWlQcKOp02d7nKlaNzxRfCIlhxPAsj+F3IuqxiekyZ64gNwtMzM7LUAr7R+0TlkPrT94wuxqau5OpIgwAXo2V5Ef9aoWqYJItMEFhTMhGcshRfdU2YyvH4kZdNrFBlqGWSoKXSUQ5nDGXSax/xHT2sfNlZYHgNVPk3OwZ+a+E9z54ca1sGyu5bURMm9rGksmmt9/Z99kdmG9bVzGutJ8eTjq4yPSqmRcEg9SbxhdMP362t/H1pbNNv2+H3ydKTcuB5biQOQByYep2l6rry1/ecuTCpWmVwWJf8hABQmzIz5+XpipzcxL2g5OXROyh3MDONEkqGtMt27Yd5jgu8zx4lu06Al5oVFGeeKEk1DNneGS7SFfKTcf9jgHASKS8cRyj+ptZCrZHi5AIqN44SeHEOZKWBcuywAEYgJftEX+6vQ95I0mMkLcl63T3OkYAZ4DXs+i+9slXRyuH8lTsqr1XJBQFiuPCZYAgQsJ1IcV1PNveZ98zZotLGUrLpBNnllAsJsSbAHI2Lq88V5a3wW9acknvTV48OMbOZstIcAYfEWxFhmJZWHXqCoIDOmufkcu/rA7Ja8qn76zYvlvnDCBb2KrfRdqhSBCd4QJWfMPAM2euI0sIGGk+CMPEivY+FA/oaCvJ5Aem5sNne1N6FD2bAcQAgIjYuxuX9kiymGQIeItP9/Ho+QFcG5+JPdEg6jqvInRlFJ3Tc7FvZqGrEvGxUb1r88dHqjUNnGtarcQYI+LisCQ4WDzp7Z+ej66ZhSga0lH//V8IDSXwSzgfB8KFUFyQJAmmqmrz7ZWp5RIw3wNaQZy/b3tUL3PGPUmio9PyWWn/GDLGLMTTZBwaH4BuWl5BepqIJ8zLGEp8SATGWKvLGxoaPE3T+GsNX/3p2d5uNSfAZdP0nmy7iIy4hcGAjEDcwerOfuRyQZbnMH04/nbD561mc3OMAyABAK3HWkHdMXEik30L5i5cffp6UejvW3QqV+FbpmahSJExrfeWXWp5vCMgPtq09eimjvqovOiVI86/B5jalV5M9AerMloU0MJfgwH6tFiFokhM8sneij+GefnlOOC6R9pcvmxOd/dwisdTzuHCWemF0ayDiiQtHFCltv3VITsULGA56enJTEXiu2bkn9TJ24UM/0OVCms5PqE8mwFeEyA4A7yfQjXqA0HaoypiQdyy9xf++Pg8ePx5z0qaVtJU9LjVYblyXfqZ31YkjGSTP025vzoPLR1ToplPAS62Taz1G5XlB2lulPRIeLeGWonotsyN6x6Z8db6xY/GYjEFACgWEzFA6JGyr2luFZlVM1s7otFMGJHyk1RTSUZFuLkRUZkARgDXNI3/7/cS2B2MaaiVjIpwM9VEyIiEz8GIhH9OVISPNSIqsztNThE1TeOaViulBpAaAgGsEVHZiIRbExXhH/4BTRw+aPkvjewAAAAASUVORK5CYII=" width="16" height="16" style="display:inline-block;vertical-align:middle"></div>
          <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;text-align:center">Verzoek ingediend</h3>
          <p style="font-size:13px;color:#475569;margin:0 0 20px;text-align:center;line-height:1.6">
            Een coördinator verwerkt je verzoek zo snel mogelijk.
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
      <div style="text-align:center;margin-top:12px;font-size:11px;color:#94a3b8;display:flex;align-items:center;justify-content:center;gap:6px">gemaakt door <img src="data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAgGBgcGEAgHBwcJCQgNDgsODg0NDQ0NDRANEQ8WEhEOEBAVGCIbFRYgFxAQHSsdICUlKCgoExstMSwmMCInKCYBCQkJDQsNFQ4OFSYVFRcmJiYnJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJv/AABEIAwAEAAMBEQACEQEDEQH/xAAcAAEBAAMBAQEBAAAAAAAAAAAAAQYHCAUEAwL/xABXEAEAAgECAwMGCAgJCQcCBwAAAQIDBAUGERIHITETIjJBUWEIFEJScYGSsiNicnSCkaGzFRYzNENkc6KxJDVTVGOTwdHSFxglg5Th8ITCNkRGZaPT4v/EABoBAQEBAQEBAQAAAAAAAAAAAAABAgMEBQb/xAAnEQEAAgICAgICAgIDAAAAAAAAAQIDERIhBDETQQUiMlFCcRUzYf/aAAwDAQACEQMRAD8A0N3NsncAAAACcgAUE7gAUADuBO4AAAFAAA7gQF5AdwJ3AAAAcgAO4AFBAUAAAEAAABeQIB3AAvIEBQAAAQFA7gQF7gQFAAAAABAAAAAAXkAAAB3AAAAAAAAcgQF7gQFBO4AAFABO4FA7gO4ADuAAAAAAA7gQFAAABAAOUAoHIE7gXuBAAAAAAAXuBAAIBQQFBAUEAkAFBAUEAAAAAABQQCQAAAAAAAAAAAAAAXmACAAAAAAAAAAAoICggAAAAAAAAAKACAAAAAAAoHMEAAABQQFBAUAAEAAAAAAAAAAAABQQFAABAUEAAAABQQFkEBQQFAABAAAAAAAAAAUAAEABQQAFAABAAAAAAUAAAEkAAFABOQKCcgAAAAAAAAOQHIFBAAUEAABQAAAASQAUAEBQAQFBOQAEAoAIAAAAACggAAAAAAAAKAACAAAoHIEAABQAAAAQAAFBJABQQFAAAABAUAAAAAAE5AAAAoAAIAACgAAkgQCggKCQCggKCAoICggKCAoAEggKAAAAABIIAAAAAACgAAgAALIJAKCQCgAAASCAoICgAAAAgLIJAKAACAAAoJAKCAoICggAAAAKAACAsggKAACAoICgkAoIAACgkAoIAACggKAACAoAAAAAAAAIAACggEgAAoAAAAAICgAgAAAAKAAAAACAAAoAAAAAIAAAAAAAACgAnIFAAAAAAAAABAAUAAAAAAAAAAAAAEBQAASQAAAAAAAAAUAEAABQAAAQAAAAFAABAUAEABQQAAFAAAAkAAAAAAAAACQQFABAAAUACAAQFBAUAEAAABQQFBAUEBQQAAFBAUAAEAAAkAAAAAAAFAAAAAABAUEBQQAAFAAAABAWQQFBAUEBQQAFAABJABZBAAAAAAAUACQQFBAUEAkAFkEAkAFBAUEBQQAAFBAJABQAAQFBAUAAAAAAEBQQAAAAAFAAUARAABQAAAJBAAAAUEBQAQAAFAAABAAUAEAAAABQQFAAAAAAAABJAAAAAABQAAAOYIAAAAAAAACggKCAAAAAoIAACgkgoICggAKCAAAAASACggAAAAAKACAAoAAAAAAAAAAAICggAAAAAAAEAoJCigiAACggKAACAAAAAAoAIAACggKCAAAsggAAAAAALIJAKACSACyCAAASAAAAACggKCQCggAAAAAAAAAAAAKCAAQCggLIIAAAACggAAKCAAAAAoICggAAAAAALIICyCQCggKCAoIBIAKCAsggAAAAAAAAAKCSCqAHJAAAAAABJAAAAAABQQAAAAAFAA5AAgAAAAAAAAAAKCAoIAAAACggAAAAAAKBIIAAAAAAAAAAAAAACgAAAAnIAFBAAAAAAAAAAAAAAAAAUAAEAAAABQQCAUAAAEAABeYIAAAAAAB3AAAAAoJCigIAAAJAKACSAAAAAAAAAAAAAAACggAAAAAAAAAAAAAALIIAAAAAAAAAAAAAAAAAAAAAAAABIAAAEgAoAIAAAAAAAAAAAAAAAAAAABIAKCAAAAAAAAAoIAAAAAAAAAAAAAAAAACgAKAAACAAAACAAoIACggAAAAAAAAKCAAoAIAAAAAACgkgoIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACggAKACAAAAAAAAAAAoIAAAAAAAAAAAAAACggAAAAAAAAAAAAAAAAAAAAAAKAAoAAAiCgAAgKCAAAAAAAAAAAAAAASACggEgAAAAAAAoAIAAAAAAAAABIAAAAAAAAAAAAALIIAACyCAAAAAAAAAAAAAAAAAoJAKCAAAAAAAAASAAAAAABAKCAAAAAAAAAAAAAAAAAAAAoAAAAAAAAAAAIAAAAAAAAAAAAAAAACgAgAAAAAAKCSCggAAAAAAAAKCAoIAAAAAAAAAACggAAAAKACAAAAAAAAAAAAAAAAQCyCAAAAAAdwAKCAAAAAAAoAAAAJIAAAAAAAAAAAAAAAAKAAAABIICggKCAAAAAAAAAAAAAAAAAAAoIAABIAAAAAAAAAKCAAASAAACggEgAAAAAAAAAAASAAABIEAsggAAAAAAAAAAAAAAKCASAAAAACggAKCAAAAAAAAoICgAkgAAAAAAAAAAAAAAASCgAKACAAACAoIAAAAAAAAAAAAAAAAABAKACAAAAAAAAoIAAAAAAAAAAACggAAAAAAAAAAKCAAAAAoICggAAAAAAAAAAAAAAAAKCAAAAAAAoIAAAAAAAABAKACAAAAAAAAAAAAAAAASCgAKACACASACggAALIIAAAAAAAAAAAAAACgAgAAAEgAAAAAAAAAAAsggAAAAAAAAAAAAAAEgAAAAAAAoAEggKCAAAAAAAAAAAAAAAoIAAAAAAAAAAAAAAAACggAAAAAAAAAAAAAAAAAKAAoAIAAIAAAAAAAAAAAAAAAACggAAAAKCAAAAAAAAAAAAAAAAAoIAAAAAAAAAAAAAACggAAAAAAAAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoAIAAAACgAKACCSABIAAAAEAoIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABIAAAAAAAAAAAAAAAAAAAAAAAEgAoIAACggAAAAEgAAAAAAAAAAAAASAAAAAAAAAAAAAAAAAAAAABIAAAAAAKAAAAAACAsAAgAKAACAAAAAAAAAAAAAAAAAoEggAAKCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAqgCIAAAKCAAAoJIAAAAAAAAAAAAKCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoAAAAJIAAEAoIAACggAAAAAAAAAAAAAAAAAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoChIIgAAAAsggAAKCAAAoIAAAAAAAAAAAAAAAAAAAACggAAAAAAAEASAAAAAAACgAAAgAAAAAAKCSBAEgAAAAAAAAAAAAAAAAAAoIAAAAAAAAAAAAAAAAAAAAAACggAAAAAAAAAAAAAAKCAAAAAQACggAKACAAAoIAACggAALzBAAUEAAAAAAAABQAQAAAAAAFBAAAAAAAAJAgFBAAAAAJAAABQSAWQQAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEBQQFkEBZBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAEBQQFBAAAUEBQSQAAAAAAAUAEBQQAAFBAUEAAABQQAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAUEkAAAAFBAAAAAAAAAAUAEAABQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFBAUAEkAFBAJABQASQAWQQAAAAAAFBAUEAABQQFBAJABQQFBAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAkAFBAJAAAAAAAAAAABZBAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAQAAAAAAAAAAAAAAAAAFAABAAAAAUACQQAAAAAAAFBAAAAAAAAAAAAAAAUEAAAAAAAAAABQQAAAAAAAAAAAAAAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEAAABQSAJAAAAAAAAAAAAAAAAkCAWQQFBAAAAAUAAEAkAAAAAFBAAAAAAAAAAAJAAAAABQQAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAkACQUABQAQQAAAAAAAAAAAAAAAFABAAAAAAAUEBQQAAAAAFBAAAAAAAAAAAAUEAAAAAAAABQQAAAAAFABJAAABQQAAAAAAAAAAAAAAFABAAAAAAAUEAAAAAAAAAAAAAAAAAAAAABQAQAAFAAUARAAAAAAAAAAAAAAAAAABZBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJAAAAAAABQQCQAAAJABQQAAAAAAAAAAAAAAAAAAFBAUEAABZBIBQQAACQAAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQQAAFBAAAAAUEAABQQFBAUEAAAAAAAAkAFBAUAAAEABQAQAAFBJAAAAAAAAAAAAAAAAAAAAAAAABQQFAAABIBQQAAAAAAAAAACQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEgCQAAAAAAAAAAAAAWQQFkEAABQQFkEAAAAAAAAAkAFBAWQQFAgAEBQQAAAAFkEAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAFABAUEkAAAABQAQAAAAAAUAEAABQQFBAUEAAAAAABQAAAAAQAAAAAAAAACAAWAAQAAAAFABAAAUEAgAAAAAAAAAAAAAAAAAAAAADkCgAAgAKACQCggKCAAAAAAAAAoIAAAACggAAAAAAAAAAKCASACyCAAAAKACAAAAAAAABIAAAKCAAAAAAAAAAQCggAAKCAAAsggAAAAAAEgAoIAACggKCAAASAAAAAAAAAAAAAAAAAAAAAAACggAAAAAKAAAAoAIIAAAAAAAAAAAAAAAACggAAAAAAAAAAAAAAAACgCoEggAAKACAASAoAASACggACAAAAACgAAAAgAAAAAAKCAAAoIACgigAgoAICggEAoIAAAAAAAAAAAAAAAAAAAAACggAAAAAAEAoJAKAoAIJIAAAAAAAAAEgAAAAAAAAAAAAAAAAAAAAAAAAKKAgAgAAEgAsgkAsgiigkAoICggACCggAAAAKAACAsggAAKCASAAAAAAACgiigiCggKCAoJAKCAAAAAAAoIAAAAAAAAAAAAAAAAAAAAACgAgKAAABIIACggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKACAAKACCggACgAAAAAAAgoAIAAACgAAAgAAAAAAAAAAAAAKACAoAAIACgAkgAoAIAACggAAAAAAAAAAAAAAAAAAAAAAKAAAAAACSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAByAAAAAAAAAUAEAAABQABQQAAABAAAAAAAABQAQACQAAAWQQAAFBAAAAAUEBQSAUEBQASQAAAUEBQQCQAAAAAAAAAAAAAAAAAAAAAAIBQAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFJ7WOyY9ydSTGklvjCHczpOxVAEAAAAAFBAFAAAAAAAAAAABAAAAAAAAAAAABQASQAAAAAAAAAAAAAAUAACQAAAQFBJAAAAAAAAAAAAAAAAAAAAAAAABQAAAQFkEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQZp2XbBt/Ee4Y9JufK2nrjy5fJdXLyt6cuWPu/K5/ovJ5WScdNw74a7Zp2xcHcP7LptJuW26XFotVOauHyWOeVclLUm026PbHTXvj53f6nk8HybZbdt5aRDSz60VmXljp7Gg4X3rdKW1Oj27Plwx8qte6fyefj9TtGGZcr+VSs6mXl5sOXT2thzY7Y8lZ5TW8cpi341Zc56dYnfcPzQEAAFBAAAJAUAAAAAAAAAAAEAAAAAAAAAAAAFBAJAAAAAAAAAAAAABQSAUAACAAQFABJAAAAAAAAAAAAAAAAAAAAAAAABQAFABBAUEAABQQAAAAAAAAAAAAAAAAAAAAAABRQbC4L7KNy4uxfHp1FNJppnzJmvXa/LutPTzjlDtSkR3Z5r+Rq+qvw467Mtw4Kri1N80arR3np8pWnRNb/NtXv8A8WckR/i1jy7t+zCdPqc+ktj1GmzZMOeluqt6WtS9Z+dW0eDhau3pi2n0bnvG47zeufc9dqNXlrHTFsuS15ivza8/BKUiCbbfLiiJmvV6POvN3pG7Od+qzp0xtmXS2xaa2jisaacePoiscoinT5r70a4vxflfJ8ktP9qtNLXV4bYOny04azliv5U8ur38v2RD5PmxE26fo/xFrxj/AGYHzeWdafTiNyMgAooIgAAAAAKAAAAKCAAqACKAAAKCASAAgAKAKggAAAAAAAAAACgAgAAoAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAABAKBCgCIAAAAAAEgAAAAAAAAAAAAAAAAAAAAAAKCwOpOyDf9v1Wh0uCubHXNjrTHenPvi1fN/b4u2SJyR0+d/1Xnbzu3PiDRY9D/BkZa21WbLjmKxPfFK26pt/wSlJpHbpS/yX6c2OT2zGgIh7vDm2YNVbJrtwv5PbdP03yz67z8nFX8aXXFGu3K/9Ps3DjvetRkvk02pto8Po0xY+VaVp8n6Z9/6uTpbypjpyjxcc9zDG9RqMuqtfNnyXy5bTzta085mfynmtabvTSK0jUQ/JiKzK/Yo/vFjtmtTFXl1WtWsc59drdINix2F8dT/+Q0sfTqsKbGM8V8F71wXbTYN6xYceTPW16RTJXJzituU+Hh6QMdUfdte06/ecmPRbbpM2r1V/Rx469Uz863uj3z3IrId37L+MtkxTrtbseWunjvtbHfDntSPbetLTMR7/AABiCoAAKAAAAKCAAy/aezDjHesdNbotjzTp7RzrbJfDh6q/OrW9omY96DH912bcdiyX0W56TLpdTX0qZK8p5fOr7Y98CvgVAAAAAHs8N8M7pxZm/g3acNc2p6LZJra9ccdFZis26rflVZGaYewbjfJMVtp9DiifXbU1mI+zEmxrnW6TLoMmo0eeIjNiyZMV4iecddLTW37aqr8BBQAQAAAAAAAAAAAFFBEAAFBAJAgFBAUEBZBAAAAAAAAAAAAAAAAAAAAAAAAAAUABQAQQAAAAAAAAAAAAAAAAAAAAAAAAAAAABRVH66fVZ9LMZNPmyYrx8qlrUn7ULF+MpNeUMs6p4g2zUWvacuv2/PXLNrTzyW0efzbed6+nLWn0dcvTafkh541js8HYti1/EefDtu24JzanJPdXnyiI9drT6qw8s1073s2RqOwHiLBj8rXW6HLliOdsdZyR+jW0173SunO2SYhg3E+uxVtGzaHBfT6LSWtTpvHLJlzV82+bLX50z4R6o7ly3MMfcsc5uU9w7DIAA/fRfyum/tMP3oB3hXwj6GJac7/CPj/Kdit/V9TH9+Gqsy0i0jon4Om36Kum3bcKxS2uvqK4bT8quGtK2rHuibWv9PTHsYlpuy8c/eg407Stt0u1brvek0cVjBXPa9YiO6vlKxe1I90WtaGoGKNIAAAAAAAIMu7Mtt0e67tsmj11K309s1rWrbwtNMdr1rPtibUr3IrsiKxHdEREexjY1R2+7Zo9RtldwyY6fG9PnwRivy87le3TfH1ez18vxWokcwNIAKAAANsfB8j/AMVzfmOf7+Nmyw6gZhpw/wAW/wCcN8j+va/9/dth44CgAAAAAAACggAAAAACCgKIAACoIACgAgAAAAAAAAAAAAAAAAAAAAAAAALyBAUABQBEAAAAAAAAAAAAAAFBAAAAAAAAAAAAAUEUAWImWY1b7WemS8DajHh1eLDqdRjwabUUzabPN58ycWak0t96Jj1c4h6fHnvTz+RHW22uxXbtv2fVbtpc0zO744tjmbdPT0VyedWnr8enm3mw8Y289M/KW77TERMzMcvHveWIl6r6mHGfHus0u4bnvOp0Vovp7ajJ0Wr4WrXzeqvu80yQ3SNQx1PohBoAB++jnlk0/wDaY/vQDu+k90fQxLTnj4R8/wCUbFH+w1P34aqzLSLSMq4G473HgXNk1ehrTNgyxWufBeZil4r6PnR4Wjv5T+My02buvwjL5cU02rY/I6y1eXXnzeUx0n51a1iOv9hoaQ12t1O45M+t1mW2bU5b2yZL29K17W6rWaHzCAAAAAAKCIPo0er1GgyYNXpctsWoxXrfHes99b1nnW1frBvDZ/hF5ceOtN32Ty+orHKcmDL5Ot/xppMT0/rZ0rBO0PtM3DjycOK2CNFt+Keqmnrk8pM39HrvblHOfZ3d3VLXEYEIAKKCAoNrfB9n/wAWzfmWf7+Nmyw6hZhpw9xZ/P8AfJ/r2v8A3922HkAKAAAAAAKCAoIAACggKCIACiggACAAAAAAAAAAAAAAAAAAAAAAAAAAAACgAkgoACgCIAAAAAAAKCSAAAAACgAgKCAAAAAAAAoPV2jhvd9+642vQ5c8U9K0dMUj9KeUN0pa7jn8nHi/nOn67pwpveyRF9x27Nhxz8qYi9Ptxzhq2K1WKeXjy/wl5GPDkz2rjxY7XvM8orEc5lz4zMPRusQ2DwNwH8Y1e2zxBOn0+C1rWjR5rdOfN00tatfJeqvOvfz5d30uPmWmuLox23Lfmp2nbs+O2ivodNOmmvTOOMWPo5fk8n5Kvk5K5YiZfY+OOO3Pu77fwrwZqNXptXptRvGrpktFMM3tp8GOnjTrvXvvbp6fDufs/Hy44pEzG5fEvW+S0xHT+OIeJ+WbbOJdlwW2zUZcXVelMnlKRel5p7I82Yr4S9dssuNPH4w9e/abl3/Dfb923HWbf5SOi2TB0zjtFv8ASV9Pp90NUtW3txtiyRO47YTvnDGt2Xoz2iuo0WSOrHqMXn47RPh53qn/AOd7jkw8O69vVizReO+nhzz8HnibfbtqPplvDPZrxRxVFc+37dNdLPhnz28jin8m099vqiRdNh6L4OWuvWJ12/4MWWfGmLDbJSP0pmOf6jmafBu3weeINLW2Ta9y0evmP6O0W0+SfyefOv65g5pprTX7FunD2ow6TdtBn0eeL0npyV5c46vSrbwmPfArt+nhH0MSOd/hH92p2Of6vqfvw1UaS5tIyDhHg/dONM2Tb9qnBGemO2W05b9Feitor7J9dqsjM/8Au/caR/SbXP8A5+T/AKDatY6rT30l82my8vKY73x25T3dVbdNvutI/JAB6Wz7Bu3EF40u07fqNZm9cY6c4r+Na3hWPfIrZW1fB74n1kVybhrdDoOfyOds94+z3ftNo9fN8G/VxE+R4kw2yey+mtSJ+uLynI0wfiPsi4v4di2bJoPjmlr45dLPlYiPnTT04/Ucji83gngbcOOM+o2/RZ8GnyYcXlbWzdXLl1xTp7onv879hyNM5yfB83rBXJmz75teLFStr3tyz8q0r32t6PsORpqDNSMNsmOL1yRFrVi9fC3KfSqqv4jv7oEbUx9gHGF4rbyu2RzjnynNk7v7jLTFOMuA924GtpMO7X01rZ65LU8je145UmIt1c4j5zW2WLAgP20+mz6y2PT6bDkzZ7z01pjra97T82tY8Q02RsfYXxfusVyaumn2zHMc4jUX68n2Kc+X18jYyG/wb9ziOePiLSWyfNtgyRX7XVP+Cchh/EPY7xjw/Fss7fGv09Y5zk0lvK8v0OUX/YcjT2Pg/wBLV3bPFo5TGi1Mcp/tMZKw6gRpxBxZ/P8AfPz7X/v7qw8dofphwZdTamHT4r5ctp5VrStr3tPza1jxQZ/snYtxpvMVyX0FNvxT4W1d/Jz/ALuOd/1wbGWY/g37nMROXiHSVvy74rp8l4+11QnJdPM3T4PnFGjicmg1mg1/L5EWtgvP0dcdP7Tkaa13nYt14fyTo920GbR548K5K8uqPnVt4THvhdjzmk09fhrh3WcVanDtGgvgrq8sZJpGa/RS3RXqmvPlPfyrb9TKs7r2A8aT4/wdH/n2/wChNjBeJ+G9x4T1GTat0x1rqKVx351t1UtS1eqtqz649X0xLWx4wyIoDY+zdinFu94NLumnroseDUY65KVy5bUydFvRtavRPjHf9abV5vFvZjv3BWDHuO7ZND5K+SuGtcWW17ze1Zt6PTHdyrZYkYW0j+8eO+aa48dLXvaa1rFY5zafZFfWyNibH2IcYbxFM2bT4NtxWjnE6q9oydP9lSJmv18k5Kyb/u4bpy//ABFo+v2fF8nL7XM5DG997D+L9mi2bT4MO54o5zM6a/PJEf2VuUz9XNNo11mw5dPa+HNjvjyVnptS9bUtWfm2ifBofkAACggKABIIAAAAAAAAAAACggAAAAAKACAAAASCgAKAIgAAAAAAAAAAAAAAsggKCAAAAAAAAAtY5zEe2SEn06k2Hb9PtOm0Wh01K0x0xU58o9K/THVkt75nvfZx0isPwPneTkyWnk+3PhxammTDmx1vjtW0WraOcTDV4iYefFnvSY4y0HxDvsbJn1+18P6fHt2HHkyYbZcfVfUZOm3Ta1ss98c5r4Ryh8ybxWkv3PjY7XrE2nbGdHuur2/Ng3HBmt8axXrlraZ5+fW3V53tebJrLTUvdSvCW39L2v6rV6HctbOiwYNZp4wUpPVa9MmTLzrFq07unl08/GXzcX4WnLnMu+TzJ/jVjGs3LZOPKYs2rnFot8iK1yTPmUyzHd1V593f7PH6X38XwxXhp8fP8+K02juGY7N2e7Rn0+irumC2XJgi9a9OTJWl63vN62tEflcu56a44vD4Xk/l8uOZ10xTtO4L0Wx00257XhjDp5t5PJji1piL+MTHOZ/G/Y8fkYZp6fT/ABPn2z9WYbtvFO6bdXBgxajnpsc3/A2jnjvW887VvX5Uf4c+5nFm4/yfWvii3pvHgHs32neJ0fFWu2mmHFkxVyY9HeOeGclrT+G6Z+R09PKPfz5eBlyVt6Zw0tWe5bknyeCszaa48dY75nlFaxH+DzPTti24dp3Be2WnBqeINL5SO6Yx9Wbl9dImDjs2+rZ+PuFd9tGn27fNJmzz6OOb+Tvb8mt+UycdD0d72Da+IsU6PddFi1WHxiLx31t86lo76W98A9OkRWIrHhEcklHO/wAJD+cbF/Yan78NVGkWkbe+DtHPctf7tDl/f42R0zMstuGuIY5azdY9mq1cf/yy0y81UZr2ccA6vjvUWwxM4NuwdNtRniI5xE+jjp+PPT9XfPumK6s2Hh7a+GcOPbtq0ldPp6+PL0rz8+9vG1vfKK+ncd327Z6fGNy12n0eH5+bJXHH94GPV7T+CMlow14k0XXPdzm1oj7UxyTRtk2m1Wn1tK59Lnx58No51vjvW9LfRaDRt5mh4Z2jbtTq960mjph1uppFM1qd0Xjq6uq1fDq5+v1mh+HHt5x7VxHaJ5TGg1/f/wCRc0OKpbZf3jjnan01+8DvDB3Uxx+LX7rm00F8JGY8pw77ejXfextMy0S0PT2LZNbxFqNLtO345yarPbprEzyiI9Kb2n1ViOcz9CK6y4G7Pdn4IxUrpsVc+42j8Nq71/CXn5UV+ZT3R9fOUVluTLjw1tky3rjx1jna1p5REfjWkGNZe0fgzBacN+Jdt8pE8p5Zq2j7UdyaHvaDc9DulYz6DWYNVin5WLJXJX9cGh5dOENow63+Mmn0/kNxtiviyWp3Uy1tMedkr67eb4/r5qjIYZVw9xV36/e5/r2u/f3bZeQ0OmuwzTcMZNHOq2rTVjeKz0ay+Tptmre3h0W+Tin1cvmzz5zDDTZm575tWzV8pue46XR09U5ctKc/yerxBjGTte4Fxz5OeIMMz7a480x9ro5JpNsk2fiHaN/rOfadx0+sxx6U4r1ma/lV8a/WaNvz4i4Z2rinDbb9201c+Ge+s+GTHf59L+NZVXI3HXCGq4K1mfa88zfDP4TT5Zj+Vwz6Nvp9U++GoHk7Numo2XUaLdNLPLPp8uPLXv8AGa26um3unw+tEdubVuGDdsGk3HTT1YM+LHlpP4t69TI0/wDCD4X+OabR8RafHzzaW3kc8xHfOnyW820/Rf8AeyRI5zdIZEVkfBHDd+LNft+0VifJ5LxbNaPk4Kede32a8vpmEV2fixU09aYcVYpjpWtaViO6tYjlWrI5t7f+I/4R1un2XFfnh0OPneInu+MZaxa36qeT+1LUDU2j0Wp3HJg0Wjw2zanLeuPHSseda9rdNaqjq7s77Mdt4MxYs+owY9TvVo55dRaOromf6PDz8Ij2+M/sjIzXcd02/aKTqdx1un0mCO6b5slcdf7yaVi//azwLFpw/wAY9N1R3c+nN0fb6ORoZRt267fu9K6nbdbp9XgnwvhyVyV/YisV4+7Odr44w3m2Omm3WsfgdVFfO5+rHl5enT/Dxj362OSNfoNTtmXUaHWYrYdRhvbHkrPjW9Z5WaR8wigAgKAACAAAAAAAAAAAAQBIAAAAAKCAsggAAAKAAAACAAAAAAAAAAAoIAACgAAgAAAAAAAKEt88HdoO06/Bp9PuOrx6XW4q1pbys9NL9NeXXW3h3+z2vp488a7flfyH4zJEzNI9vU3nj/h7Zsd8ka7Hq80xaKY8E+U5z+NbwiPrbvnh5PF/EZck7t01Brtlx8R31G4bJrK6rPktky5NJkiuPVRNrdVuivhlj6O/3PDbHFvT9XitOOIifpi+XT5cFr4s1LY8lZ5Wi0cpifm2q5cJo9PyRZ69cN6aCOUTNtRq6xERHfMYsU//ANjv8e3GZ/be/TZ/BPZbtmXT4tdvFMmXVZY6q0i9qUpX1eHjP7HWuHT4nl/lLTk4RPT99J2jbfs+TV7PvEZK5NNe2KualeqMnR5vnVjwlYzxRxy/iZzxF/7YT2h8dU4ojDodDjvj0OK3XM37rZL9PKtun1RETb7Ty5s3yPq/jPx0eNHKXwdmvC1eLtw0e35YmdLWfLZ/fhp6Vfrnpj9Jxh9R2DEYtNWIjpx4qV7vVFaRX9jMjlbtN7TNdxdmz6LRajJh2PHa1MeOs9Hlun+my/O5+qPCI5etUa65qHVMcpieUx64Qb57Gu1LU6nJi4Y33UTlm/m6TUXnnfr/ANBe3r7vCfdy9cCt+sq51+Ef/Odi/N9T9+GoGkWmW4Pg6x/4luE/1DJ+/wAbMjpe3qZacN8RR/lm7/ner/e3ahmXm8ufdHipDsvs84Wx8J7doNu8nFdTNa5tRPLvtqL1ib9X0eh9FWWn49ovGuHgfR5NdNa5NZkt5PTYreFsvL0p/FiO+f1etGXJu97/ALpxFmvr921mTVai0+Np7qx82lfCse6Gh5vVzBkfCfGm88HZqavbtRbyXV+E09rT5HLHzbV9vv8AGAdc8M8Q6PinS6Td9FM+SzV5zWZ86l47r4598T3Ir4+0Kf8AwriP8x1f7qQcXS0i4/Gn5VfvA7yw+jj/ACa/dYltz98JGPw3D/8AZa37+NqrMtGqy6G+D1wzjxYdbxLmpzz5b20+GZ9WKnKbzX6bd36DLTcu5bhptqw6ncNXkjHp8FMmS9p9VKxzlFcjcddo278b5b2zZb4Ntrb8DpK28ysfJtk+ff3z9XJpGHc1R6WxcQ7rw1lpr9p1mTTZ6zXn0z5l4+bevhaPdKK617PeNdNxzpMeupWMWsxz5PU4Yn0Mvzo/Fnxj/wBmVZfLI4d4onnrt5n+ua39/d1ZeSD2Nh4l3bhm2fUbRrb6XNlxWw2tX5lpifX6/N7p9QrztTqtRrb31Grz5M+e087XyXte9p/GtPeD8eYmnqbFvu48OZ8O6bZnth1OOecTHhaPlUvX5UT64DTs/h7d8XEGl0G7YImuPUYceSKz8mbR51fqnnH1MNNVfCI2nHm0m2brERGXBqLYeftplpz6f14q/tWBzi2w6R+D9xT8f0mp4f1GXnqNHbymGJnvnTZLeEfRfq+3DEtNq73tWn3zT6za9V34NRivit7Y6q+lHvjxFcS7ttmo2bPq9t1VenPp8uTHePfW3Lq+hpl8Yjoj4PfC3xbDreJdRT8JqJ+L6eZjww0t59vrvWI/QZabZ4k3jDw9pNfu+eY8np8V8nKflW+TT67dMfWK4o3DXajc8uo12ryTk1Oa+TLe0+u9rdVmmW4vg+cMY9bn13EWpxxauliuDBzj+mvXqvk+mKdMfpsq35vG56fZcGs3LVc/IafFky35eM1pXq5R7wcbcW8X7rxjqMmv3PNMxzt5LDE28jip8mlK/wDH1tGngcxHtcNcT7lwpnxbhtme2PJE16qc/wAHkp8ql6+uCVdj8Pb3puItLot30s/gdRjrkiJnvrPysdvfFuqPqYGkPhC8LU0+TQ8T6bHFYzT8X1HL15K154sn09NbR+hDUK0a0zIgAgKABIIAAAAACggAAAAKCAAAAAAAsAgAALyBAUAAAAEAAABZBAUEAAAABQQAAFBAUEAAAAAABQf3TnMxFe+Z7oiFi0wkxM+2dbt2S8W7Ro8u+6/T4KYMUVvkxRl6s9KfOtWPN7vX382bXmViJj0wXHe2OYtSZraPCYapeapaIs2b2caivGOs0m075ptNrKxTJeufLTnnitKfyfV8uPp58np+WJj081sUx6lvPceDNny6e2349LXDj5WitqRWLx1fK6imWduM4Ii2ttWbP2k5qafctPTbcfxvQ4rWiL5rT1xXJ0Wt3U9XVXu5970fJ0+dl/F0jJFt+2mNdrMu4ZM+sz2ic2W98lpiPl2t1WfPv+0v0GKsUrxZFw1wZqOJ8G5anTZeWfTRW1aTHOLx0Wno90+b3OmPD04Xz6tFWxPg44KeX37Nav4SuHTUieXhFsl5n7lXCz0bbV7U9dfbtn33PjtNbzg8lEx6vK3jF/hdmF246bRQRR++j1WXQ5MOr095pmxXx5aWj1Xpbqrb+6DujQ6mNZi02piOUZcePJEezqrFv+Lm05/+Eh/ONi/sNT9+GoGkGmW4fg6/5x3H8xyfv8bMjpef+LLThviP+ebv+d6v97dqGZf1wvgpqtds+DJHPHfV6Slon1xbLHUo7iYac1fCI12TLr9t0M2nyWLSeUrHq68uW/Vb9WOn6moZacaFAB0P8HHV5L6fe9Ja0zjx58F6x7LXpNbfcqwrZfaDHPauIvzHV/upBxZLSP7x+Nfpr94HeGn9DF+TX/BiW2gfhJfyvD0+vyet+9jaqzLRasux+yzTU0mz7BSkconT1yT+VktN5+8y0xvt91+TSbV8Xx2mI1GqwYr8vXStb5en9eOqwrlzm0zKIANv/B53G+n3HW6H+j1GltaY/HxXia2/VeyS06Z8WRw3xL/Pd4/PNZ+/u0jy1RtvgDsW1vElMe675lvoNuv02x46RX4xlp8/v9Cvf3TPOZ9nhLLTcG29j/A+2xEfwJj1N/XbUXyZpn9GZ5fsB7FOA+EKRyrw3tUR+bYf+QF+AeEMndbhvauX5thj/gD29DodLtmPFotFgpg02OvTTHSOVK1+bCDXPb1WJ2fJPLvrqtJMfamFgcrtsMo7PeJp4S3DbtztaY08W8lqIj14L+bf9Xdf6aMtOzaXrkit6Wi1ZjnExPdMMK52+EFwr8Tz6XiXT05YdTFcOflHhqKV8y310ry/QaZag2rbNRvOfSbbpK9WfUZMeOse+1unq+hpHbOx7Tp9i0+i2rS15YdPipij39Md9p98z3/Wy0058IbifyOPQcNYMnnZZ+M6iIn+irbpxVt9Nuqf0IFc/NMy6s7C9LTT7No8tYiLZ82ry2n2zGWaf4Y6sqzffdl0vEOn1O1a3ynxbPXov5O3Tfl1Rbzbfog19HYDwVHjG5T/APUf/wCBX9f9gfBPh0bj/wCp/wDYH5/9gXBf/wC5f+or/wBCbRnvDPDmg4V0+HattjL8Wxze1fKX67c726red9IMS7cNNTUbLuF7R52LJpMlfp8vWn+F7NQrk6WmZRBQQFAABAAAAAAAUEAAAAAAAAAAAAAAAAABQAFABBJAAAAAAAAAgAAAAAFBAUAAEAAAAABQWl5pNb1nlaJ5xPslYmdaVtDf+2fdN+2+ditpK4tTlrXHqdTGTn5TH8qtadPmc/X3z6/b3c64+9nTV/i6xHJnfFlXDevtwpODf+cTq+do02L50ejfJf8AE5dVPf1T7HorMVjt5skTk6ZxvHbtuGtwWw6HQV0mttHT5Wb+Uiv41a8vS9nPu+lzm8VWlJidSwrg/LbU33quSerJk2/XTMz67RWL/wD2u3j225+VHCIl4uz7Hqd5vauOa4tPj87NnvPLDip861v+HjLhGLnO3ptk4xp7O6cUU0dP4I4cnJpdBFa1yZo8zNqb/wCkyeyPS5V9jrfN1xcqYe+U+3vdlO6zfWW2ydwzbfqNZjmmPUYumerNHnUx5a29Kvm28OU855c3Kt4TyMczHTcWHaN04t2jeNBuOptqMuppljTzeK06b087H1coju8pjqZ5j6Z8OJj25VzYsmntfDmpamSlppato5TW1e61Zcoe1/DSAj0Nj2nPv2p0W1aWs2zajLTHHL1c7d9voiO/6mR3BpdNTR48Gmx+hipjx15/NrXphiW3PnwkI/yjYp/q+p+/DVWWkWhuD4Ov+ctw/MMn7/GzI6YZacNcRfzzduf+tav97LUMy/Da9ZO3Z9HrYjnOHNizco/EvFv/ALVIdzYM+PU1x58N4vivWt6Wjwmto5xZlpo/4QvC+fU10HEumxzemGvxfUcvk0m/Viv9HVa8fpQsI59aZUFiAdQdhHDOfZNvybhq6Tjza/JXNSsxymMFa8sVvr6rz9FoYaZnx9/mviL8w1v7qQcVNI/vH40/Kr94HeOCPNx/k1+6w05++El/LcPf2Wt+/jWBo2GmXX3ZDuGPcNm2W1J52xY7YLx7LYrzX/Dpn62Wnn9uGzZd22nUZcFZtk0mXFqZrHjNK86X/VXJaf0RHKDTIKoN0/B32PLm1W5b5akxgw4fi9be3LltFrdP0Vp/fhmVdHQyrhviXv1u7/nms/f3dIZl7PZtsGHiXdNp27U1i2mm9smWs+FqYqTecf19PL9JmSHY8VivdERER4RCS20d2odsG6bHqc+xcPxiwXwdMZtResZL9dqxbopWfNry6vGef1evVWWq9R2o8b6ieq/EuuifxLVxx9mkQ0j8q9ovGfj/ABn3T/f2ZHVXAmo1es23ZNVrsuTNqsumw5Ml7253ta1efVZlpinb13bPm/OdH96QcrNsgOrexTin+H9tw6TNfq1mhn4veJnvnFH8lb7Pd+hLMqyrjPhvFxZotds+XlFstZnHafkZq99Lfr/ZMkDS/YHwle+q3HfNdh6Z0c202KLR4am38rb6Yr3fptTI6DyZaYotkyWitKxa1rTPKIivpWZHF/HHEd+K9fuO7zNvJZMk1wxPycFPNxR7vNrz+mZUY8qOq+wnW49Vs+lw1tE30+fV4rR7LWyeVj+7lqlmmWcZbluW0aHcty2nHiyazT4/K1pkpa9LRW0TfurMT6HUzA0JPwhuKf8AUdr/AN3m/wCtpD/vDcU/6jtn+7zf9YH/AHheKP8AUts/3eT/AKzQn/eF4rjw0m1/7rN/1mh4/FHbFxFxXpdRs+twaDHpss4+ucWPJF/MvF699rz661Ea7UUAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAABQAFABABAJAAAAAAAAkAFBAJAAkAFBAUEAAAABYjnyiO+Z8ISZ0rMr9l3FuLDOuttnOsV65xxkx2z8v7OJ58/d4+5448+k247dpwTEMO747vW90Tyjbz2rMN+8G9h+07jo9Hr921Wptq9Rjx5orjtWMWOt69Va+HOZ5dPPvb3xcpnk1BxpoM21a7cNtz5q5p09/J1msdFOitfNrWvq7unuLW26UrqHmbZt+bdc2n0GCInLltWlefh5yVrztpnLkilZt/TeWwdm+37LW+SM+XPrL4smK1pnlSIvSaX6a/k29fN9SmCKQ/KeV+WnLfi1zx/XNsmT+L+nxV0220imTHWs85y9Vf5bLb5VufV9HLlDxZrfFPGH3/Ct89eX2wjm81q77fQ3rp+ul1WbRXw6rT5LY82K1MlLV8a3rbqrb9bP2W7h2B2d8WaPi7RafXaetMWor+D1OGv9Hm+V5vsnxj6fpMnbOOumGdqPY9/GO2Xe+H4x49yt35sFp6Mee3+krae6t/2T7p5zMhtz/uvDu87Ha2Hc9s1WkvE8vwmK0Vn8m3hb6moH47btO47vkppNu0WfVai88q1x0tef/b6TY6V7J+yz+KETu27xjvvGSnTWlZ6qaelvSr1fKvPrmO6PCPXM52NqpKudvhIfzjYf7DU/fhqrMtINDcPwdf8AOO4/mOT9/jZkdLSy04b4j/nm7fner/e3ahmXmKQ6Z7DuOcO8aWnDutyxXcdHXpxRafOy6b5PT+NTwmPZ0z7WWm19TpsGtpk02pxUzYMlbUvS0c4tS3pVmEVo3i74PsZbX1fC2spjie/4rqLW5R+Ljy9/6p/W1tlgUdifHc28l/BWOI5+nOowdH3uYNl8E9g2l2y2LXcTajHrstem1dLji3kIt/tbW77/AEcoj6TY3VWIryiIiIj1Qgx7j7l/BfEP5jrf3Ug4qhpH9U8a/TUHeWGedMf5Nf8ABhpoH4SXLynDs+vo133sbUDRSst09gfGWHbcuo4a12SKY9XeuTTWmeUfGOXTbH+lFa8vfXl62WnROXFTNF8WWlb47Ras1mOcTE+MSyOdO0DsP3DRXy7jwthnV6G02tbSxb8Pi92Pn6dfd4/T4tI1Hm2jc9NadPn27V4s0TymlsOSL/Z5KMy4T7JOJ+J70nJosm26GZ8/UanHbH3f7PFPK15/Z74B09wzw3t/Cmm0+07dSa4cffa1vTyZLelkv75/9kHuMtOGuIp56zdp/rer/f3dIYlk/ZBueHbN42fJntFceS2XB1TPhbLimmP+/asfpMyQ68mEltzF2x8Cbvoddrt902jy6jbNVMZZyY62t5K/THXXJy8POrzifDvaqy1TTFkyTFMdZveZ5RWsc5mWkbK4C7IN74ky4s+66PNt+1VtW175q2x5MlfmYqT39/zvCPf4MjqXT6fFpqYtPhpFMOOtaUrHhWlY5Vr+plprXt7/AMz5vznSfekHK7bIDYHY7xP/ABb3PS1zZOnR6z/JsvOe6Jtb8Ff6r9P1Wksrrjxcx8Oi23R7b5eNHp6YYy5smfJFflZr8urJ9M9JsYB218UxsG25tFhydOs18209IifOjD/T2+z3fptQOVGkUG0exTjXFwzq8m267JFNv1vRXqtPKmPUV9C8+yJ8Jn6PYlmnUdoreJi0RNZjlMT62YHO/aD2H67Flzbjwpgrn0t5te2ji1a5MU+vyXP0qeyPGPDvVGps/DW+6W04s+zbhiyRPLptp80T/go9rY+zPi7frUpptl1OHHM9+XPS2DFWvzuq/j9XM2Noar4PePHobRptwtl4gr58Wt5mnv3fyER41/Kn1+yDY0RrdHqdvyZtHrMN8GoxWtS+O8cr1vX5Nqqj8AAUAAAAEAABQQAAAAAAAAAAAAAAAAAAAAAFAAUAEEBQQAAAAAAAFkEAABQAQFAABJAAAAgFWJJfXtWqpoM+i1uTH5SmHNgy2r86tLxa1f7rnlruJdMc6dJZu0ThfHhnca7tgyVivXGKtvw9p/0fkvGJ+nufmKeFljJ3D6vzV4uadZn+NZM+p6Yr5S979Mernbq6X6jHXVIh8mYibSzrZe2LijY9Lj2fS5NNbHjr0YsuTHa+XHT5Na+dynl6ucOjjxYJqtVn1t8uq1OW2XPlta972nnNr2t1WtZJbiHo8M7nj2bVaLX5azbHjyVtaI8eXhZ1wW4y83lYpyY5rDojRcQbRq8ca3FuWlnDy5zM5Kxy/KrPfD6fzRMPxWTwMlMk9NJ9p2+Yt61towUtXHp6RgiZjlNpraZm3T6u+3L6nzvIvuX6v8T484sPf2wxw+n0/UCLHbOeymd4jcdNi2nWZdN1VvbNNe+k4qVmeV6T3W7+X0TZutdvP5OThXbouNw37T9Fs1seStfS5U5Rb/l9T1fDS3p8P/ks9I1rpkWjzY9xx1yWxxynqi1bRz5S8mWnCdPu+LknJj5fb6seHFg5xix0xxPjFa1hy09DDOOO0vZeC8ebr1GLVbnEcqaOmSPKc5+Vk5ehHr7/AKjQzLTZ66mmHPExPXSlu6e7zq9Sjn34R3842P8AN8/7yAaSbZbe+DtPLctfHt0OX9/jZkdMc4YiG3DfEP8APN1/OtX+9l0hl5oj99HrdTt+TFq9HnyYNTitW9MlLdF62r8qtgb+4L7fNFnri0fFNLabURHL41jra+G/42Skd9J+jnH0I025tvEWzbvWuXb900eprPh5PNjvP2efczoffl1GDDE2y5sdKx67XrEGhhvEnarwnw5XJ5Tc8Ws1MR5un01q5rzPzZmPNr9cmh8nZXxruPHNN33HW4seHFTU1x4MVI7qY+jq863yp7/FUe/2g3im1cRWn/UdX+6kHFjSLTxj6ag7y0/oYvya/wCDLTQHwkZ/C8Pf2Wt+/jBoxpl/VLWpNb0tNbRPOJieUxIOhOzrtv0mppg2nirN5DVVitKa2f5LL7PK/Mv7/CfXyZabo02pwaytM+mz482G0c63pat6Wj21tUH0eHr/AGoPw1OpwaSt8+pzY8OGsc7XvatKVj22tJoYNsfajtPEW55OHttjy2mrhyXjVc+Vcmalq9VMdfm8rW7/AF9Ps75DP4mJ9YOHOIf55uv53q/3t22Xn0vbHNb0tNbRNZraJ5TE/OQdRdnHa5tnEmPBoN41OPR71WK1t1z0Y9Rb/SY7eEWn109vgjTaHOJ+gH4RotLSfKY9Phrknv6q46xb7QPE4m402PhHHbUbrra478udMNZ6s+SfZTH/AMfD3g/DgHiyeM9H/DFtNGn6s+fHXH19fKlLeb1W+dyBjXbzMfwPmj1/GdJ96QcsNMgLWZrMWrPKY74mPUiuy+zriivFu3bfuVrxOpivktRHPwz07r/r7rfpMjKpmJ9cc/pFcjdrvE/8Zdz1k4cnXotJ/kuHlPdPR6d/rv1d/siGhgUqyAvPkg3Z2bdtX8GVwbLxNa99LWK0xayOq98dfVTLXxvHvjvj3+oN+bZuu37xSup23WYNVgnwvivW8fs8GWn3d3/yQO5RgvGPalw9whXLW2qx63cojlXSYL1tfr/2to7qR9Pf7IkHLvFXEuu4u1Ofd9w8nGfJFaxWleilaV82ta+36Z71R4ioKKAgAAAAAAAAgAAAAAAAAAAAAAAAAAAAAKAAoAIJIAKCASAAAAAAACggAAKCQCyCAoIAACgi60KG9KfpP0TaRPaTEom1GjYno9e39VyWr6NuUw3W6WrWYZDxfT4zk0W80jzNbgpkty8IzU8zLX7Vef6Tpnr9uOCeNZqxtx+nf/ERPTOeyjiTRcNbjh1G426NLlx3wXyT4Y+uYmt7fi8615/S3Wzlmxc4dPazd9rw4bazJrdPGm6efXF6zEx7m6bie3z89I4a12544r7VN5pqtR/F3eM+DSejyr0zjnptPT01tE8u60c59c/RBltt6fCw3x03LFdf2gcXbnE49XxDuF6T41rltjrP6NOUOWnt2xu0zbnM98z3zM+s0be/j464swxXHj4k3SlKxWta11OaIitfRrXvQefuu+7tvk48m67jqdbfHFq1nPktkmtZ+TXqB5yj79q3nctjvbU7Xr9Ros1qdFr4clsd5p1RPT1R6uda/ZZHqzx/xhPjxPu3/qs3/NdKx/Jkvmm2XJabZLTa1rTPOZm3pWEfxIFazaYrWJmZ8Ij1g9HeNg3Xh+9dNu2hz6PNNeutcteXVHzq29aDz63mvKYmYn2w1of1bNkyd18lrflW5mhMdL5JrSlZveZrFYrHOZn5tQdcdkvCuo4T27Bp9bTyet1F7ajLSfGk3rFa47e+K1rz9/NhU7ZNzx7bs+6xe3LJnjHp8cc/Ste8dVfsVvP6IORZaQieXfHiDKo7SOM47o4m3KOX+2saNvK3riPeOIZxX3fcdRrbY4tFJzX6+mLcurp+zUHlAABt6e2cQbxs0xbbNz1ejnnz5Yc2SlfsxIbe9PanxxMdP8Zdby+nHz+1yNG3hbpxDvG9zFt03TV6yY8PLZsl4j8mszyhdD5tDuOt2u9NXoNXm0upr1dOTFe2O8dXm286GR7X/aBxjHhxPu0f/VZv+Zo2x7LlvmtfLlva+S0za1rTzm0z32tYV/CoBt7+3cb8UbTWuLQ7/uGHFHdWkZsk0j8ms9wPp1PaNxjrInHm4k3Gaz4xXNbH9zkaNsczZ8uom2XNkvkyW77WtNptP6Ug9Hb+J992mnxbbt412kwdVrdGHNkxxzt6Vumsgu4cU7/u1J0m4b1r9Vp5mtpx5s+TJSZr6Num0g8cABVeptnEW9bNXJh2vddbosd7VvauDNkwxaa93VbplkfdHHfFsf8A6l3b69Vm/wCYm2PWmZ5zM85nxlo2iAAoA+vQ7lrtstGbQ6zPpcsfLxZLY5+1DIybB2pcb6eOinEetmPx5rkn7V4mTQ8/cuOeKd4icev3/X5sc900nNalJ/RjlCjH+YbQACFFBEFBAUEBQQAAAAAAAAAAAAAAAAAAAAAAAFAAAABAUEAAABeYIAAAABIKCAAoAAAAIAACggKABzBAUBUAZPimNx2vNjnvy6HU1vHuw546bf361+09MftjeW0ccsf+sY8Hnn9avXM8pRkAf3GS8R0xaen2c2ts6h/IqMqcwAUEBQAOYCjbvYRwvtm76rLuuv1GnyZdJ0zg0k2r5S2X/T2p82vq98+7vyOiN22TbN+x/Fd10ODV4PVXLSt+mfnV+bb3wztprHevg+8Oa6ZybXrNVtsz8j+cY4/Rv537WuQ8PF8G2kT+G4mtNPZTScp/bklEZ7wj2ScNcIXprMGLJrNfX0c+pmt5p76UisRX6fH3gz20xSJmZiIjvmUVy120cd4eKtTj27bc8Zdr0fVEXrPmZs9vTyV9tYjzYn8qY7paGrlZAXmCAAAAvMAAAAEA5goAAAAAIAAACgAgAKCAcwUAAEABQAAAAAAQAAAFBAAAAAAAAAAAAAAAAAAAAUAAAEAkACQAAAAAAAAAUEAkAAAFBAUEAAAAAAAAA+jvB++o0ep0cxTVafLgtaOqK5KWpMx87vUfjAjevY92d6PctJn3bdeefBq62x10/O0UnHTJ6V7R38+vH6vZ73WJ4004X/a3+ng9sPZ7t3CfxTctnpbDo817Yr4bWteKZOXVWaWnv5TEW+yxrlVrHeeWmp2HYAFUEEUEAAAAAAUfvpNXqNDfFqtJnyYNRjt1UyY7Wpes/OraGRuDhb4QG6aCKafiHSRuGKI5eXxdOPPH5VfRv+w4tNobX2zcEbnWLTuvxO8+NNTS2O0fpd9P2s6HqW7TeCqxz/jLtv1ZqyqPC3fty4M2yLfF9Xm3HLHhXT47cvt35QDS/G/bBv3F8ZNDi5bdtdu62HFbnfJHsy5fXHujlHt5qNdS0m0QAAAAAAAAUEBQQAAFBAUEAAAAAABQQAFABAAAAAAAAAWQQFAABAAAUEAAAAAAAAAAAAAAAAAAABQAAAASQAAAAAAAAAAAAAAUEAAAAAAAABQAQAFVZezwnuOl2jXbVuWtxzfTafUYcuSsRznprbn1RHrmPH6hiW2u2PjnhTiLR6bQ7bqKa/XxmrkpkrTJTyFOmevzrVjx82On658IVisNGJt1bf7M+1zScK6eNm3fTZr4KXtbFlxRW1q1tPVOO1ZmPX1d/vdJnbjajxu1HtJpxxbS6bQ6fJg2/BNrx5Tp8pkyT3dVojwiI8PypYluldNcstoAAACggAAAAAAKACAAoAIAAAoAIAChICAAAAABALIICgAgKACAAcgUAAAEkAAFBJABQAQFBJBQAASQAAAAAAAAAAAAAAAAAAAAAAAAUAAAEgFBAAAAAAAAAAAAAAAAAAAAAAAUEBQQFAVQNEiRBzZak5rtAPQIgAAAKCAAAAAAAAAAAAAAAAKACAAoAIAAAAKCAsggKCASACyCAoICyCAoICyCAoICyCAoAEggKCAsggAAAAAAAAAAAAAAAAAAAAAAAAAKAAoAIAAIAAAAAAAAAAAAAAAAAAAAAACgAAAAAAgKACAAvIEAgFAABAAAAAAAAAAAAAAUAAAAAEAABQQFABAVQAQAAQAAAAFAABAAUAAAEBQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAUAEAEgFBAAAAAUEAAAAAAAAAAAAAABQAASAUEBQQAAFkEAABQQFAABAAIAABQQAAAAAAFAABAWQQFBAAAUEBQQFBFFAQQAAAAAAFABAWQQFBAWQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAAAAABJAAABQQAAAAAAAAAAAAAAAAAFAAABAAAAAAUAAAAAAAAAAAAAEAAAABQAQAAADxBQQAAAAFAABJAAAAAAAAAAAAAAAABQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAABAWQAAQCQAAAJAAAAAAAAAAAAAAAAAAABQAAQCQAUAEABQQFBAUEBZBAUAAAAEAAAAAAAABQQAAAAAAFkEAABZBAAAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAFABBJABQASQAAUEBQQFBAAAAAAAAAAAUEAAAgAFAAAABAUAAAAAAAEAAABQAAAQAAAAAAAAAFBAAAAAAAUEkAAFBAAAAAAAAAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAFCQRAkCAUEBZBAAAJABZBAJAAAAAAAAABQQFkEAABQQFBAWQQFBAUAAEBQQAAAAAAFBIBQQFBAAAAAWQQFBAUEAABQQFkEBQQAACQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAAAEAAABQASQAAAAAAAAAAUAAEAABQQAAFBAAAAAAUAAAAAEAAAAAAkAACAUAEAAAAAAAgFABAAUAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAJBAAAAAUEBZBAAAAAAAAAAAAAAAAAAAAAAAAAAAWQSAUAAEAkAAAFBAUEAABQQFBAWQQFkEBQQFBAWQQFBAUEBQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAABAUEAAAAAAAAABQQAAAAAAAAAAAAAAAAAAAFAAAAAABJAABQQAFAABAAAAUAAEAABQQFBAUEAAAABQSQUAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAABAUEgFBAUEAAAABZBAUEAABQSAUEAAAAAABQQAAAAFBAJABQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAAABAAAAAAAAAAAAAAAAAAAAAAAAUEAAAAABQAQAAFBAAAAAAAAAUEAAAABQAAQAAAAFBJAAAAAABQQAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAABQQFBAAAUEAAAAAAAAAAAAAAAAAABQQFkEAkAAFBJAAAAABQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAAAABJAAAAAAAAAAAAAAAAAAAAAAAAAABQQAAAAFBAAAAAAAAAAAAAAAAAAAUEBQQAAFBAAAAAAAUAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAQFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJAAAAAAAAAAAgFBAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAAAQAAAAAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEABQQACQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJBQAAAQFBAAAAAAAAAAAAAAAAAAAUEAAAAAAAAAAAAAABZBAAAAAAAJABZBAAAWQQAAAAAAAAAAAAAAFkEAABZBAJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAASQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEAAABQQAAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAEgFBAJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQQAAAAAAAAAAAAAAAACQAAAWQQAAAAAAAAAAFkEBZBAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAkFAAUAEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQQFBAAAAAAAAAAJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAFABAkEAAAAAkAAAAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAUEBZBIBQQAAAAAAAAFBAJAAABZBAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAFABAkEABQQFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEABZABJBQAQAAAAAAAAAAAAAAAAAFAAABAUEAAAAAAAAABQSQAAAAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAABQAFABBJAAAAAAkAAAAAAAAAAAAAAAAACQAAAAAAAAAAAAAAAAAUEAABQQFkEBQQAAAAFBAAAAAAAAAAAUEgFkAAEAAAAAAAAAkAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUABQAQAQAAAAFABAXkCAoIAAAAAAAAAAAAAAAAACgAgAAAAAAAAAAAAAAAAAAAAAAAAKCAAAAAAAAAoAAAAAIAAAAAAAAACgAgAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoACgAgSCAAAAAoAEggKCASAAAAAAAAAACgSCAAAAAoIAAAAAAAAAAAAAAAAAACggLIIAAAACggAAAAAAAKACAoIBIAKCQBIAKCAAAsggKCAoIBIAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoAAAAJIAAAAAKACSAAAAAAAAAAAAAACgkgoAAICgkgAAAAAAAAAAAAAAAAAAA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AKCAAAAAAAAAAAAAoAEKACCSAAAAAAABIAAAAAAAEgAoJAKCAAAAASAAAAAAAAABIAAAAAAAAAAALIIBIALIIAACggKAACAoICggKAACASACgkAoJAKCAsggLIIAAAACyCAsggAAKCKKCIEgAoIABALIIAAAAAAAAAAAAAAAAAABIKAAAACAoIAAACggAAKACSCggAAAKAAAACAoAAAIAAAAAACggAAAAAAAAAAAKCASCggAKAAAAAACAoIAAACgAgKCAAoEggAAKACSCgAAAgKAAAAAAAACASACggAKACcgAAAUAAEAABQQAAAAAAAAFAAAABAAAAAAUEAABQAAAJBAUAAAAAAAAAAACQQAAFkEAAAABZBAAAWQQAAAAAAFBAAIBQAAAAAAAAAQAFAABAAAUAACAQCAUAAEgFAAAAAAAABAUAAEBQQAAFAAkEgCQWAJBAUAAEBZBAWQQFkEAABQQFkEBQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAF5AgKACAoAAAAAAAAAAAAAAAAAAAAACgAAAgAAAAAAAAAAAKACAAoAIAAAAACgAgAAAAAAAAAAAAAAAAAAAKACAAAABIJzBeYAAAAIAAABzBeYJzBQQFBOYKCAoAAAAJzBQQFBOYKCAoJzAABQTmCggAAAAAAKCAAAoAAAAAAICgAAnMFBOYKAABzABOYKCc1ADmC8wTmgoICgnMFBAXmCAoAAIooJzQUEUUE5oKCcwUAABQAQATmABzBQTmABzAABQQFBAUAAEAAUUEQAAUEAB//2Q==" alt="DigiDave" style="height:22px;opacity:0.65;vertical-align:middle"></div>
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
  hoornaar: { label: 'Waarneming — ik zag een hoornaar', icon: '🐝' },
  lokpot:   { label: 'Lokpot geplaatst',                  icon: '🍯' },
  gemerkt:  { label: 'Vliegrichting vastleggen',          icon: '🎯' },
  val:      { label: 'Val geplaatst',                     icon: '🪤' },
  nest:     { label: 'Nest gevonden',                     icon: '🪺' },
};
const SW_MARK_COLORS = [
  ['#ff0000', 'Rood'], ['#ffff00', 'Geel'], ['#0000ff', 'Blauw'], ['#00a651', 'Groen'],
  ['#ffffff', 'Wit'],  ['#ff8c00', 'Oranje'], ['#ff69b4', 'Roze'], ['#800080', 'Paars'],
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
      <button id="sw-expert" style="background:rgba(255,255,255,.2);border:none;color:#fff;padding:9px 12px;border-radius:9px;font-size:12px;cursor:pointer">Expert modus →</button>
    </div>
    <div id="sw-body" style="flex:1;overflow-y:auto;padding:22px 18px 40px;display:flex;flex-direction:column;gap:14px"></div>`;
  document.body.appendChild(el);
  el.querySelector('#sw-expert').addEventListener('click', () => { _swSetOverride('expert'); _swHide(); });
  el.querySelector('#sw-back').addEventListener('click', () => _swBack());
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

function _swRender() {
  const body = _swBody();
  if (!body || !_sw) return;
  body.innerHTML = '';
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

  // Fix 221: voor het demo-account geen GPS gebruiken — anders centreert de kaart op de
  // échte locatie van de tester i.p.v. binnen het toegewezen demo-gebied te blijven.
  if (navigator.geolocation && !_isDemoAccount()) {
    navigator.geolocation.getCurrentPosition(pos => {
      const userLL = L.latLng(pos.coords.latitude, pos.coords.longitude);
      L.circleMarker(userLL, { radius: 8, color: '#2563eb', weight: 2, fillColor: '#60a5fa', fillOpacity: 0.9 }).addTo(nMap).bindPopup('📍 Jouw locatie');
      nMap.setView(userLL, 16);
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
  card.innerHTML = `<span style="font-size:26px;flex:0 0 auto">📍</span><span>${addrTxt}</span>`;
  body.appendChild(card);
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
  [['glazen pot', 'Glazen pot', '🫙'], ['ahembriox', 'Ahembriox', '🧪'], ['anders', 'Anders', '❓']].forEach(([val, label, icon]) => {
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
      infoEl.textContent = '🍯 Potje geselecteerd' + (note ? ' — ' + note : '');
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
  if (_sw.type !== 'gemerkt') rows += `<div>📍 ${_sw.address || (_sw.latlng ? `${_sw.latlng.lat.toFixed(5)}, ${_sw.latlng.lng.toFixed(5)}` : '')}</div>`;
  if (_sw.type === 'hoornaar') rows += `<div>🔢 Aantal: ${_sw.detail.aantal || 1}</div>`;
  if (_sw.type === 'val')      rows += `<div>🪤 Type: ${_sw.detail.valtype || '-'}</div>`;
  if (_sw.type === 'nest')     rows += `<div>🪺 Type: ${_sw.detail.nesttype || '-'}</div>`;
  if (_sw.type === 'gemerkt') {
    const potNote = _sw.potMarker?._meta?.note || '';
    rows += `<div>🍯 Potje: ${potNote || `${_sw.latlng.lat.toFixed(5)}, ${_sw.latlng.lng.toFixed(5)}`}</div>`;
    rows += `<div style="display:flex;align-items:center;gap:8px">🎨 Kleur: <span style="width:18px;height:18px;border-radius:50%;background:${_sw.detail.color};border:1px solid #cbd5e1;display:inline-block"></span></div>`;
    rows += `<div>🧭 Richting: ${_swBearingToLabel(_sw.detail.bearing || 0)} (${Math.round(_sw.detail.bearing || 0)}°)</div>`;
    rows += `<div>📏 Afstand: ${_sw.detail.distance || 0} m</div>`;
  }
  if (_sw.note) rows += `<div>📝 ${_sw.note.replace(/</g,'&lt;')}</div>`;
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
  line._meta = { id, type: 'flight', pot: potMeta, potId, distance: dist, color, bearing: brg, note: _sw.note || '' };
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
  persistLine(line); persistSector(sector);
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
  // Roles doc controleren: aanmaken als pending bij eerste login, daarna displayName + zones laden
  _initUserRole();
  _loadZoneManagers();
}

// Laad alle managers uit roles collectie en bouw zone→naam map
async function _loadZoneManagers() {
  try {
    const snap = await getDocs(collection(_db, 'roles'));
    snap.forEach(d => {
      const data = d.data();
      if (data.role === 'manager' && Array.isArray(data.zones)) {
        data.zones.forEach(z => {
          const norm = normalizeZone(z);
          if (norm && !_zoneManagers[norm]) {
            _zoneManagers[norm] = data.displayName || data.email || '?';
          }
        });
      }
    });
    console.log('[app] zone managers geladen:', Object.keys(_zoneManagers).length, 'zones');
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

function emptyCount() { return { waarnemingen:0, lokpotten:0, nesten:0, geruimd:0, vallen:0 }; }
function addCount(c, type) {
  if (type==='hoornaar') c.waarnemingen++;
  else if (type==='lokpot') c.lokpotten++;
  else if (type==='nest') c.nesten++;
  else if (type==='nest_geruimd') c.geruimd++;
  else if (type==='val') c.vallen++;
}
function rowTotal(c) { return c.waarnemingen+c.lokpotten+c.nesten+c.geruimd+c.vallen; }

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
        <th style="text-align:center;padding:3px 4px;cursor:help" title="Waarneming — hoornaar gezien"><span style="font-size:15px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAAWCAYAAADNX8xBAAAE7UlEQVR42m2Ua2wUVRTH/3Nnd2en+6bdbp+0S0voCygPm1I1xVJoFVKwumtiYquf1BCMETRAJMNCDMQoYCsmmvDSGEw3IUQUBERaqLSxYKu25WEp9EW7fWxf2+3OzM5cP7RbS+B+ujfnnN/NOed/DoPZQwHmkGtJjgyaKak0bCDRF7Z7G6cFgHgAFQADgO7ZklGoZRDPEqVvYIr+Uf1Lh4hZ4xPno+KUzBBV81iWnjt8qdcvCCDZ7S7mytCfmzg9Hek3dTZ4vVCeFosaF9i/D0StisBduXF296rYLa4sGAHAnZeY78pPSo/4N+8zZJ+oTNFH3gQABAHE7YVqsoqmB6c0+QDgbRkYsZlMZUHToh+LVqTUaDj+0/DUSAgA7n3NpRmt8uI3U7skQZhhEADweKBSAYzzXaWW0THptFW/EAAvEs6ZsHiFzexIyaRR1h7/hE5DKQzcAmV9c5x0DntBPR6oj9WI0pn7SAMSxE5S0dqsVglnDGtEnYUnLDs6PdTT0T5km+4+Of4GZ1ZbHOWopxSEYWZAJAJiGFCvGySmAH3Hj+ke/lBnXK3TcCZneuap+IWLKwxak7x+Oe/86oQRjnLUC8L/kMdAANCWBQoAe66GTqssH7MoVpsYUNgBCZq6jHijQSOLWQfrJr58WrM0c6nVgGXcUK7vZIt/bdMFEhS5ODgtNTT5hj7WE3KzlPdrgjxblrUh5m5x1kTcix7p55oasG73jAwIpWAikK7v2WKbnVl+t0snhhW5pL4vPJSVnn6hwG73nekWR3kNcgI+JS3OEbb3nyRutxsKFUCoMC+z3hPa3NaDuj0AcLjEdvTbcpMXcBgybIacmaaYFxwtNe2rLjVfAYDbBzTbu4+zJXM1bvnEkMPxqhNaVcrcJl7cUWBOWxZNO1gS3uoLKX3tStxnk5Py2FpN/25Jz0fFWHRnewJ0w85LE5fvVHFFHFSHJGo6yfAoyOi49vfMbeJFALBCOsLpVNrrCzdmZ5CtrhI5/dVnghnrljBl8mi4V5LFIb0sVQHQZLwn/tbXI/8UCJBpzNfRrjzDC99t4umxcnODAzBAm1tRVFiiWJ3Lds266b/ZZKw5+5qZvr+Ce2f+pDIRidd6CsnGtU0NSxdqV94fZ488y/kDgWy+8sGYNYl2jl4rMIS6mx5AP24z3E+O0e2+3TPt6x61Lq1qGRj2ukAIakE8HqjPPX/zFauVX82aokhOcmjCN4m7j6aYSXBTSk6q/EgfhXvDErmxMkn0hQgZt0abHHEOZSsD0LZBMKQ9dkaENktUhSnaBplVL6bEBidMhOjTZNlh8SuK7KOOoB9rzAyNdyaqJMaK6pDWrOgM/FuVKdB76hAmXi+UykLojXb7S8My15ie5N+parl/Wgc0Nzg5HEy2BIctetUwGELsoERu+jRRTWucI2dE8J54u3lhwpL41LkR4QJQVK1x77VH8aW2BWqiqLBtb9+S7vj70WzpR/JgN3K7xmD9K6hcztkcaOqTtMt2nG7dPxbWbouOThh+Yl7oeZjvVetfjyy6z/OR2LiRGawtAj20Chsifv8eYjc/rIJzfiwBACqAnP8inevs0JeJY7geMW5vRN/tcfblLolUfHALl2pcYCkFExhX6jCtXVf/YbRpbjzo7E66KlhSW/ZzRRHwfBsACPM+BYBmgc9r3GXMimzY/wAF5RKYIodq4QAAAABJRU5ErkJggg==" width="16" height="18" style="display:inline-block;vertical-align:middle"></span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="Lokpot geplaatst"><span style="font-size:15px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAl0lEQVR4nGNgGGyAEcbQ0tL6T64h165dY2SijnsYGAafQSwwxps3bygyaBB77dWrV4wMDAwM0/Zt2WJ+LkKZkMaTRivubuiYtIGBgYFh165dg9Brg88gFmyCrPE3uAjqvHwBhcuITc20fVu2EDIHFmMMDAwMu3btmoPVIAYGBgY3N7cUgq5CMghnGO3atWsOsYYwMDAwAABdNimIF3+3ngAAAABJRU5ErkJggg==" width="14" height="18" style="display:inline-block;vertical-align:middle"></span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="Nest gevonden"><span style="font-size:15px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAUCAYAAACEYr13AAAEHElEQVR4nG1TfWiVdRR+zu/33vtuuzndh7rcR21lyECcOtRwOleTUjECuzPa0rJQpKmhyJKE1+u00A38aiFaFBUF12pqMSes2iVRapmlaSmuOS/Zdp1zu7u7u+/X7/THdkWh89/5ep7nwHkI/xMMEBgAAQRwsh56c94sD9xaF+gr299RBwNELetKlhZM0NbHEmhWQuswTb2r4v1QbHSF0Lq5LH8cEjMcRy1NkUI3XTQvPNjxbZKIjq+ZsSw7DXuFkFNSvHLIYh4YTrgjyuUBnVR2mi5dj1fL6Iu7WtxyD6QJeVFIjsIWNyqOnO+jpLxDz0/LykrXcpkdX4ZyOJ41KdeVsnGYce7aIG+vjN0waWL2DNeRBVJTDwumyXFLfUW/T5+eZz/p7S09ct4GAARZ7r/5yg4NWJNwVLZwbc1NJCIu4b23dh7fnSQ865+Xmh6O5tIP5eVaRXu7+8u6Ui1UUDQzTU9tElKUDgzG4DouQIAUAlIwHNP6Hq6qTb147e9NrddNBoSoCIWcYFWVKD1y3rYsay6zUxqNjpger85eXQczYFkOx4YSTto431MJqZVtar1url0720OAIgYEMfi3qgWPlhz7sevzN55p+7dg4tOardhWithVcJVrK0mID8frdjW07DtTOXNKWduFWwwIQYCqb1y14FpJ3q+tL8yrfqnpdOVQf3SzaVvkWKYNSbbPl+LJD/f/sauhZd+J6vmrL5fk/lRfvzIfAAsA8I1Yk3pSvRPCU3M+O12z6LUde07uE467MW2czyM04XkkfOfPmnM9lcdWzK35Jyfj4zsP6XkqMlhESYBBF2ftaLwnkuLhcGHmBy0vzl9Tt7v5UG5XpLMofKdzeVNryalZk5bcnZrz6W1dqkQ0dr2vHxcAgIJBv/T7g6px58ovBLgqZtlWvhR6diS2bfmpq4eRzvTN3KmvRyb69oaFMH2SdMt0927fc7KuvLxcE5cvFzMRMTt8QAhJXoBveuSQbbuLqLt7gC7dvNut01CXchI6oI2MWL29kf5GANTeHnJFIBBQfr9fdvyFn12io4/lZKYUd/efWPHhd8821MwpbK4u27Chqe3weEWr0gWkNRzfeuijM7cNwyCipNEYxAAtbljsC25cVsuFhZPra+YUvlo959LBLUv45MvlWzkzM/3r6oVVAMAGRPIj6Z59DYMQCIAA9WXtssrbGSmne0xbKOJEgUemeHtji1YfbQsZxcXegP+KQwEoBkaZYRhEY6dUZmSIzqLoEzmOOuWYdr49YiJB4pMLj09Zv+XWVasiEHIBwDBAOwJgsGHckzMqbzQ/YFTnvbvtuXfe3rR4nQFDEICg3y/vnzWAB3bBzMQAMYPwP8GAYOYHe1emTcvCGDrfh2gYhggG/XKMlR4AGVPZOXv2+P8AuvrzpeuV45oAAAAASUVORK5CYII=" width="16" height="20" style="display:inline-block;vertical-align:middle"></span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="Nest geruimd"><span style="font-size:15px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABEAAAAWCAYAAAAmaHdCAAAE5UlEQVR42l1UWWxUZRT+/v+/987cdkr31k6H1ZalQ+m000gFTBEkBqNFgyNr1Ig2Eh/whaAGvdaIRB80oj4UTcAgEdvIWkQMESpohS7IYl2ILQiF0pZC25m7zF2ODzBGOU/n5Mt3Tr6zMdxlpIEfQy1PxfO7C4g1N7upuPWlmiomOW9YDk4u+qRjc1MsJtg3aytnFahije3SnkEDp+q2dup3J66vj8qrVanKJ7xltkeTHQc7juZ27H3sWlQcKOp02d7nKlaNzxRfCIlhxPAsj+F3IuqxiekyZ64gNwtMzM7LUAr7R+0TlkPrT94wuxqau5OpIgwAXo2V5Ef9aoWqYJItMEFhTMhGcshRfdU2YyvH4kZdNrFBlqGWSoKXSUQ5nDGXSax/xHT2sfNlZYHgNVPk3OwZ+a+E9z54ca1sGyu5bURMm9rGksmmt9/Z99kdmG9bVzGutJ8eTjq4yPSqmRcEg9SbxhdMP362t/H1pbNNv2+H3ydKTcuB5biQOQByYep2l6rry1/ecuTCpWmVwWJf8hABQmzIz5+XpipzcxL2g5OXROyh3MDONEkqGtMt27Yd5jgu8zx4lu06Al5oVFGeeKEk1DNneGS7SFfKTcf9jgHASKS8cRyj+ptZCrZHi5AIqN44SeHEOZKWBcuywAEYgJftEX+6vQ95I0mMkLcl63T3OkYAZ4DXs+i+9slXRyuH8lTsqr1XJBQFiuPCZYAgQsJ1IcV1PNveZ98zZotLGUrLpBNnllAsJsSbAHI2Lq88V5a3wW9acknvTV48OMbOZstIcAYfEWxFhmJZWHXqCoIDOmufkcu/rA7Ja8qn76zYvlvnDCBb2KrfRdqhSBCd4QJWfMPAM2euI0sIGGk+CMPEivY+FA/oaCvJ5Aem5sNne1N6FD2bAcQAgIjYuxuX9kiymGQIeItP9/Ho+QFcG5+JPdEg6jqvInRlFJ3Tc7FvZqGrEvGxUb1r88dHqjUNnGtarcQYI+LisCQ4WDzp7Z+ej66ZhSga0lH//V8IDSXwSzgfB8KFUFyQJAmmqmrz7ZWp5RIw3wNaQZy/b3tUL3PGPUmio9PyWWn/GDLGLMTTZBwaH4BuWl5BepqIJ8zLGEp8SATGWKvLGxoaPE3T+GsNX/3p2d5uNSfAZdP0nmy7iIy4hcGAjEDcwerOfuRyQZbnMH04/nbD561mc3OMAyABAK3HWkHdMXEik30L5i5cffp6UejvW3QqV+FbpmahSJExrfeWXWp5vCMgPtq09eimjvqovOiVI86/B5jalV5M9AerMloU0MJfgwH6tFiFokhM8sneij+GefnlOOC6R9pcvmxOd/dwisdTzuHCWemF0ayDiiQtHFCltv3VITsULGA56enJTEXiu2bkn9TJ24UM/0OVCms5PqE8mwFeEyA4A7yfQjXqA0HaoypiQdyy9xf++Pg8ePx5z0qaVtJU9LjVYblyXfqZ31YkjGSTP025vzoPLR1ToplPAS62Taz1G5XlB2lulPRIeLeGWonotsyN6x6Z8db6xY/GYjEFACgWEzFA6JGyr2luFZlVM1s7otFMGJHyk1RTSUZFuLkRUZkARgDXNI3/7/cS2B2MaaiVjIpwM9VEyIiEz8GIhH9OVISPNSIqsztNThE1TeOaViulBpAaAgGsEVHZiIRbExXhH/4BTRw+aPkvjewAAAAASUVORK5CYII=" width="16" height="16" style="display:inline-block;vertical-align:middle"></span></th>
        <th style="text-align:center;padding:3px 4px;cursor:help" title="Val geplaatst"><span style="font-size:15px"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAASCAYAAABSO15qAAADBElEQVR4nHWSzW9bRRTFz70z78Px13Nrp2oLChACQRHtohJI3WSFN2WHxKJLFvGfkKX/AzbsEBI7FGwBQiwjRUhsACkFCREaIaWQBpM2ij/jZ7/3ZuaycNrEqrjS3VzN+c2Zc4cAoAWoNqA+Wqx8teip98sLgVUE5QTQTNKfZjJM0vRp5u59cDrYaQHqQ8ACgBaACLDbFRQWzLR+kgj6k5gjT2NoLCJP09/jqVn2VUgi7wHYeQ1gPAPgvIor78jZpB8nxvgnxqHPjKkTdJlwVrAY50NkwBjdfeDOHWB3FzOAzDx8svIu1ut3uRJFkHiMmBkAEANQAD2JrmD/4e+59a9bevf+faDRADCzAgA4Pf0TRa3lxpWK3KzV8FK1etG1RVzNhW54cny33++/2Wg0smazyXOAIAjYQaRytfq5E5k4AYxz1gtCdPvdHx78+uBja8VorZ9rAICJSFqtlvJ9fzQYDD6bxLEoZhKIg4hTTM4ZNx51ew+LxZJeW7tdBYC9vT167qDX63G73bbpNIlH6fQVv5D/LV8qsQ4DzynmsJhflyifU0pNiORtANRut93cFmbv8HJ+p7f2VuX6lyec9WzKgjjlSBWw5C+9uh0f6Mza0vlpeQFgNCfeYFqLMvM0Kgb/AjnAOULoZVCTte+FcmBklzXzDuBAIpLuH9TjkBdYRGZzYlg3TLXEYq36XwAB7EJP2WxaAnHg4M7nxCywBc/PyFMyt4U5QGIGk5tlpHmfGciI2BCxEaLUh8q9jsJSoVZTs7suATY2NgwAfLv786edx0cD0RSKE4iARECAwAEqBO3nvOANACIi9IKD417PMrEJhG0gZAPM2heWILNx6Vr1dhCGL99aXV0hImk2mzyXwa0g4MTZ6s4NW+12B6lWmmYxCphgr19bDP0D8Q1f6BgAiEgAYHNzMz76p3Pvp0d//HiqbXqUjiYdM5p2zFlymAwn32x/98XhX49+WV5efvYXLsK4XPV6fbVaLofGmIvEU+Dx8WFSrtVyURQ92dra6gCg/wC7P2g7MFcP6gAAAABJRU5ErkJggg==" width="16" height="18" style="display:inline-block;vertical-align:middle"></span></th>
      </tr></thead><tbody>`;

    let totAll = emptyCount();
    let anyData = false;

    for (const zone of zones) {
      const base = 'maps/' + year + '/' + zone + '/data';

      // Polygonen en markers parallel ophalen
      const [markerSnap, polySnap] = await Promise.all([
        getDocs(collection(_db, base, 'markers')),
        getDocs(collection(_db, base, 'polygons'))
      ]);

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
          <td style="padding:3px 4px 3px 12px;color:#475569">↳ ${poly.label}</td>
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
      el.innerHTML = '<span style="color:#94a3b8;font-size:12px">Geen gegevens in deze periode.</span>';
      return;
    }

    html += `<tr style="font-weight:700;color:#1e293b;background:#f8fafc">
      <td style="padding:5px 4px">Totaal</td>
      ${renderCountCells(totAll)}
    </tr>`;
    html += '</tbody></table>';
    el.innerHTML = HDR + html;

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
      if (!reqInfo || !reqInfo.name || !reqInfo.place || !reqInfo.reason) {
        _showRequestForm(email, async (info) => {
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
          email: email || '', createdAt: new Date().toISOString(),
        });
      } catch (e) { console.warn('[app] aanvraaggegevens opslaan mislukt', e); }
      await setDoc(ref, {
        role:        'pending',
        email:       email || '',
        displayName: auth.currentUser?.displayName || reqInfo.name || '',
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
    _simpleModeDefault = data?.simpleMode === true; // Fix 209: door beheer ingestelde standaard (Eenvoudige modus)
    updateHeaderRole(_currentRole, data?.displayName || auth.currentUser?.displayName || '');
    const rawZones = Array.isArray(data?.zones) ? data.zones : [];
    // Zones herladen om nieuwe gebieden mee te nemen, daarna filteren
    await _loadZonesFromFirestore();
    _currentZones = rawZones.map(normalizeZone).filter(z => ZONE_META[z]);

    // Beheer knop tonen voor admin, manager en volunteer (Fix 102)
    if (_currentRole === 'admin' || _currentRole === 'manager' || _currentRole === 'volunteer') {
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
function _showRequestForm(email, onSubmit) {
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.remove('hidden');
  document.getElementById('pending-info')?.classList.add('hidden');
  document.getElementById('request-form')?.classList.remove('hidden');
  const nameEl = document.getElementById('req-name');
  if (nameEl && !nameEl.value) nameEl.value = auth.currentUser?.displayName || '';
  const err = document.getElementById('req-error');
  const btn = document.getElementById('req-submit');
  if (btn) btn.onclick = async () => {
    const name   = document.getElementById('req-name')?.value.trim();
    const place  = document.getElementById('req-place')?.value.trim();
    const reason = document.getElementById('req-reason')?.value.trim();
    const fail = (m) => { if (err) { err.textContent = m; err.classList.remove('hidden'); } };
    if (!name || !place || !reason) return fail('Vul je naam, woonplaats en de reden van je aanvraag in.');
    if (reason.length < 10) return fail('Geef iets meer toelichting bij de reden van je aanvraag.');
    err?.classList.add('hidden');
    btn.disabled = true;
    try {
      await onSubmit({ name: name.slice(0, 100), place: place.slice(0, 100), reason: reason.slice(0, 500) });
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
