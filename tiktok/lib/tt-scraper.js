// Se inyecta en la pestaña de TikTok con chrome.scripting.executeScript.
// Debe ser autocontenida (sin imports ni variables de fuera).
// Lee los videos directamente de las tarjetas de búsqueda, hashtag o perfil: texto, cuenta y
// el número que muestra la tarjeta (me gusta en la búsqueda, vistas en el perfil).
// La fecha sale del ID del video. Trabaja por tramos de ~20 s.

export async function recolectarVideosTT({ desdeMs, hastaMs = null, maxVideos, maxMs, primero, cronologico }) {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const inicio = Date.now();
  const fechaDeId = id => {
    try { return Number(BigInt(id) >> 32n) * 1000; } catch (e) { return null; }
  };
  const enlaces = () => [...document.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]')];
  const captcha = () => !!document.querySelector('#captcha-verify-container, [id*="captcha_container"], .captcha_verify_container, [class*="captcha-verify"]');
  const sinResultados = () =>
    /no se encontraron resultados|no results found|no se encontró ningún video|couldn't find this account|no se pudo encontrar esta cuenta/i
      .test((document.body && document.body.innerText) || '');
  const numero = s => {
    if (!s) return '';
    const m = s.trim().match(/([\d.,]+)\s*([KkMm])?/);
    if (!m) return '';
    let n = parseFloat(m[1].replace(',', '.'));
    if (m[2]) n *= /k/i.test(m[2]) ? 1e3 : 1e6;
    return Math.round(n);
  };
  const limpiarAlt = (alt, nombre) => {
    // "texto... creado por Nombre con la música sonido original de ..."
    let t = (alt || '').replace(/\s+(creado por|created by)\s.*$/i, '').trim();
    if (nombre && t.endsWith(nombre)) t = t.slice(0, -nombre.length).trim();
    return t;
  };

  if (primero) {
    window.__eftt = { vistos: new Set(), sinNuevos: 0, viejosSeguidos: 0 };
    let listo = false;
    for (let i = 0; i < 30 && !listo; i++) {
      if (captcha()) return { estado: 'captcha', videos: [], terminado: true };
      if (enlaces().length) listo = true;
      else if (i > 8 && sinResultados()) return { estado: 'ok', videos: [], terminado: true, motivo: 'sin resultados' };
      else await dormir(500);
    }
    if (!listo) return { estado: 'ok', videos: [], terminado: true, motivo: 'no cargaron videos' };
  }
  const st = window.__eftt || (window.__eftt = { vistos: new Set(), sinNuevos: 0, viejosSeguidos: 0 });

  const videos = [];
  while (Date.now() - inicio < maxMs) {
    if (document.hidden) return { estado: 'oculta', videos, terminado: false };
    if (captcha()) return { estado: 'captcha', videos, terminado: false };
    const antes = st.vistos.size;
    for (const a of enlaces()) {
      const m = (a.getAttribute('href') || '').match(/\/@([^/?#]+)\/(video|photo)\/(\d{10,})/);
      if (!m) continue;
      const [, cuenta, tipo, id] = m;
      if (st.vistos.has(id)) continue;
      st.vistos.add(id);
      const ts = fechaDeId(id);
      if (ts && ts < desdeMs) { st.viejosSeguidos++; continue; }
      if (ts && hastaMs && ts >= hastaMs) continue;
      st.viejosSeguidos = 0;

      // Tarjeta: en la búsqueda el texto está en un hermano del enlace; en hashtag y perfil, en el alt de la imagen.
      const tarjeta = a.closest('[data-e2e="search_video-item"], [data-e2e="challenge-item"], [data-e2e="user-post-item"]') || a.parentElement;
      const caja = (tarjeta && tarjeta.parentElement) || tarjeta;
      const q = sel => { const e = caja && caja.querySelector(`[data-e2e="${sel}"]`); return e ? e.innerText.trim() : ''; };
      const nombre = q('search-card-user-unique-id') || q('challenge-item-username');
      const img = a.querySelector('img');
      const texto = q('search-card-video-caption') || limpiarAlt(img && img.alt, nombre) || q('challenge-item-desc');
      const cifra = numero(q('video-views') || q('video-engagement'));
      const esBusqueda = !!(tarjeta && tarjeta.getAttribute('data-e2e') === 'search_video-item');
      videos.push({
        id, cuenta: '@' + decodeURIComponent(cuenta), nombre, tipo, ts, texto,
        meGusta: esBusqueda ? cifra : '',
        vistas: esBusqueda ? '' : cifra
      });
    }
    st.sinNuevos = st.vistos.size > antes ? 0 : st.sinNuevos + 1;

    if (st.vistos.size >= maxVideos) return { estado: 'ok', videos, terminado: true, motivo: 'tope de videos' };
    // El perfil va de lo más nuevo a lo más viejo (salvo fijados): varios viejos seguidos = fin del periodo.
    if (cronologico && st.viejosSeguidos >= 6) return { estado: 'ok', videos, terminado: true, motivo: 'llegó al inicio del periodo' };
    if (st.sinNuevos >= 6) return { estado: 'ok', videos, terminado: true, motivo: `sin más videos (${st.vistos.size} vistos)` };

    // TikTok carga más al llevar la última tarjeta a la vista (el desplazamiento de la ventana no basta).
    const l = enlaces();
    if (l.length) l[l.length - 1].scrollIntoView({ block: 'end' });
    window.scrollBy(0, 200);
    await dormir(2000 + Math.random() * 1500);
    if (st.sinNuevos) await dormir(800 * Math.min(st.sinNuevos, 4));
  }
  return { estado: 'ok', videos, terminado: false };
}
