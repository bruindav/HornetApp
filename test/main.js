// main.js — Fix 327
// Auth-gated bootstrap met email/wachtwoord + Google login
import { auth } from './firebase.js';
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

function showLogin(){
  document.getElementById('login-screen')?.classList.remove('hidden');
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.add('hidden');
}
function showApp(){
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.remove('hidden');
}
function showPending(email){
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('pending-screen')?.classList.remove('hidden');
  const emailEl = document.getElementById('pending-email');
  if(emailEl) emailEl.textContent = email || '';
}
function renderHeader(user){
  // Naam wordt gevuld vanuit Firestore via updateHeaderRole in app-core.js
  // Hier alleen de hdr-role alvast leegmaken zodat er geen oude waarde staat
}
async function startAppOnce(){
  if (window.__hornetAppBooted) return;
  window.__hornetAppBooted = true;
  const mod = await import('./app-core.js');
  mod.boot();
  // Fix 307: melding bij een nieuwe versie (blijft staan tot "Bijwerken")
  import('./update-check.js').then(m => m.startUpdateChecks()).catch(() => {});
}

function reloadApp(){
  // Na uitloggen/inloggen: harde reload om kaart-herinitialisatie te voorkomen
  location.reload();
}

function showError(msg) {
  const el = document.getElementById('login-error');
  if (el) { el.textContent = msg; el.classList.remove('hidden'); }
}
function clearError() {
  const el = document.getElementById('login-error');
  if (el) el.classList.add('hidden');
}

window.addEventListener('DOMContentLoaded', () => {
  // Tab wisselen
  document.getElementById('tab-login')?.addEventListener('click', () => {
    document.getElementById('tab-login').classList.add('active');
    document.getElementById('tab-register').classList.remove('active');
    document.getElementById('panel-login').classList.remove('hidden');
    document.getElementById('panel-register').classList.add('hidden');
    clearError();
  });
  document.getElementById('tab-register')?.addEventListener('click', () => {
    document.getElementById('tab-register').classList.add('active');
    document.getElementById('tab-login').classList.remove('active');
    document.getElementById('panel-register').classList.remove('hidden');
    document.getElementById('panel-login').classList.add('hidden');
    clearError();
  });
  // Fix 327: uitnodigingslink (…/#registreer) opent direct het tabblad Registreren
  if (location.hash === '#registreer') {
    document.getElementById('tab-register')?.click();
    history.replaceState(history.state, '', location.pathname + location.search);
  }

  // Google login
  document.querySelectorAll('.btn-google').forEach(btn => {
    btn.addEventListener('click', async () => {
      clearError();
      // Fix 285: "Registreren met Google" vereist eerst de aanvraaggegevens
      if (btn.closest('#panel-register')) {
        const req = readRegRequest();
        if (!req) return;
        sessionStorage.setItem('reg_request', JSON.stringify(req));
      }
      try {
        const { loginWithGoogle } = await import('./firebase.js');
        const forceSelect = sessionStorage.getItem('force_account_select') === '1';
        sessionStorage.removeItem('force_account_select');
        await loginWithGoogle(forceSelect);
      } catch(e) { sessionStorage.removeItem('reg_request'); showError(firebaseErrorNL(e.code)); }
    });
  });

  // Email inloggen
  document.getElementById('btn-login-email')?.addEventListener('click', async () => {
    clearError();
    const email = document.getElementById('login-email')?.value.trim();
    const pass  = document.getElementById('login-pass')?.value;
    if (!email || !pass) { showError('Vul e-mail en wachtwoord in.'); return; }
    try {
      const { loginWithEmail } = await import('./firebase.js');
      await loginWithEmail(email, pass);
    } catch(e) { showError(firebaseErrorNL(e.code)); }
  });

  // Email registreren
  document.getElementById('btn-register-email')?.addEventListener('click', async () => {
    clearError();
    const email = document.getElementById('reg-email')?.value.trim();
    const pass  = document.getElementById('reg-pass')?.value;
    const pass2 = document.getElementById('reg-pass2')?.value;
    if (!email || !pass) { showError('Vul e-mail en wachtwoord in.'); return; }
    if (pass !== pass2)  { showError('Wachtwoorden komen niet overeen.'); return; }
    if (pass.length < 6) { showError('Wachtwoord moet minimaal 6 tekens zijn.'); return; }
    const req = readRegRequest();   // Fix 285
    if (!req) return;
    sessionStorage.setItem('reg_request', JSON.stringify(req));
    try {
      const { registerWithEmail } = await import('./firebase.js');
      await registerWithEmail(email, pass);
    } catch(e) { sessionStorage.removeItem('reg_request'); showError(firebaseErrorNL(e.code)); }
  });

  // Wachtwoord vergeten
  document.getElementById('btn-forgot')?.addEventListener('click', async () => {
    const email = document.getElementById('login-email')?.value.trim();
    if (!email) { showError('Vul eerst je e-mailadres in.'); return; }
    try {
      const { resetPassword } = await import('./firebase.js');
      await resetPassword(email);
      showError('Reset-link verstuurd! Controleer je inbox.');
    } catch(e) { showError(firebaseErrorNL(e.code)); }
  });

  // Uitloggen (header)
  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    await signOut(auth);
    sessionStorage.setItem('force_account_select', '1');
    reloadApp();
  });
  // Uitloggen (pending scherm)
  document.getElementById('pending-logout')?.addEventListener('click', async () => {
    await signOut(auth);
    reloadApp();
  });
});

// Fix 285: aanvraaggegevens (naam, plaats, reden) uit het registratieformulier.
// Alleen in sessionStorage tot het pending-account is aangemaakt; daarna in het
// roles-document zolang de aanvraag openstaat en door de beheerder wordt gewist.
function readRegRequest() {
  const name   = document.getElementById('reg-name')?.value.trim();
  const place  = document.getElementById('reg-place')?.value.trim();
  const reason = document.getElementById('reg-reason')?.value.trim();
  if (!name || !place || !reason) { showError('Vul je naam, woonplaats en de reden van je aanvraag in.'); return null; }
  if (reason.length < 10)         { showError('Geef iets meer toelichting bij de reden van je aanvraag.'); return null; }
  return { name: name.slice(0, 100), place: place.slice(0, 100), reason: reason.slice(0, 500) };
}

function firebaseErrorNL(code) {
  const map = {
    'auth/user-not-found':       'Geen account gevonden met dit e-mailadres.',
    'auth/wrong-password':       'Onjuist wachtwoord.',
    'auth/email-already-in-use': 'Dit e-mailadres is al in gebruik.',
    'auth/invalid-email':        'Ongeldig e-mailadres.',
    'auth/weak-password':        'Wachtwoord is te zwak (min. 6 tekens).',
    'auth/too-many-requests':    'Te veel pogingen. Probeer later opnieuw.',
    'auth/popup-closed-by-user': 'Inloggen geannuleerd.',
    'auth/invalid-credential':   'E-mail of wachtwoord onjuist.',
  };
  return map[code] || `Fout: ${code}`;
}

// Fix 281: demo direct proberen met #demo achter het adres (bijv. vanuit DigidaveStore)
const DEMO_LOGIN = { email: 'demo@hoornaarzoeken.nl', pass: 'Demo2026' };
let _demoPending = location.hash === '#demo';
if (_demoPending) history.replaceState(history.state, '', location.pathname + location.search);

// Auth state gate
onAuthStateChanged(auth, (user) => {
  if (user) {
    _demoPending = false;   // al ingelogd: niets overschrijven
    showApp();
    renderHeader(user);
    startAppOnce();
  } else {
    showLogin();
    if (_demoPending) {
      _demoPending = false;
      const em = document.getElementById('login-email'), pw = document.getElementById('login-pass');
      if (em) em.value = DEMO_LOGIN.email;
      if (pw) pw.value = DEMO_LOGIN.pass;
      import('./firebase.js')
        .then(({ loginWithEmail }) => loginWithEmail(DEMO_LOGIN.email, DEMO_LOGIN.pass))
        .catch(e => showError(firebaseErrorNL(e.code)));
    }
    // Niet resetten — bij opnieuw inloggen herladen we de pagina via logoutBtn
  }
});
