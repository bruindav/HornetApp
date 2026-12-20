// escape.js — Fix 296 (escJsAttr verwijderd: geen inline handlers meer)
// ENIGE plek voor het veilig tonen van gebruikersdata in HTML. Gebruik dit overal waar
// tekst van gebruikers, imports of externe bronnen (namen, opmerkingen, adressen, labels)
// in een HTML-string terechtkomt. Liever nog: textContent gebruiken.

// Tekst in HTML-inhoud of in een attribuut tussen aanhalingstekens.
export function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Alleen echte kleurwaarden doorlaten (voor style="background:...").
export function safeColor(c, fallback = '#ffcc00') {
  const v = String(c ?? '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(v) || /^[a-zA-Z]{3,20}$/.test(v) || /^rgba?\([\d\s.,%]+\)$/.test(v) ? v : fallback;
}

// Alleen http(s)-links doorlaten (geen javascript: of data:).
export function safeUrl(u) {
  try {
    const url = new URL(String(u ?? ''), location.href);
    return (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : '';
  } catch { return ''; }
}

// Fix 311: SHA-256 van het (kleingeschreven) e-mailadres. Staat in de openbare rollenlijst
// i.p.v. het adres zelf, zodat staf op e-mailadres kan zoeken zonder dat adressen leesbaar zijn.
export async function emailHash(email) {
  const data = new TextEncoder().encode(String(email || '').trim().toLowerCase());
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
