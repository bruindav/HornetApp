// firebase.js — Fix 312
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup,
         createUserWithEmailAndPassword, signInWithEmailAndPassword,
         sendPasswordResetEmail } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getStorage, ref, uploadBytes, getDownloadURL, deleteObject, list, getMetadata }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';
import { firebaseConfig } from './config.js';

export const app     = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth    = getAuth(app);
export const storage = getStorage(app);

export function loginWithGoogle(forceSelectAccount = false) {
  const provider = new GoogleAuthProvider();
  if (forceSelectAccount) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return signInWithPopup(auth, provider);
}

export function loginWithEmail(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

export function registerWithEmail(email, password) {
  return createUserWithEmailAndPassword(auth, email, password);
}

export function resetPassword(email) {
  return sendPasswordResetEmail(auth, email);
}

// Fix 213: foto uploaden/verwijderen (gebruikt bij markers en zichtlijnen)
// Met timeout: zonder dit kan een upload bij een verkeerd ingestelde Storage-bucket of
// geblokkeerde rules onbeperkt "hangen" zonder ooit een fout te geven (bekend SDK-gedrag).
function _withTimeout(promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}
// Fix 298: de eerste upload van een sessie liep regelmatig vast op het ophalen van de
// foto-link (eerste verbinding met Storage + tokens vernieuwen). Nu: upload max. 2 pogingen,
// link ophalen max. 3 pogingen met een korte pauze ertussen.
const _sleep = (ms) => new Promise(r => setTimeout(r, ms));
export async function uploadActionPhoto(blob, path) {
  const storageRef = ref(storage, path);
  const meta = { contentType: blob.type || 'image/jpeg',
    customMetadata: { uploadedBy: auth.currentUser?.uid || '' } }; // Fix 296: wie mag verwijderen
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await _withTimeout(uploadBytes(storageRef, blob, meta), 25000,
        'Uploaden duurde te lang (25s) — controleer je verbinding en probeer het opnieuw.');
      lastErr = null; break;
    } catch (e) {
      lastErr = e;
      console.warn(`[uploadActionPhoto] upload poging ${attempt} mislukt:`, e?.code || e?.message);
      // Geweigerd door de regels of te groot: opnieuw proberen heeft geen zin
      if (e?.code === 'storage/unauthorized' || e?.code === 'storage/quota-exceeded') break;
      if (attempt < 2) await _sleep(1500);
    }
  }
  if (lastErr) throw lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await _withTimeout(getDownloadURL(storageRef), 10000, 'Ophalen van de foto-link duurde te lang.');
    } catch (e) {
      console.warn(`[uploadActionPhoto] foto-link poging ${attempt} mislukt:`, e?.code || e?.message);
      if (attempt === 3) throw new Error('Foto is geüpload, maar de link kon niet worden opgehaald. Probeer opnieuw op te slaan.');
      await _sleep(1000 * attempt);
    }
  }
}
export async function deleteActionPhoto(path) {
  try { await deleteObject(ref(storage, path)); } catch { /* al weg, of nooit bestaan — negeren */ }
}

// Fix 312: alle foto's in de opslag opsommen (alleen admin mag 'list'), met grootte en datum
export async function listActionPhotos() {
  const out = []; let pageToken;
  do {
    const res = await list(ref(storage, 'action-photos'), { maxResults: 1000, pageToken });
    for (const it of res.items) {
      try { const m = await getMetadata(it); out.push({ path: it.fullPath, size: m.size || 0, created: Date.parse(m.timeCreated) || 0 }); }
      catch { out.push({ path: it.fullPath, size: 0, created: 0 }); }
    }
    pageToken = res.nextPageToken;
  } while (pageToken);
  return out;
}
