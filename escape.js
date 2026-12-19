// escape.js — Fix 295
// ENIGE plek voor het veilig tonen van gebruikersdata in HTML. Gebruik dit overal waar
// tekst van gebruikers, imports of externe bronnen (namen, opmerkingen, adressen, labels)
// in een HTML-string terechtkomt. Liever nog: textContent gebruiken.

// Tekst in HTML-inhoud of in een attribuut tussen aanhalingstekens.
export function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Tekst als JS-string binnen een inline handler: onclick="fn('${escJsAttr(x)}')".
// Eerst JS-escapen (de browser decodeert HTML-entities vóór het JS leest), dan HTML-escapen.
export function escJsAttr(s) {
  const js = String(s ?? '')
    .replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/</g, '\\x3c');
  return escHtml(js);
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
