// "Revisar perfiles": para cada mención del Sheet que NO está en el sistema EFINFO, visita el perfil
// de la cuenta (una sola vez, con caché), obtiene seguidores, ubicación y bio, y la IA decide si la
// cuenta es de México. Escribe las columnas de perfil y marca "Candidata a subir".
//
// Es igual para las tres redes; cada extensión pasa su propia función `visitar(cuenta)`.

import { normalizar } from './text.js';
import {
  titulosDeHojas, leerHoja, escribirCeldas, asegurarColorCandidata, letraColumna, HOJA_RESUMEN, HOJA_DESCARTADAS,
  COLUMNAS_PERFIL
} from './google.js';
import { clasificarPaisPerfiles } from './ai.js';

const REVISAR_SI = new Set(['No', 'No confirmado']);
const DIAS_CACHE = 30;
const UMBRAL = 1000;

const dormir = ms => new Promise(r => setTimeout(r, ms));

async function leerCache(red, cuenta) {
  const clave = `perfil_${red}_${normalizar(cuenta)}`;
  const v = (await chrome.storage.local.get(clave))[clave];
  return v && Date.now() - v.cuando < DIAS_CACHE * 864e5 ? v : null;
}

async function guardarCache(red, cuenta, datos) {
  await chrome.storage.local.set({ [`perfil_${red}_${normalizar(cuenta)}`]: { ...datos, cuando: Date.now() } });
}

// Si el perfil declara explícitamente el país ("cuenta basada en"), no hace falta la IA.
function paisDeclarado(p) {
  const t = normalizar(p.basadaEn || '');
  if (!t) return null;
  if (/mexico|^mx$|region: mx/.test(t)) return { mexico: 'Sí', motivo: `Cuenta basada en ${p.basadaEn}` };
  return { mexico: 'No', motivo: `Cuenta basada en ${p.basadaEn}` };
}

export async function revisarPerfilesSheet({ cfg, red, sheetId, visitar, pausaMs = 4000, bitacora, avance, cancelado }) {
  const { hojas } = await titulosDeHojas(sheetId);
  const candidatasHojas = hojas.filter(h => h !== HOJA_RESUMEN && h !== HOJA_DESCARTADAS);

  // 1) Juntar las filas por revisar de todas las hojas de cliente
  const trabajo = []; // { hoja, fila (1-based), cuenta, texto, cols }
  const encabezados = new Map();
  for (const hoja of candidatasHojas) {
    const valores = await leerHoja(sheetId, hoja);
    if (!valores.length) continue;
    const enc = [...valores[0]];
    const iSistema = enc.indexOf('En el sistema');
    const iCuenta = enc.indexOf('Cuenta');
    if (iSistema < 0 || iCuenta < 0) continue; // no es hoja de cliente
    // Columnas de perfil: usar las que existan; las que falten se agregan al final del encabezado
    const cols = {};
    let agregado = false;
    for (const c of COLUMNAS_PERFIL) {
      let i = enc.indexOf(c);
      if (i < 0) { enc.push(c); i = enc.length - 1; agregado = true; }
      cols[c] = i;
    }
    if (agregado) await escribirCeldas(sheetId, [{ range: `'${hoja.replace(/'/g, "''")}'!A1`, values: [enc] }]);
    encabezados.set(hoja, { cols, total: enc.length });
    const iTexto = enc.indexOf('Texto');
    valores.slice(1).forEach((f, k) => {
      const estado = (f[iSistema] || '').trim();
      // Las que fallaron antes ("No se pudo leer el perfil") se vuelven a intentar.
      const fallo = /^No se pudo leer el perfil/.test((f[cols['Motivo país']] || '').trim());
      const yaRevisada = !fallo && (f[cols['¿México?']] || '').trim();
      const cuenta = (f[iCuenta] || '').trim().replace(/^@/, '');
      if (REVISAR_SI.has(estado) && !yaRevisada && cuenta) {
        trabajo.push({ hoja, fila: k + 2, cuenta, texto: iTexto >= 0 ? (f[iTexto] || '') : '', cols });
      }
    });
  }
  const cuentas = [...new Set(trabajo.map(t => t.cuenta))];
  await bitacora(`${trabajo.length} menciones que no están en el sistema, de ${cuentas.length} cuentas distintas.`);
  if (!cuentas.length) return { revisadas: 0, candidatas: 0 };

  // 2) Visitar cada perfil (caché de 30 días)
  const perfiles = new Map();
  let visitados = 0;
  let fallosSeguidos = 0;
  for (let i = 0; i < cuentas.length && !cancelado(); i++) {
    const c = cuentas[i];
    let p = await leerCache(red, c);
    if (!p) {
      try {
        p = await visitar(c);
      } catch (e) {
        p = { error: e.message };
      }
      if (p && p.detener) { await bitacora(`Se detuvo: ${p.error}. Vuelve a intentar más tarde.`, 'error'); break; }
      if (p && !p.error) { await guardarCache(red, c, p); fallosSeguidos = 0; }
      else if (++fallosSeguidos >= 5) {
        perfiles.set(c, p || { error: 'sin datos' });
        await bitacora(`Se detuvo: 5 perfiles seguidos no se pudieron leer (último: ${(p && p.error) || 'sin datos'}). ` +
          `${red} probablemente está limitando la cuenta; vuelve a intentar en unas horas.`, 'error');
        break;
      }
      visitados++;
      await dormir(pausaMs + Math.random() * pausaMs);
    }
    perfiles.set(c, p || { error: 'sin datos' });
    await avance(i + 1, cuentas.length);
    if ((i + 1) % 10 === 0) await bitacora(`  ${i + 1} de ${cuentas.length} perfiles (${visitados} visitados, el resto de la caché).`);
  }

  // 3) País: declarado o con la IA (con bio, ubicación, nombre y textos de sus menciones)
  const paraIA = [];
  const pais = new Map();
  for (const [c, p] of perfiles) {
    if (p.error) { pais.set(c, { mexico: 'Incierto', motivo: `No se pudo leer el perfil: ${p.error}` }); continue; }
    if (p.pais) { pais.set(c, p.pais); continue; }
    const d = paisDeclarado(p);
    if (d) { pais.set(c, d); continue; }
    paraIA.push({
      cuenta: '@' + c, nombre: p.nombre || '', ubicacion: p.ubicacion || '', bio: (p.bio || '').slice(0, 300),
      extra: p.extra || '',
      textos: trabajo.filter(t => t.cuenta === c).map(t => t.texto.slice(0, 200)).slice(0, 3)
    });
  }
  if (paraIA.length) {
    const r = await clasificarPaisPerfiles(cfg, paraIA, m => bitacora(m, 'aviso'));
    for (const x of paraIA) {
      const c = x.cuenta.slice(1);
      const v = r.get(x.cuenta) || { mexico: 'Incierto', motivo: 'Sin respuesta de la IA' };
      pais.set(c, v);
      const p = perfiles.get(c);
      if (p && !p.error && v.mexico !== 'Incierto') await guardarCache(red, c, { ...p, pais: v });
    }
  }

  // 4) Escribir resultados
  const escrituras = [];
  let candidatas = 0;
  for (const t of trabajo) {
    const p = perfiles.get(t.cuenta);
    if (!p) continue; // detenido antes de llegar a esta cuenta
    const v = pais.get(t.cuenta) || { mexico: 'Incierto', motivo: '' };
    const seg = Number.isFinite(p.seguidores) ? p.seguidores : '';
    const mas1000 = seg === '' ? '' : (seg > UMBRAL ? 'Sí' : 'No');
    const candidata = v.mexico === 'Sí' && mas1000 === 'Sí' ? 'Sí' : 'No';
    if (candidata === 'Sí') candidatas++;
    // Si no se pudo leer, ¿México? queda vacío para que la siguiente revisión lo intente otra vez.
    const valores = p.error
      ? ['', '', '', '', v.motivo, '']
      : [seg, mas1000, p.ubicacion || p.basadaEn || '', v.mexico, v.motivo, candidata];
    COLUMNAS_PERFIL.forEach((c, k) => {
      escrituras.push({ range: `'${t.hoja.replace(/'/g, "''")}'!${letraColumna(t.cols[c])}${t.fila}`, values: [[valores[k]]] });
    });
  }
  for (let i = 0; i < escrituras.length; i += 600) await escribirCeldas(sheetId, escrituras.slice(i, i + 600));
  for (const [hoja, { cols }] of encabezados) {
    await asegurarColorCandidata(sheetId, hoja, cols['Candidata a subir'], Math.max(...Object.values(cols)) + 1);
  }
  return { revisadas: escrituras.length / COLUMNAS_PERFIL.length, candidatas };
}
