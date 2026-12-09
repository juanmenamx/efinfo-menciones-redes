// Se inyecta en la pestaña de búsqueda de X con chrome.scripting.executeScript.
// Debe ser autocontenida (no puede usar imports ni variables de fuera).
// Trabaja por tramos de ~20 s para que el service worker no se duerma; el
// estado (publicaciones ya vistas) se queda en la página entre tramos.

export async function extraerTramoX({ desdeMs, hastaMs = null, maxPublicaciones, maxMs, primero, idioma = 'es' }) {
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const inicio = Date.now();

  const enLogin = () =>
    location.pathname.startsWith('/i/flow/login') ||
    location.pathname === '/login' ||
    (!!document.querySelector('[data-testid="loginButton"]') &&
      !document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]'));

  const limiteDeX = () =>
    [...document.querySelectorAll('[role="button"], button')].some(b =>
      /^(retry|reintentar|volver a intentar)$/i.test((b.textContent || '').trim()));

  if (primero) {
    window.__efx = { vistas: new Set(), sinNuevas: 0, viejas: 0, total: 0 };
    let listo = false;
    for (let i = 0; i < 40 && !listo; i++) {
      if (enLogin()) return { estado: 'login', publicaciones: [], terminado: true };
      if (document.querySelector('article[data-testid="tweet"]')) listo = true;
      else if (document.querySelector('[data-testid="emptyState"]'))
        return { estado: 'ok', publicaciones: [], terminado: true, motivo: 'sin resultados' };
      else if (limiteDeX()) return { estado: 'limite', publicaciones: [], terminado: true };
      else await dormir(500);
    }
    if (!listo) return { estado: 'ok', publicaciones: [], terminado: true, motivo: 'no cargaron resultados' };
  }

  const st = window.__efx || (window.__efx = { vistas: new Set(), sinNuevas: 0, viejas: 0, total: 0 });

  const numero = el => {
    if (!el) return '';
    const texto = el.getAttribute('aria-label') || el.textContent || '';
    const m = texto.match(/\d[\d.,\s]*/);
    if (!m) return 0;
    const n = parseInt(m[0].replace(/[^\d]/g, ''), 10);
    return Number.isNaN(n) ? '' : n;
  };

  const publicaciones = [];
  while (Date.now() - inicio < maxMs) {
    // X no carga más resultados en una pestaña oculta (ventana minimizada o tapada).
    if (document.hidden) return { estado: 'oculta', publicaciones, terminado: false };
    const vistasAntes = st.vistas.size;
    let nuevas = 0;
    let viejasEnVista = 0;
    let posterioresEnVista = 0; // más nuevas que el fin del rango: se saltan pero cuentan como avance

    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      const tiempo = art.querySelector('time');
      if (!tiempo) continue; // anuncios no traen fecha
      const enlace = tiempo.closest('a');
      const liga = enlace ? enlace.href.split('?')[0].replace('twitter.com', 'x.com') : '';
      if (!liga || st.vistas.has(liga)) continue;
      st.vistas.add(liga);
      if (art.querySelector('[data-testid="placementTracking"]')) continue; // promocionado

      const ts = Date.parse(tiempo.getAttribute('datetime'));
      if (ts < desdeMs) { viejasEnVista++; continue; }
      if (hastaMs && ts >= hastaMs) { posterioresEnVista++; continue; }

      let nombre = '';
      let cuenta = '';
      const bloque = art.querySelector('[data-testid="User-Name"]');
      if (bloque) {
        const partes = [...bloque.querySelectorAll('span')].map(s => s.textContent.trim()).filter(Boolean);
        cuenta = partes.find(s => s.startsWith('@')) || '';
        nombre = partes.find(s => !s.startsWith('@') && s !== '·') || '';
      }
      if (!cuenta) {
        const m = liga.match(/x\.com\/([^/]+)\/status/);
        if (m) cuenta = '@' + m[1];
      }
      const textoEl = art.querySelector('[data-testid="tweetText"]');
      // X marca el idioma detectado en lang=".."; 'und', 'qme', 'qht', 'zxx' = solo emojis/ligas/hashtags.
      const lang = textoEl ? (textoEl.getAttribute('lang') || '') : '';
      if (idioma && idioma !== 'todos' && lang && lang !== idioma && !['und', 'qme', 'qht', 'qam', 'zxx'].includes(lang)) continue;

      publicaciones.push({
        id: liga,
        liga,
        ts,
        cuenta,
        nombre,
        texto: textoEl ? (textoEl.innerText || textoEl.textContent || '').trim() : '',
        idioma: lang,
        respuestas: numero(art.querySelector('[data-testid="reply"]')),
        reposts: numero(art.querySelector('[data-testid="retweet"], [data-testid="unretweet"]')),
        meGusta: numero(art.querySelector('[data-testid="like"], [data-testid="unlike"]')),
        vistas: numero(art.querySelector('a[href$="/analytics"]'))
      });
      nuevas++;
    }

    st.total += nuevas;
    // Hubo avance si apareció cualquier publicación nueva en pantalla (aunque se haya filtrado).
    const avance = st.vistas.size > vistasAntes;
    st.sinNuevas = avance ? 0 : st.sinNuevas + 1;
    st.viejas = viejasEnVista && !nuevas ? st.viejas + 1 : (nuevas ? 0 : st.viejas);

    if (st.total >= maxPublicaciones)
      return { estado: 'ok', publicaciones, terminado: true, motivo: 'tope de publicaciones' };
    if (st.viejas >= 2)
      return { estado: 'ok', publicaciones, terminado: true, motivo: 'llegó al inicio del periodo' };
    if (st.sinNuevas >= 8)
      return {
        estado: limiteDeX() ? 'limite' : 'ok', publicaciones, terminado: true,
        motivo: `sin más resultados (${st.vistas.size} vistas)`
      };

    // Bajar hasta la última publicación para que X cargue el siguiente bloque.
    const arts = document.querySelectorAll('article[data-testid="tweet"]');
    if (arts.length) arts[arts.length - 1].scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.5));
    await dormir(1500 + Math.random() * 1500); // ritmo humano
    // Si no hubo avance, dar más tiempo a que termine de cargar (círculo de carga).
    if (!avance) {
      for (let i = 0; i < 6 && document.querySelector('[role="progressbar"]'); i++) await dormir(700);
      await dormir(1000 * Math.min(st.sinNuevas, 4));
    }
  }
  return { estado: 'ok', publicaciones, terminado: false };
}
