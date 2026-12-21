// Configuración guardada en chrome.storage.local (solo en este navegador).

export const DEFAULTS = {
  masterSheetId: '',      // Google Sheet maestro con la hoja "Temas"
  driveFolderId: '',      // Carpeta de Drive donde dejar los Sheets diarios (opcional)
  aiProvider: 'none',     // none | openai | anthropic | gemini
  aiModel: '',
  aiKey: '',
  maxPorTema: 80,         // tope de publicaciones a revisar por fuente (búsqueda, hashtag o cuenta)
  ventana: 'hoy',         // hoy | 24h | 7d | 30d | rango
  rangoDesde: '',         // AAAA-MM-DD (solo con ventana = rango)
  rangoHasta: '',
  idioma: 'es',           // es | en | pt | todos
  efinfoApiKey: '',       // x-api-key del sistema EFINFO (checkDuplicates)
  efinfoApiUrl: 'https://pmedia.efinf.com/apisc/rs/Notas/checkDuplicates',
  efinfoToken: '',        // token del sistema (Authorization: Bearer) para subir notas
  idGeneroPublicacion: '',// id de género si la caché no lo trae (publicación)
  idGeneroReel: ''        // id de género si la caché no lo trae (reel)
};

export const MODELOS_SUGERIDOS = {
  openai: 'gpt-6-luna',
  anthropic: 'claude-haiku-4-5',
  gemini: 'gemini-2.5-flash'
};

export async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  return { ...DEFAULTS, ...(config || {}) };
}

export async function saveConfig(patch) {
  const actual = await getConfig();
  const nueva = { ...actual, ...patch };
  await chrome.storage.local.set({ config: nueva });
  return nueva;
}

// Acepta la URL completa del Sheet o solo el ID.
export function parseSheetId(valor) {
  const s = (valor || '').trim();
  const m = s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : s;
}

// Acepta la URL de la carpeta de Drive o solo el ID.
export function parseFolderId(valor) {
  const s = (valor || '').trim();
  const m = s.match(/folders\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : s;
}
