// Se inyecta en una pestaña de instagram.com. Lee el perfil con la API web que usa la propia página
// (con la sesión del usuario). Si no responde, usa la página del perfil (og:description).
// Autocontenida.

export async function leerPerfilIG(usuario) {
  const numero = s => {
    if (!s) return null;
    const m = String(s).trim().toLowerCase().match(/([\d.,]+)\s*(k|m|mil|mill)?/);
    if (!m) return null;
    if (m[2]) return Math.round(parseFloat(m[1].replace(',', '.')) * (m[2] === 'k' || m[2] === 'mil' ? 1e3 : 1e6));
    return parseInt(m[1].replace(/[.,]/g, ''), 10);
  };
  const seguidoresEnHtml = html => {
    const m = html.match(/"edge_followed_by":\{"count":(\d+)\}/) || html.match(/"follower_count":(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  };
  let motivoApi = '';
  try {
    const res = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(usuario)}`, {
      credentials: 'include',
      headers: { 'x-ig-app-id': '936619743392459', 'x-requested-with': 'XMLHttpRequest' }
    });
    if (res.status === 404) return { error: 'la cuenta no existe' };
    if (/\/accounts\/login|\/challenge/.test(res.url)) return { error: 'sin sesión de Instagram o pidió verificación', detener: true };
    const cuerpo = await res.text();
    let j = null;
    try { j = JSON.parse(cuerpo); } catch (e) { /* no es JSON */ }
    if (res.status === 429 || (j && /wait a few minutes|espera unos minutos/i.test(j.message || ''))) {
      return { error: 'Instagram pidió esperar (límite)', detener: true };
    }
    if (j && (j.require_login || j.checkpoint_url)) return { error: 'Instagram pidió iniciar sesión o verificar la cuenta', detener: true };
    const u = j && j.data && j.data.user;
    if (u) {
      let direccion = '';
      try {
        const b = u.business_address_json ? JSON.parse(u.business_address_json) : null;
        if (b) direccion = [b.city_name, b.region_name, b.country_code].filter(Boolean).join(', ');
      } catch (e) { /* sin dirección */ }
      return {
        nombre: u.full_name || '',
        bio: u.biography || '',
        ubicacion: direccion,
        extra: [u.category_name, u.business_category_name].filter(Boolean).join(' · '),
        seguidores: u.edge_followed_by ? u.edge_followed_by.count : null
      };
    }
    if (j && j.data && j.data.user === null) return { error: 'la cuenta no existe o es privada' };
    motivoApi = `API ${res.status}${j && j.message ? `: ${j.message}` : ''}`;
  } catch (e) {
    motivoApi = `API: ${e.message}`;
  }
  // Respaldo: la página del perfil (og:description o los datos que trae el HTML)
  const res = await fetch(`/${encodeURIComponent(usuario)}/`, { credentials: 'include' });
  if (res.status === 404) return { error: 'la cuenta no existe' };
  if (res.status === 429) return { error: 'Instagram pidió esperar (límite)', detener: true };
  if (/\/accounts\/login|\/challenge/.test(res.url)) return { error: 'sin sesión de Instagram o pidió verificación', detener: true };
  const html = await res.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const d = (doc.querySelector('meta[property="og:description"]') || {}).content || '';
  const t = (doc.querySelector('meta[property="og:title"]') || {}).content || '';
  const seguidores = seguidoresEnHtml(html) ?? (d ? numero(d.split(',')[0]) : null);
  if (seguidores === null) return { error: `sin datos (${motivoApi || 'la página no trajo el perfil'})` };
  return { nombre: (t.match(/^(.*?)\s*\(@/) || [])[1] || '', bio: '', ubicacion: '', extra: '', seguidores };
}
