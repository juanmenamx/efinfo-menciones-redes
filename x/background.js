import { getConfig, saveConfig, parseSheetId } from './lib/config.js';
import { revisarPerfilesSheet } from './lib/perfiles.js';
import { extraerPerfilX, extraerBasadaEnX } from './lib/x-perfil.js';
import {
  periodo, fechaLocal, horaLocal, urlBusquedaX, urlConsultaX, consultaCuentaX, coincidencias, nombreHoja,
  hashtagsDeTema, cuentasDeTema
} from './lib/text.js';
import {
  leerTemas, crearPlantillaTemas, sheetDelDia, asegurarHoja, leerColumna, agregarFilas,
  COLUMNAS, COL_LIGA, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS, COL_LIGA_DESCARTADAS,
  HOJA_RESUMEN
} from './lib/google.js';
import { filtrarRelevancia, probarIA } from './lib/ai.js';
import { revisarEnSistema } from './lib/efinfo.js';
import { extraerTramoX } from './lib/x-scraper.js';

const RED = 'X';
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
      const temas = await leerTemas(cfg.masterSheetId);
      return { ok: true, temas };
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

// ---------- búsqueda de un tema en X ----------

// Una fuente = una búsqueda en X (palabras clave y hashtags del tema, o from:cuenta).
async function buscarEnX(tabId, url, per, cfg) {
  const tab = await chrome.tabs.get(tabId);
  const { desde, hasta } = per;
  await chrome.tabs.update(tabId, { url });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(2000);

  const encontradas = new Map();
  let primero = true;
  let motivo = '';
  let ocultas = 0;
  for (let tramo = 0; tramo < 60 && !cancelar; tramo++) {
    const [{ result: r } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extraerTramoX,
      args: [{ desdeMs: desde.getTime(), hastaMs: hasta ? hasta.getTime() : null, maxPublicaciones: cfg.maxPorTema, maxMs: 20000, primero, idioma: cfg.idioma }]
    });
    primero = false;
    if (!r) { motivo = 'la página no respondió'; break; }
    if (r.estado === 'login') {
      throw new Error('No hay sesión de X en este Chrome. Inicia sesión en x.com y vuelve a correr la búsqueda.');
    }
    r.publicaciones.forEach(p => encontradas.set(p.id, p));
    if (r.estado === 'oculta') {
      ocultas++;
      if (ocultas === 1) await bitacora('  La ventana de búsqueda quedó oculta; la traigo al frente. No la minimices ni la tapes.', 'aviso');
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
      await dormir(1500);
      if (ocultas >= 10) { motivo = 'la ventana de búsqueda estuvo oculta'; break; }
      continue;
    }
    if (r.estado === 'limite') { motivo = 'X limitó las búsquedas (espera unos minutos)'; break; }
    if (r.terminado) { motivo = r.motivo || ''; break; }
  }
  return { publicaciones: [...encontradas.values()], motivo };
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
    if (['7d', '30d', 'rango'].includes(cfg.ventana) && cfg.maxPorTema <= 100) {
      await bitacora(`Tope de ${cfg.maxPorTema} publicaciones por tema: para periodos largos conviene subirlo en Opciones.`, 'aviso');
    }
    const diario = await sheetDelDia(RED, fechaLocal(ahora), cfg.driveFolderId, m => bitacora(m, 'aviso'), per.etiqueta);
    await estado({ hoja: diario.url });
    await bitacora('Sheet del día listo.');

    // La ventana debe quedar visible: X no carga más resultados si está minimizada o tapada.
    const ventana = await chrome.windows.create({ url: 'https://x.com/home', focused: true, state: 'normal', width: 1100, height: 900 });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);

    const corrida = horaLocal(ahora);
    let totalNuevas = 0;

    for (let i = 0; i < temas.length && !cancelar; i++) {
      const tema = temas[i];
      await bitacora(`[${tema.cliente}] ${tema.tema}: buscando…`);

      // Fuentes: la búsqueda del tema (palabras clave + hashtags) y una búsqueda from: por cada cuenta a vigilar
      const fuentes = [
        { nombre: 'búsqueda', url: urlBusquedaX(tema, per.desde, cfg.idioma, per.hasta) },
        ...cuentasDeTema(tema).map(c => ({ nombre: '@' + c, url: urlConsultaX(consultaCuentaX(c, per.desde, cfg.idioma, per.hasta)) }))
      ];
      const hashtags = hashtagsDeTema(tema);
      if (hashtags.length || fuentes.length > 1) {
        await bitacora(`  Fuentes: búsqueda${hashtags.length ? ` (con ${hashtags.map(h => '#' + h).join(', ')})` : ''}` +
          `${fuentes.length > 1 ? `, ${fuentes.slice(1).map(f => f.nombre).join(', ')}` : ''}.`);
      }
      const porId = new Map();
      const motivos = [];
      for (const fuente of fuentes) {
        if (cancelar) break;
        try {
          const r = await buscarEnX(tabId, fuente.url, per, cfg);
          for (const p of r.publicaciones) {
            const e = porId.get(p.id) || { ...p, fuentes: new Set() };
            e.fuentes.add(fuente.nombre);
            porId.set(p.id, e);
          }
          if (fuentes.length > 1) await bitacora(`  ${fuente.nombre}: ${r.publicaciones.length}${r.motivo ? ` (${r.motivo})` : ''}.`);
          if (r.motivo) motivos.push(fuentes.length > 1 ? `${fuente.nombre}: ${r.motivo}` : r.motivo);
          if (r.motivo && r.motivo.startsWith('X limitó')) break;
        } catch (e) {
          if (/sesión de X/.test(e.message)) throw e;
          motivos.push(`${fuente.nombre}: error ${e.message}`);
          await bitacora(`  ${fuente.nombre}: error ${e.message}`, 'error');
        }
        if (fuentes.length > 1) await dormir(3000 + Math.random() * 3000);
      }
      const publicaciones = [...porId.values()].map(p => ({ ...p, encontradaEn: [...p.fuentes].join(', ') }));
      const motivo = motivos.join('; ');
      await bitacora(`  ${publicaciones.length} publicaciones en el periodo${motivo && fuentes.length === 1 ? ` (${motivo})` : ''}.`);

      const veredictos = await filtrarRelevancia(cfg, tema, publicaciones, m => bitacora(m, 'aviso'));
      const capturada = horaLocal();
      const fila = (p, v) => [
        horaLocal(new Date(p.ts)), tema.tema, p.cuenta, p.nombre, p.texto, p.liga,
        coincidencias(`${p.texto} ${p.cuenta} ${p.nombre}`, [...tema.palabras, ...hashtagsDeTema(tema)]).join(', ') || '(en enlace o imagen)',
        p.respuestas, p.reposts, p.meGusta, p.vistas,
        v.relevante === true ? 'Relevante' : 'Sin revisar', v.motivo, capturada
      ];

      const relevantes = [];
      const descartadas = [];
      for (const p of publicaciones) {
        const v = veredictos.get(p.id) || { relevante: null, motivo: '' };
        const f = fila(p, v);
        f.encontradaEn = p.encontradaEn;
        (v.relevante === false ? descartadas : relevantes).push(f);
      }
      // las descartadas se marcan como tales (sin revisión en el sistema)
      descartadas.forEach(f => { f[11] = 'Descartada'; f.push('', '', f.encontradaEn); });

      const hojaCliente = nombreHoja(tema.cliente);
      await asegurarHoja(diario, hojaCliente, COLUMNAS);
      const yaEnHoja = await leerColumna(diario.id, hojaCliente, COL_LIGA);
      const nuevas = relevantes.filter(f => !yaEnHoja.has(f[5]));
      // Revisar en el sistema EFINFO cuáles ya están como nota o en caché
      const enSistema = await revisarEnSistema(cfg, nuevas.map(f => f[5]), tema.temasEfinfo, m => bitacora(m, 'aviso'));
      let yaEnSistema = 0;
      for (const f of nuevas) {
        const r = enSistema.get(f[5]) || { estado: 'Sin revisar', detalle: '' };
        if (r.estado === 'Sí' || r.estado === 'Probable') yaEnSistema++;
        f.push(r.estado, r.detalle, f.encontradaEn);
      }
      await agregarFilas(diario.id, hojaCliente, nuevas);
      totalNuevas += nuevas.length;

      if (descartadas.length) {
        await asegurarHoja(diario, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS);
        const yaDesc = await leerColumna(diario.id, HOJA_DESCARTADAS, COL_LIGA_DESCARTADAS);
        await agregarFilas(diario.id, HOJA_DESCARTADAS,
          descartadas.filter(f => !yaDesc.has(f[5])).map(f => [tema.cliente, ...f]));
      }

      await agregarFilas(diario.id, HOJA_RESUMEN, [[
        corrida, tema.cliente, tema.tema, publicaciones.length, relevantes.length, descartadas.length,
        nuevas.length, motivo, yaEnSistema
      ]]);
      await bitacora(`  ${relevantes.length} relevantes, ${descartadas.length} descartadas, ${nuevas.length} nuevas en el Sheet ` +
        `(${yaEnSistema} ya en el sistema, ${nuevas.length - yaEnSistema} por revisar).`);
      await estado({ avance: { hechos: i + 1, total: temas.length } });

      if (motivo.startsWith('X limitó')) {
        await bitacora('Pausa de 2 minutos por límite de X…', 'aviso');
        await dormir(120000);
      } else if (i < temas.length - 1) {
        await dormir(3000 + Math.random() * 4000);
      }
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

// Si el navegador se reinicia a media corrida, no dejar el estado "corriendo".
const URL_INICIO = 'https://x.com/home';
const PAUSA_PERFIL = 3000;

async function visitarPerfil(tabId, cuenta) {
  await chrome.tabs.update(tabId, { url: `https://x.com/${encodeURIComponent(cuenta)}` });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(1500);
  const [{ result: p } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: extraerPerfilX });
  if (!p || p.error) return p || { error: 'la página no respondió' };
  // "Acerca de esta cuenta": país donde está basada (si X lo muestra)
  await chrome.tabs.update(tabId, { url: `https://x.com/${encodeURIComponent(cuenta)}/about` });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(1200);
  const [{ result: a } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: extraerBasadaEnX });
  return { ...p, basadaEn: (a && a.basadaEn) || '' };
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
