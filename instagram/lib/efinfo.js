// Revisa en el sistema de EFINFO (POST /rs/Notas/checkDuplicates) cuáles ligas ya están
// guardadas como nota o en caché. No crea notas ni consulta la red social.

const POR_LLAMADA = 50; // el endpoint revisa como máximo 50 ligas por llamada
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function llamar(cfg, urls, temas) {
  for (let intento = 0; intento < 4; intento++) {
    const res = await fetch(cfg.efinfoApiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.efinfoApiKey },
      credentials: 'omit',
      body: JSON.stringify({ urls, temas, incluir_cache: true, incluir_faltantes: true })
    });
    let j;
    try {
      j = await res.json();
    } catch (e) {
      throw new Error(`el sistema respondió ${res.status} sin JSON`);
    }
    if (j.success) return j.data;
    // 429: ya hay dos revisiones en curso; se reintenta con el mismo cuerpo.
    if ((j.status === 429 || res.status === 429) && intento < 3) {
      await dormir(5000 * (intento + 1));
      continue;
    }
    throw new Error(typeof j.data === 'string' ? j.data : `error ${j.status || res.status}`);
  }
  throw new Error('el sistema siguió ocupado');
}

function describir(d) {
  const notas = (d.notas || []).map(n => `nota ${n.id}${n.medio && n.medio.nombre ? ` (${n.medio.nombre})` : ''}`);
  const partes = [];
  if (notas.length) partes.push(notas.slice(0, 3).join(', ') + (notas.length > 3 ? ` y ${notas.length - 3} más` : ''));
  if (d.total_caches) partes.push(`${d.total_caches} en caché`);
  if (d.coincide_tema) partes.push('mismo tema');
  if ((d.notas || []).some(n => n.estado && n.estado.incompleta)) partes.push('nota sin multimedia');
  if (d.motivo) partes.push(d.motivo);
  return partes.join('; ');
}

// Devuelve Map url -> { estado, detalle }.
// estado: 'Sí' (exacta) | 'Probable' (misma publicación en otra forma) | 'No' | 'No confirmado' | 'Sin revisar' | 'Error'
export async function revisarEnSistema(cfg, urls, temas = [], avisar = () => {}) {
  const resultado = new Map();
  const unicas = [...new Set(urls.filter(Boolean))];
  if (!unicas.length) return resultado;
  if (!cfg.efinfoApiKey) {
    unicas.forEach(u => resultado.set(u, { estado: 'Sin revisar', detalle: 'Falta la clave del sistema en Opciones' }));
    return resultado;
  }
  for (let i = 0; i < unicas.length; i += POR_LLAMADA) {
    let pendientes = unicas.slice(i, i + POR_LLAMADA);
    for (let vuelta = 0; vuelta < 3 && pendientes.length; vuelta++) {
      try {
        const data = await llamar(cfg, pendientes, temas);
        for (const d of data.duplicates || []) {
          const estado = d.clase === 'exacta' ? 'Sí'
            : d.clase === 'probable' ? 'Probable'
            : d.motivo ? 'No confirmado' : 'No';
          resultado.set(d.url, { estado, detalle: describir(d) });
        }
        // Las que no alcanzó a revisar se reenvían solas.
        pendientes = (data.sin_revisar || []).filter(u => pendientes.includes(u));
      } catch (e) {
        avisar(`  Sistema EFINFO: ${e.message}`);
        pendientes.forEach(u => resultado.set(u, { estado: 'Error', detalle: e.message }));
        pendientes = [];
      }
    }
    pendientes.forEach(u => resultado.set(u, { estado: 'Sin revisar', detalle: 'El sistema no alcanzó a revisarla' }));
  }
  unicas.forEach(u => { if (!resultado.has(u)) resultado.set(u, { estado: 'Sin revisar', detalle: 'No vino en la respuesta' }); });
  return resultado;
}
