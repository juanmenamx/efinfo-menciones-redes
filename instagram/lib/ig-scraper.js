// Funciones que se inyectan en la pestaña de Instagram con chrome.scripting.executeScript.
// Deben ser autocontenidas (sin imports ni variables de fuera).

// 1) Junta los códigos de publicación de una cuadrícula (búsqueda, hashtag o perfil).
//    Trabaja por tramos de ~20 s; el estado se queda en la página entre tramos.
export async function recolectarCodigosIG({ desdeMs, hastaMs = null, maxCodigos, maxMs, primero, cronologico }) {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const inicio = Date.now();
  const ALF = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const fechaDeCodigo = codigo => {
    try {
      let id = 0n;
      for (const c of codigo) {
        const v = ALF.indexOf(c);
        if (v < 0) return null;
        id = id * 64n + BigInt(v);
      }
      return Number((id >> 23n) + 1314220021721n);
    } catch (e) {
      return null;
    }
  };
  const enLogin = () =>
    location.pathname.startsWith('/accounts/login') || location.pathname.startsWith('/challenge') ||
    !!document.querySelector('input[name="username"]');
  const noDisponible = () =>
    /esta página no está disponible|sorry, this page isn't available|no se encontraron resultados|no results found/i
      .test((document.body && document.body.innerText) || '');
  const enlaces = () => document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]');

  if (primero) {
    window.__efig = { vistos: new Set(), sinNuevos: 0, viejosSeguidos: 0 };
    let listo = false;
    for (let i = 0; i < 30 && !listo; i++) {
      if (enLogin()) return { estado: 'login', codigos: [], terminado: true };
      if (enlaces().length) listo = true;
      else if (i > 6 && noDisponible()) return { estado: 'ok', codigos: [], terminado: true, motivo: 'sin resultados' };
      else await dormir(500);
    }
    if (!listo) return { estado: 'ok', codigos: [], terminado: true, motivo: 'no cargaron publicaciones' };
  }
  const st = window.__efig || (window.__efig = { vistos: new Set(), sinNuevos: 0, viejosSeguidos: 0 });

  const codigos = [];
  while (Date.now() - inicio < maxMs) {
    if (document.hidden) return { estado: 'oculta', codigos, terminado: false };
    const antes = st.vistos.size;
    for (const a of enlaces()) {
      const m = (a.getAttribute('href') || '').match(/\/(p|reel|tv)\/([A-Za-z0-9_-]{5,})/);
      if (!m) continue;
      const [, tipo, codigo] = m;
      if (st.vistos.has(codigo)) continue;
      st.vistos.add(codigo);
      const ts = fechaDeCodigo(codigo);
      if (ts && ts < desdeMs) { st.viejosSeguidos++; continue; }
      if (ts && hastaMs && ts >= hastaMs) continue;
      st.viejosSeguidos = 0;
      codigos.push({ codigo, tipo: tipo === 'tv' ? 'p' : tipo, ts });
    }
    st.sinNuevos = st.vistos.size > antes ? 0 : st.sinNuevos + 1;

    if (st.vistos.size >= maxCodigos) return { estado: 'ok', codigos, terminado: true, motivo: 'tope de publicaciones' };
    // En un perfil las publicaciones van de la más nueva a la más vieja (salvo las fijadas):
    // varias viejas seguidas significa que ya pasamos el inicio del periodo.
    if (cronologico && st.viejosSeguidos >= 6) return { estado: 'ok', codigos, terminado: true, motivo: 'llegó al inicio del periodo' };
    if (st.sinNuevos >= 6) return { estado: 'ok', codigos, terminado: true, motivo: `sin más publicaciones (${st.vistos.size} vistas)` };

    window.scrollBy(0, Math.round(window.innerHeight * 0.9));
    await dormir(1800 + Math.random() * 1700);
    if (st.sinNuevos) await dormir(800 * Math.min(st.sinNuevos, 4));
  }
  return { estado: 'ok', codigos, terminado: false };
}

// 2) Lee los datos de varias publicaciones pidiendo su página con la sesión del usuario.
//    Usa las etiquetas og: (autor, texto, me gusta, comentarios), que Instagram mantiene estables.
export async function leerPublicacionesIG({ items, pausaMs = 1500 }) {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const numero = s => {
    if (!s) return '';
    const t = s.trim().toLowerCase();
    const m = t.match(/([\d.,]+)\s*(k|m|mil|mill)?/);
    if (!m) return '';
    let n = m[1];
    if (m[2]) {
      n = parseFloat(n.replace(',', '.'));
      return Math.round(n * (m[2] === 'k' || m[2] === 'mil' ? 1e3 : 1e6));
    }
    return parseInt(n.replace(/[.,\s]/g, ''), 10);
  };
  const salida = [];
  for (const it of items) {
    try {
      const res = await fetch(`/${it.tipo}/${it.codigo}/`, { credentials: 'include' });
      if (res.status === 429) return { estado: 'limite', publicaciones: salida };
      if (/\/accounts\/login|\/challenge/.test(res.url)) return { estado: 'login', publicaciones: salida };
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const meta = p => (doc.querySelector(`meta[property="${p}"]`) || {}).content || '';
      const desc = meta('og:description');
      const titulo = meta('og:title');
      const ogUrl = meta('og:url');
      if (!desc && !titulo) {
        salida.push({ ...it, ok: false, error: 'sin datos (publicación privada o eliminada)' });
      } else {
        // og:url = https://www.instagram.com/<cuenta>/reel/<codigo>/
        let cuenta = '';
        const mu = ogUrl.match(/instagram\.com\/([^/]+)\/(?:p|reel|tv)\//);
        if (mu) cuenta = mu[1];
        // og:description = '6,510 likes, 242 comments - cuenta el June 1, 2026: "texto". '
        const md = desc.match(/^\s*([\d.,]+\s*(?:k|m|mil|mill)?)\s[^,]*,\s*([\d.,]+\s*(?:k|m|mil|mill)?)\s[^-]*-\s*([A-Za-z0-9._]+)/i);
        if (!cuenta && md) cuenta = md[3];
        const dentroDeComillas = s => {
          const i = s.indexOf(': "');
          const j = s.lastIndexOf('"');
          return i >= 0 && j > i + 2 ? s.slice(i + 3, j) : '';
        };
        const texto = [dentroDeComillas(titulo), dentroDeComillas(desc)].sort((a, b) => b.length - a.length)[0] || '';
        const nombre = (titulo.match(/^(.*?)\s+(?:en|on)\s+Instagram/i) || [])[1] || '';
        salida.push({
          ...it,
          ok: true,
          cuenta: cuenta ? '@' + cuenta : '',
          nombre,
          texto: texto.trim(),
          meGusta: md ? numero(md[1]) : '',
          comentarios: md ? numero(md[2]) : ''
        });
      }
    } catch (e) {
      salida.push({ ...it, ok: false, error: e.message });
    }
    await dormir(pausaMs + Math.random() * pausaMs);
  }
  return { estado: 'ok', publicaciones: salida };
}
