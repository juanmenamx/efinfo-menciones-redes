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
  try {
    const res = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(usuario)}`, {
      credentials: 'include',
      headers: { 'x-ig-app-id': '936619743392459', 'x-requested-with': 'XMLHttpRequest' }
    });
    if (res.status === 404) return { error: 'la cuenta no existe' };
    if (res.status === 429) return { error: 'Instagram pidió esperar (límite)', detener: true };
    if (/\/accounts\/login|\/challenge/.test(res.url)) return { error: 'sin sesión de Instagram o pidió verificación', detener: true };
    if (res.ok) {
      const j = await res.json();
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
    }
  } catch (e) { /* se intenta con la página */ }
  // Respaldo: og:description = "12K seguidores, 300 seguidos, 500 publicaciones - Ver fotos ... de Nombre (@usuario)"
  const res = await fetch(`/${encodeURIComponent(usuario)}/`, { credentials: 'include' });
  if (res.status === 404) return { error: 'la cuenta no existe' };
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  const d = (doc.querySelector('meta[property="og:description"]') || {}).content || '';
  const t = (doc.querySelector('meta[property="og:title"]') || {}).content || '';
  if (!d) return { error: 'no se pudo leer el perfil' };
  return { nombre: (t.match(/^(.*?)\s*\(@/) || [])[1] || '', bio: '', ubicacion: '', extra: '', seguidores: numero(d.split(',')[0]) };
}
