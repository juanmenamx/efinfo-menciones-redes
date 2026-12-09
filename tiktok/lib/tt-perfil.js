// Se inyecta en una pestaña de TikTok abierta en el perfil (tiktok.com/@usuario). Autocontenida.
// Primero intenta los datos que la página trae incrustados (cifra exacta); si no, lee lo visible.

export async function extraerPerfilTT() {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const numero = s => {
    if (!s) return null;
    const m = String(s).trim().match(/([\d.,]+)\s*([KkMm])?/);
    if (!m) return null;
    let n = parseFloat(m[1].replace(',', '.'));
    if (m[2]) n *= /k/i.test(m[2]) ? 1e3 : 1e6;
    return Math.round(n);
  };
  for (let i = 0; i < 30; i++) {
    if (document.querySelector('#captcha-verify-container, [id*="captcha_container"], [class*="captcha-verify"]')) {
      return { error: 'TikTok pidió verificación (captcha)', detener: true };
    }
    if (document.querySelector('[data-e2e="followers-count"]')) break;
    if (/no se pudo encontrar esta cuenta|couldn't find this account/i.test(document.body ? document.body.innerText : '')) {
      return { error: 'la cuenta no existe' };
    }
    await dormir(500);
  }
  const q = sel => { const e = document.querySelector(`[data-e2e="${sel}"]`); return e ? e.innerText.trim() : ''; };
  let datos = null;
  try {
    const s = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
    const j = s ? JSON.parse(s.textContent) : null;
    const info = j && j.__DEFAULT_SCOPE__ && j.__DEFAULT_SCOPE__['webapp.user-detail'] && j.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo;
    if (info && info.user) datos = info;
  } catch (e) { /* se usa lo visible */ }
  const u = datos ? datos.user : {};
  const st = datos ? (datos.statsV2 || datos.stats || {}) : {};
  const seguidores = st.followerCount != null ? Number(st.followerCount) : numero(q('followers-count'));
  if (!datos && !q('followers-count')) return { error: 'no cargó el perfil' };
  return {
    nombre: u.nickname || q('user-subtitle') || '',
    bio: u.signature || q('user-bio') || '',
    ubicacion: u.region ? `Región: ${u.region}` : '',
    basadaEn: u.region || '',
    extra: [u.language ? `idioma ${u.language}` : '', u.commerceUserInfo && u.commerceUserInfo.category ? u.commerceUserInfo.category : ''].filter(Boolean).join(' · '),
    seguidores: Number.isFinite(seguidores) ? seguidores : null
  };
}
