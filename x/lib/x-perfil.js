// Se inyectan en una pestaña de X abierta en el perfil (x.com/usuario) o en su página "Acerca de"
// (x.com/usuario/about). Autocontenidas.

export async function extraerPerfilX() {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const numero = s => {
    if (!s) return null;
    const t = s.replace(/\s/g, ' ').trim().toLowerCase();
    const m = t.match(/([\d.,]+)\s*(k|m|mil|mill|millones|millón)?/);
    if (!m) return null;
    let n = m[1];
    if (m[2]) {
      n = parseFloat(n.replace(/,/g, '.').replace(/\.(?=.*\.)/g, ''));
      return Math.round(n * (/^(k|mil)$/.test(m[2]) ? 1e3 : 1e6));
    }
    return parseInt(n.replace(/[.,]/g, ''), 10);
  };
  for (let i = 0; i < 30; i++) {
    if (document.querySelector('[data-testid="UserName"]')) break;
    const txt = document.body ? document.body.innerText : '';
    if (/esta cuenta no existe|this account doesn.t exist|cuenta suspendida|account suspended/i.test(txt)) {
      return { error: 'la cuenta no existe o está suspendida' };
    }
    if (location.pathname.startsWith('/i/flow/login')) return { error: 'sin sesión de X', detener: true };
    await dormir(500);
  }
  const q = sel => { const e = document.querySelector(sel); return e ? e.innerText.trim() : ''; };
  const nombreBloque = document.querySelector('[data-testid="UserName"]');
  if (!nombreBloque) return { error: 'no cargó el perfil' };
  const nombre = (nombreBloque.innerText.split('\n')[0] || '').trim();
  // Seguidores: el enlace .../verified_followers o .../followers. El atributo title suele traer la cifra exacta.
  let seguidores = null;
  const enlace = document.querySelector('a[href$="/verified_followers"], a[href$="/followers"]');
  if (enlace) {
    const conTitulo = enlace.querySelector('[title]');
    seguidores = numero((conTitulo && conTitulo.getAttribute('title')) || enlace.innerText);
  }
  return {
    nombre,
    bio: q('[data-testid="UserDescription"]'),
    ubicacion: q('[data-testid="UserLocation"]'),
    extra: q('[data-testid="UserProfessionalCategory"]'),
    seguidores
  };
}

// Página "Acerca de esta cuenta": X muestra el país donde está basada la cuenta.
export async function extraerBasadaEnX() {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 16; i++) {
    const t = (document.body && document.body.innerText) || '';
    const m = t.match(/(?:Account based in|Cuenta (?:basada|con sede|ubicada) en|País o región de la cuenta|Ubicación de la cuenta)\s*\n+\s*([^\n]{2,60})/i)
      || t.match(/(?:Account based in|Cuenta (?:basada|con sede|ubicada) en)\s+([^\n]{2,60})/i);
    if (m) return { basadaEn: m[1].trim() };
    await dormir(500);
  }
  return { basadaEn: '' };
}
