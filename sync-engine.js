// sync-engine.js — Fix 367
// Firestore sync voor HornetApp
// Wijziging t.o.v. Fix 12: zoneId wordt nu automatisch meegegeven
// aan alle saveDoc-aanroepen, zodat Firestore rules canWriteZone() correct
// kunnen evalueren voor zowel admin als vrijwilligers.

import { app, auth } from './firebase.js';
import {
  getFirestore,
  collection, doc,
  setDoc, deleteDoc, updateDoc, arrayUnion, increment, // Fix 340
  onSnapshot,
  query, where, limit, getDocs, addDoc, writeBatch, // Fix 310/315: reacties
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const db = getFirestore(app);

let _year  = String(new Date().getFullYear());
let _group = 'Hoornaar_Zeist';
let _base  = '';
let _unsubscribers = [];

// ======================= Scope =======================
// Zone alias: oude Hoornaar_ prefix → korte naam voor zoneId in documenten
const _ZONE_ALIAS = {
  'Hoornaar_Zeist':      'Zeist',
  'Hoornaar_Bilthoven':  'Bilthoven',
  'Hoornaar_Driebergen': 'Driebergen',
  'Hoornaar_Utrecht':    'Utrecht',
};
function _normalizeZone(z) { return _ZONE_ALIAS[z] || z; }

export function setActiveScope(year, group) {
  _year  = year;
  _group = _normalizeZone(group);   // zoneId altijd kort (Zeist, niet Hoornaar_Zeist)
  _base  = `maps/${year}/${group}/data`;  // Firestore pad ongewijzigd
  _unsubscribers.forEach(fn => { try { fn(); } catch {} });
  _unsubscribers = [];
  return { base: _base };
}

// Geeft de huidige actieve group/zone terug
export function getActiveGroup() {
  return _group;
}

// ======================= Realtime listeners =======================
export function listenToCloudChanges({
  onMarkerUpdate,  onMarkerDelete,
  onLineUpdate,    onLineDelete,
  onSectorUpdate,  onSectorDelete,
  onPolygonUpdate, onPolygonDelete,
  onSearchCircleUpdate, onSearchCircleDelete,
  onActieUpdate, onActieDelete // Fix 329
}) {
  _unsubscribers.forEach(fn => { try { fn(); } catch {} });
  _unsubscribers = [];

  function listen(colName, onUpdate, onDelete) {
    const colRef = collection(db, _base, colName);
    const unsub = onSnapshot(query(colRef), (snap) => {
      snap.docChanges().forEach(change => {
        // Fix 300: bijhouden welke documenten al in de cloud staan (zie saveDoc)
        const key = `${_base}/${colName}/${change.doc.id}`;
        if (change.type === 'removed') _known.delete(key); else _known.add(key);
        const data = { id: change.doc.id, ...change.doc.data() };
        if (change.type === 'added' || change.type === 'modified') {
          onUpdate && onUpdate(data);
        } else if (change.type === 'removed') {
          onDelete && onDelete(change.doc.id);
        }
      });
    }, (err) => {
      console.warn(`[sync] listener fout op ${colName}:`, err.code, err.message);
    });
    _unsubscribers.push(unsub);
  }

  listen('markers',  onMarkerUpdate,  onMarkerDelete);
  listen('lines',    onLineUpdate,    onLineDelete);
  listen('sectors',  onSectorUpdate,  onSectorDelete);
  listen('polygons', onPolygonUpdate, onPolygonDelete);
  listen('searchcircles', onSearchCircleUpdate, onSearchCircleDelete);
  listen('acties', onActieUpdate, onActieDelete); // Fix 329: opsporingsacties
}

// ======================= Schrijf helpers =======================
// Fix 300: wie heeft dit gemaakt en wanneer. Alleen bij het AANMAKEN van een document
// komen createdBy (uid) en createdAt (servertijd) erbij; bij wijzigen nooit (de regels
// eisen dat die velden dan ongewijzigd blijven). Zo kan een vrijwilliger alleen zijn eigen
// registraties wijzigen, tot 1 week na het plaatsen.
const _known = new Set();
async function saveDoc(colName, id, data) {
  const key = `${_base}/${colName}/${id}`;
  const isNew = !_known.has(key);
  const payload = { ...data };
  delete payload.createdBy; delete payload.createdAt;
  if (isNew) {
    payload.createdBy = auth.currentUser?.uid || null;
    payload.createdAt = serverTimestamp();
    _known.add(key);
  }
  try {
    await setDoc(doc(db, _base, colName, id), payload, { merge: true });
  } catch (err) {
    if (isNew) _known.delete(key);
    console.error(`[sync] saveDoc ${colName}/${id} mislukt:`, err.code, '—', err.message);
    throw err; // zodat aanroeper ook weet dat het mislukt is
  }
}

async function deleteDocument(colName, id) {
  try {
    await deleteDoc(doc(db, _base, colName, id));
  } catch (err) {
    console.error(`[sync] deleteDoc ${colName}/${id} mislukt:`, err.code, '—', err.message);
  }
}

// ======================= Markers =======================
export function saveMarkerToCloud(data) {
  return saveDoc('markers', data.id, { ...data, zoneId: data.zoneId || _group });
}
export function deleteMarkerFromCloud(id) { return deleteDocument('markers', id); }
// Fix 301: alleen losse velden van een marker bijwerken (bijv. hasLines op een lokpot)
export function patchMarkerInCloud(id, fields) { return saveDoc('markers', id, fields); }

// ======================= Lines =======================
export function saveLineToCloud(data) {
  return saveDoc('lines', data.id, { ...data, zoneId: data.zoneId || _group });
}
export function deleteLineFromCloud(id) { return deleteDocument('lines', id); }
// Fix 340: koninginnen in een val +1/−1 — regel aan het logboek toevoegen en teller ophogen,
// allebei atomair (meerdere mensen tegelijk gaat goed)
export function addValCatch(id, entry) {
  return updateDoc(doc(db, _base, 'markers', id), { catchLog: arrayUnion(entry), koninginnen: increment(entry.delta) });
}
// Fix 341: betrouwbare meting op een zichtlijn toevoegen of laten vervallen (logboek, atomair)
export function addLineMeting(id, entry) {
  return updateDoc(doc(db, _base, 'lines', id), { metingLog: arrayUnion(entry) });
}
// Fix 339: alleen enkele velden van een zichtlijn bijwerken (stem betrouwbaar, kandidaat, omvang)
export function patchLineInCloud(id, fields) { return saveDoc('lines', id, fields); }

// ======================= Sectors =======================
export function saveSectorToCloud(data) {
  return saveDoc('sectors', data.id, { ...data, zoneId: data.zoneId || _group });
}
export function deleteSectorFromCloud(id) { return deleteDocument('sectors', id); }
// Fix 367: alleen de kleur van een zoekboog bijwerken (iedereen in het gebied)
export function patchSectorInCloud(id, fields) { return saveDoc('sectors', id, fields); }

// ======================= Polygons =======================
// Fix 306: alleen enkele velden van een deelgebied bijwerken (bijv. gekoppelde vrijwilligers)
export function patchPolygonInCloud(id, fields) { return saveDoc('polygons', id, fields); }
export function savePolygonToCloud(data) {
  return saveDoc('polygons', data.id, { ...data, zoneId: data.zoneId || _group });
}
export function deletePolygonFromCloud(id) { return deleteDocument('polygons', id); }

// ======================= Zoekcirkels (Fix 275) =======================
// Gedeelde, aanpasbare cirkel om het huidige zoekgebied tijdens opsporing aan te geven.
export function saveSearchCircleToCloud(data) {
  return saveDoc('searchcircles', data.id, { ...data, zoneId: data.zoneId || _group });
}
export function deleteSearchCircleFromCloud(id) { return deleteDocument('searchcircles', id); }

// Fix 329: opsporingsactie (datum/tijd, lokpotten, uitkomst)
export function saveActieToCloud(data) {
  return saveDoc('acties', data.id, { ...data, zoneId: data.zoneId || _group });
}

// ======================= Reacties (Fix 310) =======================
// Reacties bij een melding: alleen toevoegen (max 100 tekens), nooit wijzigen. Staf mag wissen.
export async function listComments(markerId) {
  const snap = await getDocs(query(collection(db, _base, 'comments'), where('markerId', '==', markerId), limit(200)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.markerId === markerId);
}
export async function addComment(markerId, text, by) {
  // Fix 315: reactie + 'laatste reactie'-tijd in één keer; de regels weigeren binnen 10 seconden
  const uid = auth.currentUser?.uid || null;
  const b = writeBatch(db);
  const id = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  b.set(doc(db, _base, 'comments', id), {
    markerId, text, by: String(by || '').slice(0, 100), uid, zoneId: _group, createdAt: serverTimestamp()
  });
  b.set(doc(db, 'commentRate', uid), { last: serverTimestamp() });
  return b.commit();
}
export async function deleteComment(id) { return deleteDoc(doc(db, _base, 'comments', id)); }
