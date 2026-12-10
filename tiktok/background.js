import { getConfig, saveConfig, parseSheetId } from './lib/config.js';
import { revisarPerfilesSheet } from './lib/perfiles.js';
import { extraerPerfilTT } from './lib/tt-perfil.js';
import {
  periodo, fechaLocal, horaLocal, coincidencias, nombreHoja, normalizar,
  urlBusquedaTT, urlHashtagTT, urlCuentaTT, urlVideoTT,
  hashtagsDeTema, cuentasDeTema, busquedasDeTema, pareceIdioma
} from './lib/text.js';
import {
  leerTemas, crearPlantillaTemas, sheetDelDia, asegurarHoja, leerColumna, agregarFilas,
  COLUMNAS, COL_LIGA, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS, COL_LIGA_DESCARTADAS,
  HOJA_RESUMEN
} from './lib/google.js';
import { filtrarRelevancia, probarIA } from './lib/ai.js';
import { revisarEnSistema } from './lib/efinfo.js';
import { recolectarVideosTT } from './lib/tt-scraper.js';

const RED = 'TikTok';
let corriendo = false;
let cancelar = false;

const dormir = ms => new Promise(r => setTimeout(r, ms));

// ---------- estado visible en el popup ----------

async function estado(parche) {
  const { runState = {} } = await chrome.storage.local.get('runState');
  await chrome.storage.local.set({ runState: { ...runState, ...parche } });
}

async function bitacora(msg, nivel = 'info') {
  const { runState = {} } = await chrome.storage.local.get('runState');
  const log = [...(runState.log || []), { t: horaLocal().slice(11), msg, nivel }].slice(-300);
  await chrome.storage.local.set({ runState: { ...runState, log } });
}

// ---------- mensajes del popup y de opciones ----------

chrome.runtime.onMessage.addListener((msg, _sender, responder) => {
  const tareas = {
    iniciar: async () => {
      if (corriendo) return { ok: false, error: 'Ya hay una búsqueda en curso.' };
      correr();
      return { ok: true };
    },
    detener: async () => {
      if (corriendo) {
        cancelar = true;
        await bitacora('Deteniendo… se guarda lo que ya se leyó.', 'aviso');
      } else {
        // La extensión se reinició a media corrida: no hay nada corriendo, solo quedó el estado.
        await bitacora('No había una búsqueda activa (la extensión se reinició). Listo para correr de nuevo.', 'aviso');
        await estado({ corriendo: false, fin: Date.now() });
      }
      return { ok: true };
    },
    revisarPerfiles: async () => {
      if (corriendo) return { ok: false, error: 'Ya hay una búsqueda o revisión en curso.' };
      correrPerfiles(msg.sheet);
      return { ok: true };
    },
    probarTemas: async () => {
      const cfg = await getConfig();
      if (!cfg.masterSheetId) throw new Error('Primero indica el Sheet de temas.');
      return { ok: true, temas: await leerTemas(cfg.masterSheetId) };
    },
    crearPlantilla: async () => {
      const r = await crearPlantillaTemas();
      await saveConfig({ masterSheetId: r.id });
      return { ok: true, ...r };
    },
    probarIA: async () => {
      const cfg = await getConfig();
      if (cfg.aiProvider === 'none') throw new Error('Elige un proveedor de IA.');
      if (!cfg.aiKey) throw new Error('Falta la clave de API.');
      return { ok: true, resultado: await probarIA(cfg) };
    }
  };
  const tarea = tareas[msg && msg.tipo];
  if (!tarea) return false;
  tarea().then(responder).catch(e => responder({ ok: false, error: e.message }));
  return true;
});

// ---------- utilidades de pestañas ----------

function esperarCarga(tabId, maxMs = 30000) {
  return new Promise(resolve => {
    let listo = false;
    const fin = () => {
      if (listo) return;
      listo = true;
      chrome.tabs.onUpdated.removeListener(oyente);
      clearTimeout(reloj);
      resolve();
    };
    const oyente = (id, info) => { if (id === tabId && info.status === 'complete') fin(); };
    const reloj = setTimeout(fin, maxMs);
    chrome.tabs.onUpdated.addListener(oyente);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete') fin(); }).catch(fin);
  });
}

async function ejecutar(tabId, func, args) {
  const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func, args: [args] });
  return result;
}

class ErrorSesion extends Error {}

// ---------- una fuente: búsqueda, hashtag o cuenta ----------

async function recolectarFuente(tabId, fuente, per, cfg) {
  await chrome.tabs.update(tabId, { url: fuente.url });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(3000);

  const tab = await chrome.tabs.get(tabId);
  const videos = new Map();
  let primero = true;
  let motivo = '';
  let ocultas = 0;
  for (let tramo = 0; tramo < 40 && !cancelar; tramo++) {
    const r = await ejecutar(tabId, recolectarVideosTT, {
      desdeMs: per.desde.getTime(),
      hastaMs: per.hasta ? per.hasta.getTime() : null,
      maxVideos: cfg.maxPorTema,
      maxMs: 20000,
      primero,
      cronologico: fuente.tipo === 'cuenta'
    });
    primero = false;
    if (!r) { motivo = 'la página no respondió'; break; }
    r.videos.forEach(v => videos.set(v.id, v));
    if (r.estado === 'captcha') {
      motivo = 'TikTok pidió verificación (captcha)';
      await bitacora('  TikTok pidió una verificación. Resuélvela en la ventana de búsqueda; espero 1 minuto…', 'aviso');
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
      await dormir(60000);
      continue;
    }
    if (r.estado === 'oculta') {
      ocultas++;
      if (ocultas === 1) await bitacora('  La ventana de búsqueda quedó oculta; la traigo al frente. No la minimices ni la tapes.', 'aviso');
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
      await dormir(1500);
      if (ocultas >= 10) { motivo = 'la ventana de búsqueda estuvo oculta'; break; }
      continue;
    }
    if (r.terminado) { motivo = r.motivo || motivo; break; }
  }
  return { videos: [...videos.values()], motivo };
}

// ---------- corrida completa ----------

async function correr() {
  corriendo = true;
  cancelar = false;
  await chrome.storage.local.set({
    runState: { corriendo: true, inicio: Date.now(), log: [], hoja: null, avance: { hechos: 0, total: 0 } }
  });
  const despierto = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let ventanaId = null;

  try {
    const cfg = await getConfig();
    if (!cfg.masterSheetId) throw new Error('Configura el Google Sheet de temas en Opciones.');

    await bitacora('Leyendo temas del Sheet maestro…');
    const temas = await leerTemas(cfg.masterSheetId);
    if (!temas.length) throw new Error('No hay temas activos en el Sheet maestro.');
    await bitacora(`${temas.length} temas activos de ${new Set(temas.map(t => t.cliente)).size} clientes.`);
    await estado({ avance: { hechos: 0, total: temas.length } });

    const ahora = new Date();
    const per = periodo(cfg, ahora);
    await bitacora(`Periodo: ${per.etiqueta || (cfg.ventana === '24h' ? 'últimas 24 horas' : 'hoy')}.`);
    const diario = await sheetDelDia(RED, fechaLocal(ahora), cfg.driveFolderId, m => bitacora(m, 'aviso'), per.etiqueta);
    await estado({ hoja: diario.url });
    await bitacora('Sheet del día listo.');

    // La ventana debe quedar visible: TikTok no carga más videos si está oculta.
    const ventana = await chrome.windows.create({
      url: 'https://www.tiktok.com/', focused: true, state: 'normal', width: 1100, height: 900
    });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);

    const corrida = horaLocal(ahora);
    let totalNuevas = 0;

    for (let i = 0; i < temas.length && !cancelar; i++) {
      const tema = temas[i];
      const fuentes = [
        ...busquedasDeTema(tema).map(q => ({ tipo: 'búsqueda', nombre: q, url: urlBusquedaTT(q) })),
        ...hashtagsDeTema(tema).map(h => ({ tipo: 'hashtag', nombre: '#' + h, url: urlHashtagTT(h) })),
        ...cuentasDeTema(tema).map(c => ({ tipo: 'cuenta', nombre: '@' + c, url: urlCuentaTT(c) }))
      ];
      await bitacora(`[${tema.cliente}] ${tema.tema}: ${fuentes.length} fuentes (${fuentes.map(f => f.nombre).join(', ')}).`);

      // 1) Juntar videos de todas las fuentes del tema
      const encontrados = new Map(); // id -> video con fuentes:Set
      const notas = [];
      for (const fuente of fuentes) {
        if (cancelar) break;
        try {
          const { videos, motivo } = await recolectarFuente(tabId, fuente, per, cfg);
          for (const v of videos) {
            const e = encontrados.get(v.id) || { ...v, fuentes: new Set() };
            // Si una fuente trajo el texto o la cifra y otra no, quedarse con lo más completo
            if (!e.texto && v.texto) e.texto = v.texto;
            if (!e.nombre && v.nombre) e.nombre = v.nombre;
            if (e.meGusta === '' && v.meGusta !== '') e.meGusta = v.meGusta;
            if (e.vistas === '' && v.vistas !== '') e.vistas = v.vistas;
            e.fuentes.add(fuente.nombre);
            encontrados.set(v.id, e);
          }
          await bitacora(`  ${fuente.nombre}: ${videos.length} del periodo${motivo ? ` (${motivo})` : ''}.`);
          if (motivo && !/sin más|inicio del periodo|tope/.test(motivo)) notas.push(`${fuente.nombre}: ${motivo}`);
        } catch (e) {
          await bitacora(`  ${fuente.nombre}: error ${e.message}`, 'error');
          notas.push(`${fuente.nombre}: error`);
        }
        await dormir(3000 + Math.random() * 3000);
      }

      // 2) Quitar los que ya están en la hoja del cliente
      const hojaCliente = nombreHoja(tema.cliente);
      await asegurarHoja(diario, hojaCliente, COLUMNAS);
      const yaEnHoja = await leerColumna(diario.id, hojaCliente, COL_LIGA);
      const pendientes = [...encontrados.values()]
        .map(v => ({ ...v, liga: urlVideoTT(v.cuenta, v.id, v.tipo) }))
        .filter(v => !yaEnHoja.has(v.liga));

      // 3) Filtros locales: idioma y palabras excluidas
      const excluir = tema.excluir.map(normalizar);
      let otroIdioma = 0;
      let excluidas = 0;
      const publicaciones = [];
      for (const v of pendientes) {
        if (!pareceIdioma(v.texto, cfg.idioma)) { otroIdioma++; continue; }
        const t = normalizar(v.texto);
        if (excluir.some(x => x && t.includes(x))) { excluidas++; continue; }
        publicaciones.push({ ...v, id: v.liga, encontradaEn: [...v.fuentes].join(', ') });
      }
      await bitacora(`  ${encontrados.size} videos del periodo, ${pendientes.length} nuevos para el Sheet, ` +
        `${otroIdioma} en otro idioma, ${excluidas} con palabras excluidas.`);

      // 4) IA y escritura
      const veredictos = await filtrarRelevancia(cfg, tema, publicaciones, m => bitacora(m, 'aviso'));
      const capturada = horaLocal();
      const fila = (p, v) => [
        horaLocal(new Date(p.ts)), tema.tema, p.cuenta, p.nombre, p.texto, p.liga, p.encontradaEn,
        coincidencias(`${p.texto} ${p.cuenta} ${p.nombre}`, [...tema.palabras, ...hashtagsDeTema(tema)]).join(', ') || '(en el video)',
        p.vistas, p.meGusta,
        v.relevante === true ? 'Relevante' : v.relevante === false ? 'Descartada' : 'Sin revisar', v.motivo, capturada
      ];
      const relevantes = [];
      const descartadas = [];
      for (const p of publicaciones) {
        const v = veredictos.get(p.id) || { relevante: null, motivo: '' };
        (v.relevante === false ? descartadas : relevantes).push(fila(p, v));
      }
      // Revisar en el sistema EFINFO cuáles ya están como nota o en caché
      const enSistema = await revisarEnSistema(cfg, relevantes.map(f => f[5]), tema.temasEfinfo, m => bitacora(m, 'aviso'));
      let yaEnSistema = 0;
      for (const f of relevantes) {
        const r = enSistema.get(f[5]) || { estado: 'Sin revisar', detalle: '' };
        if (r.estado === 'Sí' || r.estado === 'Probable') yaEnSistema++;
        f.push(r.estado, r.detalle);
      }
      await agregarFilas(diario.id, hojaCliente, relevantes);
      totalNuevas += relevantes.length;
      if (descartadas.length) {
        await asegurarHoja(diario, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS);
        const yaDesc = await leerColumna(diario.id, HOJA_DESCARTADAS, COL_LIGA_DESCARTADAS);
        await agregarFilas(diario.id, HOJA_DESCARTADAS,
          descartadas.filter(f => !yaDesc.has(f[5])).map(f => [tema.cliente, ...f]));
      }
      await agregarFilas(diario.id, HOJA_RESUMEN, [[
        corrida, tema.cliente, tema.tema, encontrados.size, relevantes.length, descartadas.length,
        relevantes.length, notas.join('; '), yaEnSistema
      ]]);
      await bitacora(`  ${relevantes.length} relevantes nuevas (${yaEnSistema} ya en el sistema, ` +
        `${relevantes.length - yaEnSistema} por revisar), ${descartadas.length} descartadas.`);
      await estado({ avance: { hechos: i + 1, total: temas.length } });
      if (i < temas.length - 1) await dormir(5000 + Math.random() * 5000);
    }

    await bitacora(cancelar
      ? `Detenido. ${totalNuevas} menciones nuevas guardadas.`
      : `Listo. ${totalNuevas} menciones nuevas guardadas.`, 'ok');
  } catch (e) {
    await bitacora(e.message, 'error');
  } finally {
    clearInterval(despierto);
    if (ventanaId !== null) chrome.windows.remove(ventanaId).catch(() => {});
    corriendo = false;
    await estado({ corriendo: false, fin: Date.now() });
  }
}

const URL_INICIO = 'https://www.tiktok.com/';
const PAUSA_PERFIL = 3000;

async function visitarPerfil(tabId, cuenta) {
  await chrome.tabs.update(tabId, { url: `https://www.tiktok.com/@${encodeURIComponent(cuenta)}` });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(2000);
  const [{ result: p } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: extraerPerfilTT });
  return p || { error: 'la página no respondió' };
}

// ---------- Revisar perfiles (botón aparte) ----------

async function correrPerfiles(sheetUrl) {
  corriendo = true;
  cancelar = false;
  const { runState: previo = {} } = await chrome.storage.local.get('runState');
  await chrome.storage.local.set({
    runState: { corriendo: true, inicio: Date.now(), log: [], hoja: previo.hoja || null, avance: { hechos: 0, total: 0 } }
  });
  const despierto = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let ventanaId = null;
  try {
    const cfg = await getConfig();
    const sheetId = parseSheetId(sheetUrl || previo.hoja || '');
    if (!sheetId) throw new Error('No hay Sheet que revisar: corre primero una búsqueda o pega la liga del Sheet.');
    await estado({ hoja: `https://docs.google.com/spreadsheets/d/${sheetId}/edit` });
    await bitacora('Revisando perfiles de las menciones que no están en el sistema…');
    const ventana = await chrome.windows.create({ url: URL_INICIO, focused: true, state: 'normal', width: 1100, height: 900 });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);
    const r = await revisarPerfilesSheet({
      cfg, red: RED, sheetId,
      visitar: cuenta => visitarPerfil(tabId, cuenta),
      pausaMs: PAUSA_PERFIL,
      bitacora,
      avance: (hechos, total) => estado({ avance: { hechos, total } }),
      cancelado: () => cancelar
    });
    await bitacora(`${cancelar ? 'Detenido' : 'Listo'}. ${r.revisadas} menciones revisadas; ${r.candidatas} candidatas a subir ` +
      '(de México y con más de 1,000 seguidores), marcadas en amarillo.', 'ok');
  } catch (e) {
    await bitacora(e.message, 'error');
  } finally {
    clearInterval(despierto);
    if (ventanaId !== null) chrome.windows.remove(ventanaId).catch(() => {});
    corriendo = false;
    await estado({ corriendo: false, fin: Date.now() });
  }
}

chrome.runtime.onStartup.addListener(() => estado({ corriendo: false }));
chrome.runtime.onInstalled.addListener(() => estado({ corriendo: false }));
