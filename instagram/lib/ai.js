// Filtro de falsos positivos con la IA que se configure (OpenAI, Claude o Gemini).
// Si la IA falla, las publicaciones NO se pierden: quedan como "Sin revisar".

import { MODELOS_SUGERIDOS } from './config.js';

const LOTE = 20;

const SISTEMA = `Eres analista de monitoreo de medios en México. Recibes publicaciones de redes sociales
encontradas por palabras clave para el tema de un cliente. Decide para cada una si de verdad habla del tema
(relevante) o si es un falso positivo (la palabra significa otra cosa, es otra persona/lugar/empresa con el mismo nombre,
spam sin relación, etc.). Si la publicación menciona claramente a la marca o tema aunque sea de pasada, es relevante.
Responde SOLO con JSON con esta forma exacta:
{"resultados":[{"id":"<id>","relevante":true,"motivo":"<máx 15 palabras>"}]}`;

function promptUsuario(tema, lote) {
  const pubs = lote.map(p => ({
    id: p.id,
    cuenta: p.cuenta,
    texto: (p.texto || '').slice(0, 700)
  }));
  return [
    `Cliente: ${tema.cliente}`,
    `Tema: ${tema.tema}`,
    `Palabras clave: ${tema.palabras.join(', ')}`,
    tema.excluir.length ? `Excluir: ${tema.excluir.join(', ')}` : '',
    tema.contexto ? `Contexto: ${tema.contexto}` : '',
    '',
    'Publicaciones:',
    JSON.stringify(pubs)
  ].filter(l => l !== '').join('\n');
}

async function llamarModelo(cfg, sistema, usuario) {
  const modelo = cfg.aiModel || MODELOS_SUGERIDOS[cfg.aiProvider];
  let res;
  if (cfg.aiProvider === 'openai') {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.aiKey}` },
      body: JSON.stringify({
        model: modelo,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: sistema }, { role: 'user', content: usuario }]
      })
    });
    const j = await leer(res);
    return j.choices[0].message.content;
  }
  if (cfg.aiProvider === 'anthropic') {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.aiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: modelo,
        max_tokens: 4000,
        system: sistema,
        messages: [{ role: 'user', content: usuario }]
      })
    });
    const j = await leer(res);
    return j.content.filter(b => b.type === 'text').map(b => b.text).join('');
  }
  if (cfg.aiProvider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.aiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sistema }] },
        contents: [{ role: 'user', parts: [{ text: usuario }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 }
      })
    });
    const j = await leer(res);
    return j.candidates[0].content.parts.map(p => p.text || '').join('');
  }
  throw new Error(`Proveedor de IA desconocido: ${cfg.aiProvider}`);
}

async function leer(res) {
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`IA respondió ${res.status}: ${t.slice(0, 200)}`);
  }
  return res.json();
}

export function extraerJson(texto) {
  const ini = texto.indexOf('{');
  const fin = texto.lastIndexOf('}');
  if (ini < 0 || fin < ini) throw new Error('La IA no devolvió JSON');
  return JSON.parse(texto.slice(ini, fin + 1));
}

// Devuelve Map id -> { relevante: true | false | null, motivo }
export async function filtrarRelevancia(cfg, tema, publicaciones, avisar = () => {}) {
  const veredictos = new Map();
  if (!publicaciones.length) return veredictos;
  if (cfg.aiProvider === 'none' || !cfg.aiKey) {
    publicaciones.forEach(p => veredictos.set(p.id, { relevante: null, motivo: 'IA no configurada' }));
    return veredictos;
  }
  for (let i = 0; i < publicaciones.length; i += LOTE) {
    const lote = publicaciones.slice(i, i + LOTE);
    try {
      const texto = await llamarModelo(cfg, SISTEMA, promptUsuario(tema, lote));
      const { resultados = [] } = extraerJson(texto);
      const porId = new Map(resultados.map(r => [String(r.id), r]));
      for (const p of lote) {
        const r = porId.get(p.id);
        veredictos.set(p.id, r
          ? { relevante: r.relevante !== false, motivo: (r.motivo || '').toString() }
          : { relevante: null, motivo: 'La IA no la evaluó' });
      }
    } catch (e) {
      avisar(`  IA: ${e.message}`);
      lote.forEach(p => veredictos.set(p.id, { relevante: null, motivo: 'Error de IA, revisar a mano' }));
    }
  }
  return veredictos;
}

export async function probarIA(cfg) {
  const tema = {
    cliente: 'PRUEBA', tema: 'Lanzamientos Changan', palabras: ['Changan'], excluir: [],
    contexto: 'Marca de autos china con presencia en México'
  };
  const pubs = [
    { id: 'a', cuenta: '@autos_mx', texto: 'Changan presenta en México su nueva SUV híbrida, preventa desde hoy.' },
    { id: 'b', cuenta: '@viajero', texto: 'Paseando por la avenida Chang an en Pekín, qué vista.' }
  ];
  const v = await filtrarRelevancia(cfg, tema, pubs, msg => { throw new Error(msg); });
  return pubs.map(p => ({ texto: p.texto, ...v.get(p.id) }));
}

// ---------- País de perfiles ("Revisar perfiles") ----------

const SISTEMA_PAIS = `Eres analista de monitoreo de medios. Para cada cuenta de redes sociales decide si es de MÉXICO
(persona, medio, empresa o institución radicada en México o enfocada al público mexicano).
Usa la ubicación declarada, la bio, el nombre, la categoría y los textos de sus publicaciones (modismos, lugares,
moneda, medios mexicanos). Si no hay evidencia suficiente responde "Incierto"; no adivines.
Responde SOLO con JSON con esta forma exacta:
{"resultados":[{"cuenta":"@usuario","mexico":"Sí|No|Incierto","motivo":"<máx 12 palabras>"}]}`;

// perfiles: [{ cuenta:'@x', nombre, ubicacion, bio, extra, textos:[...] }] -> Map '@x' -> { mexico, motivo }
export async function clasificarPaisPerfiles(cfg, perfiles, avisar = () => {}) {
  const r = new Map();
  if (cfg.aiProvider === 'none' || !cfg.aiKey) {
    perfiles.forEach(p => r.set(p.cuenta, { mexico: 'Incierto', motivo: 'IA no configurada' }));
    return r;
  }
  for (let i = 0; i < perfiles.length; i += 15) {
    const lote = perfiles.slice(i, i + 15);
    try {
      const texto = await llamarModelo(cfg, SISTEMA_PAIS, 'Cuentas:\n' + JSON.stringify(lote));
      const { resultados = [] } = extraerJson(texto);
      const porCuenta = new Map(resultados.map(x => [String(x.cuenta).toLowerCase(), x]));
      for (const p of lote) {
        const x = porCuenta.get(p.cuenta.toLowerCase());
        const m = x && ['Sí', 'No', 'Incierto'].includes(x.mexico) ? x.mexico : (x && /^s/i.test(x.mexico) ? 'Sí' : 'Incierto');
        r.set(p.cuenta, { mexico: m, motivo: x ? String(x.motivo || '') : 'La IA no la evaluó' });
      }
    } catch (e) {
      avisar(`  IA (país): ${e.message}`);
      lote.forEach(p => r.set(p.cuenta, { mexico: 'Incierto', motivo: 'Error de IA' }));
    }
  }
  return r;
}

// ---------- Propuesta de nota (encabezado, síntesis, calificación) para subir al sistema ----------

const SISTEMA_NOTA = `Eres editor de monitoreo de medios en México (EFINFO). Para cada publicación de redes sociales
escribe la ficha de la nota en español:
- encabezado: una línea informativa en tercera persona, de 60 a 150 caracteres, que diga quién publica y qué
  (p. ej. "MNI Noticias comparte imagen promocional de la película Avengers Doomsday en un cine"). Sin comillas
  ni emojis ni hashtags.
- abstract: síntesis de 1 a 2 oraciones (máx. 300 caracteres) con lo que dice la publicación sobre el tema.
- calificacion: para el CLIENTE, "positivo", "negativo" o "neutro" según cómo lo deja la publicación.
No inventes datos que no estén en el texto.
Responde SOLO con JSON con esta forma exacta:
{"resultados":[{"id":"<id>","encabezado":"...","abstract":"...","calificacion":"positivo|negativo|neutro"}]}`;

// pubs: [{ id, cuenta, nombre, texto }] -> Map id -> { encabezado, abstract, calificacion }
export async function redactarNotas(cfg, tema, pubs, avisar = () => {}) {
  const r = new Map();
  if (!pubs.length || cfg.aiProvider === 'none' || !cfg.aiKey) return r;
  for (let i = 0; i < pubs.length; i += 10) {
    const lote = pubs.slice(i, i + 10).map(p => ({
      id: p.id, cuenta: p.cuenta, nombre: p.nombre || '', texto: (p.texto || '').slice(0, 1200)
    }));
    try {
      const texto = await llamarModelo(cfg, SISTEMA_NOTA,
        `Cliente: ${tema.cliente}\nTema: ${tema.tema}\n${tema.contexto ? `Contexto: ${tema.contexto}\n` : ''}\nPublicaciones:\n` +
        JSON.stringify(lote));
      const { resultados = [] } = extraerJson(texto);
      for (const x of resultados) {
        const c = String(x.calificacion || '').toLowerCase();
        r.set(String(x.id), {
          encabezado: String(x.encabezado || '').trim().slice(0, 200),
          abstract: String(x.abstract || '').trim(),
          calificacion: ['positivo', 'negativo', 'neutro'].includes(c) ? c : 'neutro'
        });
      }
    } catch (e) {
      avisar(`  IA (ficha de nota): ${e.message}`);
    }
  }
  return r;
}
