# EFINFO · Menciones en redes sociales

Extensiones de Chrome que localizan menciones en redes sociales de los temas de cada cliente de EFINFO y
las entregan en Google Sheets (un archivo por día o por periodo, con una hoja por cliente).

| Red | Carpeta | Estado |
|---|---|---|
| X (Twitter) | [`x/`](x/) | Primera versión en pruebas |
| Instagram | [`instagram/`](instagram/) | Primera versión en pruebas |
| Facebook | — | Por definir |
| TikTok | [`tiktok/`](tiktok/) | Primera versión en pruebas |

## Cómo está organizado

Cada red es una extensión independiente en su carpeta. Todas comparten la misma lógica:

- **Temas**: se leen de un Google Sheet maestro (Cliente · Tema · Palabras clave · Excluir · Contexto para la IA · Activo).
- **Filtro de falsos positivos** con la IA que se configure (OpenAI, Claude o Gemini).
- **Entrega** en Google Sheets con una hoja por cliente, Resumen y Descartadas por IA.

Los archivos `lib/config.js`, `lib/text.js`, `lib/google.js` y `lib/ai.js` son comunes (cada extensión lleva su copia);
lo que cambia por red es el lector de resultados (`lib/<red>-scraper.js`), las URL de búsqueda y las columnas del Sheet.

El Sheet maestro de temas es el mismo para todas. Instagram usa además las columnas opcionales **Hashtags** y
**Cuentas a vigilar**.

La instalación, el uso, el formato del Sheet de temas y los riesgos de bloqueo están en el README de cada extensión:
[x/README.md](x/README.md).

## Instalación en varias PCs

Cada `manifest.json` lleva un campo `key` que **fija el ID de la extensión**: es el mismo en cualquier PC y desde
cualquier carpeta. Por eso cada extensión tiene **un solo cliente de OAuth** en Google Cloud, dado de alta una vez:

| Extensión | ID fijo |
|---|---|
| X | `cbmgmnodaghlcchihedbmapjladegepn` |
| Instagram | `pcinlgoplkepfiblgfndmgdkmdjephka` |
| TikTok | `ibnckfjknjjfaljkinlnhjnaefimjohb` |

En cada PC nueva:

1. Copiar la carpeta del repositorio (o clonarlo).
2. `chrome://extensions` → Modo de desarrollador → **Cargar descomprimida** → la carpeta de cada red.
3. En **Opciones** de cada extensión: URL del Sheet maestro, proveedor y clave de IA, y clave del sistema EFINFO.
4. La primera corrida pide autorizar Google Sheets con la cuenta de @eficienciainformativa.com de esa persona
   (la pantalla de consentimiento es Interna: no hay que dar de alta usuarios).
5. Iniciar sesión en X / Instagram / TikTok en ese Chrome con la cuenta de trabajo que corresponda.

Las llaves privadas que generaron esos IDs (`*.pem`) **no** están en el repositorio. Solo hacen falta para
publicar la extensión en la Chrome Web Store; guárdalas en un lugar seguro.

## Seguridad

- En el repositorio **no hay claves de API**: se guardan solo en el navegador de cada usuario.
- `x/manifest.json` contiene el ID de cliente de OAuth de Google. No es secreto: Google solo lo acepta desde el ID
  de extensión registrado en el proyecto de Google Cloud.
