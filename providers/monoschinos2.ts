/**
 * Proveedor de MonosChinos2 (vww.monoschinos2.net).
 *
 * El sitio es HTML de servidor, sin API pública del catálogo. Todo lo que no es
 * una página se pide por `POST /ajax_pagination`, que el propio sitio usa:
 *
 *   acc=episodes & i=<id> & u=<slug> & p=<página>  -> lista de capítulos
 *   acc=opt      & i=<token hex>                   -> servidores del capítulo
 *
 * El detalle publica en `#dt` el `data-i` (id numérico), el `data-u` (slug) y el
 * `data-e` (total de episodios), que es lo que alimentan esas dos llamadas. La
 * lista llega de 50 en 50 y en orden descendente.
 *
 * Los servidores son páginas de terceros (Uqload, Netu, Mixdrop, Filemoon…). El
 * plugin no devuelve iframes: busca un `.m3u8` o un `.mp4` dentro del embed y, si
 * no aparece, descarta ese servidor y prueba el siguiente. Dos de ellos están
 * comprobados y son los que resuelven casi siempre:
 *
 *   - Uqload: empaqueta su HTML con el empaquetador de Dean Edwards; al
 *     interpretarlo aparece el `master.m3u8` firmado.
 *   - Mixdrop: el mismo empaquetador deja `MDCore.wurl` con el MP4.
 *   - Netu (hqq.ac): publica la `.m3u8` en el HTML sin empaquetar.
 *
 * El empaquetador se interpreta, no se ejecuta: se sustituyen sus tokens por las
 * palabras de su tabla, que es lo que el `eval` haría. Nada del sitio se ejecuta
 * en el proceso de la aplicación.
 *
 * Un plugin se ejecuta sin sandbox y con los permisos de quien lo copia. Ver
 * SECURITY.md antes de confiar en uno.
 */

import type {
  CallOptions,
  PluginFetch,
  PluginRequest,
  PluginResponse,
  Provider,
  ProviderResponse,
} from '@nn-anime/provider-sdk'

type AnimeDetail = ProviderResponse<'getAnime'>
type Episode = ProviderResponse<'getEpisodes'>[number]
type SearchResult = ProviderResponse<'search'>[number]
type StreamSource = ProviderResponse<'resolveStream'>[number]

/**
 * La referencia, escrita aquí y no importada del SDK.
 *
 * El contrato la declara y el compilador la comprueba por estructura; el SDK no
 * la reexporta en su superficie pública. Es la misma forma.
 */
interface Referencia {
  readonly providerId: string
  readonly value: string
}

const ID = 'monoschinos2'

/**
 * El host que sirve el catálogo. El dominio tiene varios espejos (`vww.` es el
 * que responde hoy); los enlaces internos ya salen absolutos a este mismo host.
 */
const BASE = 'https://vww.monoschinos2.net'

/**
 * El sitio está detrás de Cloudflare y responde 403 a clientes sin pinta de
 * navegador. No hay firma ni token: basta con identificarse.
 */
const AGENTE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

/**
 * Tope del cuerpo que el plugin **pide** a la capacidad, en bytes.
 *
 * El motor aplica el suyo por debajo y corta mientras llega; éste es el que
 * declara el plugin para que el corte sea el de siempre. El detalle más grande
 * que se ha medido ronda 250 KiB, así que 4 MiB deja aire de sobra y sigue
 * evitando materializar un cuerpo hostil en el proceso.
 */
const TOPE_CUERPO_BYTES = 4 * 1024 * 1024

/** El paginador del sitio entrega 50 capítulos por página. */
const EPISODIOS_POR_PAGINA = 50

/**
 * Tope de capítulos que `getEpisodes` trae de una vez.
 *
 * La interfaz usa `getEpisodesPage` para las series largas; este tope es el de
 * quien pide la lista entera. 1.200 son 24 peticiones, que ya es una ráfaga
 * respetable para un solo título.
 */
const TOPE_EPISODIOS = 1200

/** Páginas que se piden a la vez al traer la lista completa. */
const PAGINAS_EN_PARALELO = 4

/** Servidores que se intentan por episodio, y fuentes que se devuelven como mucho. */
const MAX_SERVIDORES = 10
const MAX_FUENTES = 4

/* ------------------------------------------------------------------- red */

function redDe(opciones: CallOptions): PluginFetch {
  const red = opciones.fetch
  if (red === undefined) {
    throw new Error('este motor no ofrece la capacidad de red; actualiza nn-anime')
  }

  return red
}

function esEstadoOk(respuesta: PluginResponse): boolean {
  return respuesta.status >= 200 && respuesta.status < 300
}

/**
 * Una petición al sitio que falla con el estado y la ruta, no con un `fetch`
 * roto. La ruta es siempre interna: ninguna credencial del reproductor pasa por
 * aquí, así que el mensaje se puede enseñar tal cual.
 */
async function pedir(
  ruta: string,
  opciones: CallOptions,
  init: PluginRequest = {},
): Promise<PluginResponse> {
  const respuesta = await redDe(opciones)(`${BASE}${ruta}`, {
    ...init,
    headers: {
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'es-ES,es;q=0.9',
      'user-agent': AGENTE,
      ...(init.headers ?? {}),
    },
    maxBytes: TOPE_CUERPO_BYTES,
  })

  if (!esEstadoOk(respuesta)) {
    throw new Error(`MonosChinos2 respondió ${respuesta.status} en ${ruta}`)
  }

  // Segunda defensa: el motor ya corta por bytes mientras llega, pero si algún
  // día dejara de hacerlo el plugin no debe cargar un cuerpo sin límite.
  if (respuesta.body.length > TOPE_CUERPO_BYTES) {
    throw new Error(`la respuesta pasa de ${TOPE_CUERPO_BYTES} caracteres y se corta`)
  }

  return respuesta
}

/* --------------------------------------------------------------- destinos */

const HOST_INTERNO =
  /^(?:(?:[\w-]+\.)+(?:localhost|local|internal|home\.arpa)\.?|localhost\.?|0\.0\.0\.0|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})$/i

function esHostInterno(hostname: string): boolean {
  return hostname.includes(':') || HOST_INTERNO.test(hostname)
}

/**
 * Si la dirección la eligió el contenido del sitio, ¿se puede pedir?
 *
 * La comprobación es literal, como la de los otros proveedores: descarta lo que
 * se ve, sin resolver el nombre. La guarda completa —resolver y mirar todas las
 * direcciones— vive en el motor, por donde sale toda petición.
 */
function destinoDeContenidoAceptable(url: string): boolean {
  let analizada: URL
  try {
    analizada = new URL(url)
  } catch {
    return false
  }

  if (analizada.protocol !== 'http:' && analizada.protocol !== 'https:') return false

  return !esHostInterno(analizada.hostname)
}

function comoUrl(valor: string | undefined): string | undefined {
  if (valor === undefined) return undefined

  try {
    const url = new URL(valor)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Una referencia del motor convertida en un tramo de ruta.
 *
 * Un `..` no mueve la petición a otra ruta del sitio, y un `?` o un `#` no le
 * cambian la consulta. `encodeURIComponent` no basta: los puntos no se codifican.
 */
function rutaDe(valor: string): string {
  const tramos = valor.split('/')
  if (/[?#\\\u0000-\u001f]/.test(valor) || tramos.some((tramo) => tramo === '.' || tramo === '..')) {
    throw new Error(`la referencia '${valor}' no es una ruta válida`)
  }

  return tramos.map((tramo) => encodeURIComponent(tramo)).join('/')
}

function origenDe(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return BASE
  }
}

/** Una dirección relativa del sitio, absoluta. */
function absoluta(valor: string): string {
  if (/^https?:\/\//i.test(valor)) return valor
  if (valor.startsWith('//')) return `https:${valor}`
  if (valor.startsWith('/')) return `${BASE}${valor}`

  return `${BASE}/${valor.replace(/^\.\//, '')}`
}

/* ------------------------------------------------------------------ texto */

const ENTIDADES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  uuml: 'ü',
  Uuml: 'Ü',
  iexcl: '¡',
  iquest: '¿',
  laquo: '«',
  raquo: '»',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  deg: '°',
  middot: '·',
  times: '×',
}

function decodificar(valor: string): string {
  return valor.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (todo, cuerpo: string) => {
    if (cuerpo.startsWith('#')) {
      const esHex = cuerpo[1] === 'x' || cuerpo[1] === 'X'
      const numero = Number.parseInt(cuerpo.slice(esHex ? 2 : 1), esHex ? 16 : 10)
      return Number.isFinite(numero) ? String.fromCodePoint(numero) : todo
    }

    return ENTIDADES[cuerpo] ?? ENTIDADES[cuerpo.toLowerCase()] ?? todo
  })
}

/** Texto plano de un fragmento de HTML, con las entidades resueltas. */
function limpiar(html: string): string {
  return decodificar(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function primero(html: string, patron: RegExp): string | undefined {
  const valor = patron.exec(html)?.[1]

  return valor === undefined ? undefined : limpiar(valor) || undefined
}

/* --------------------------------------------------------- empaquetador JS */

/**
 * El alfabeto que usa el empaquetador de Dean Edwards cuando su base pasa de 36.
 * No es `toString(radix)`: la base 62 no es una base numérica de JavaScript.
 */
const ALFABETO = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

function enBase(numero: number, base: number): string {
  if (base <= 36) return numero.toString(base)

  let resto = numero
  let salida = ''
  do {
    salida = ALFABETO[resto % base] + salida
    resto = Math.floor(resto / base)
  } while (resto > 0)

  return salida
}

/**
 * Interpreta el empaquetador de Dean Edwards.
 *
 * Su forma es `eval(function(p,a,c,k,e,d){…}('cuerpo', base, cuenta,
 * 'palabras'.split('|'),0,{}))`: el cuerpo está comprimido con tokens numéricos
 * y la tabla `k` dice qué palabra va en cada uno. No se ejecuta el `eval`: se
 * hace la misma sustitución que haría, que es lo único que produce el HTML.
 *
 * Se repite por si un paquete envuelve a otro, con un tope de tres pasadas.
 */
function desempaquetar(html: string): string {
  let salida = html

  for (let pasada = 0; pasada < 3; pasada += 1) {
    const inicio = salida.indexOf('eval(function(p,a,c,k,e,d)')
    if (inicio < 0) break

    const argumentos = salida.indexOf("}('", inicio)
    if (argumentos < 0) break

    const cola = salida.slice(argumentos + 2)
    const partes =
      /^'((?:[^'\\]|\\.)*)',(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split\('\|'\)/.exec(cola)
    if (partes === null) break

    let cuerpo = (partes[1] ?? '').replace(/\\(['"\\])/g, '$1')
    const base = Number(partes[2])
    const cuenta = Number(partes[3])
    const palabras = (partes[4] ?? '').split('|')

    for (let indice = cuenta - 1; indice >= 0; indice -= 1) {
      const palabra = palabras[indice]
      if (palabra === undefined || palabra === '') continue

      cuerpo = cuerpo.replace(
        new RegExp(`\\b${enBase(indice, base)}\\b`, 'g'),
        palabra.replaceAll('$', '$$$$'),
      )
    }

    const fin = argumentos + 2 + partes[0].length + 2
    salida = salida.slice(0, inicio) + cuerpo + salida.slice(fin)
  }

  return salida
}

/* ------------------------------------------------------------- búsqueda */

/** El slug de una dirección de ficha: `./anime/<slug>` o la absoluta. */
function slugDe(href: string | undefined): string | undefined {
  if (href === undefined) return undefined

  return /\/anime\/([a-z0-9][a-z0-9-]*)/i.exec(href)?.[1]?.toLowerCase()
}

const TIPO_DESDE_TEXTO: Readonly<Record<string, 'tv' | 'movie' | 'ova' | 'ona' | 'special'>> = {
  anime: 'tv',
  película: 'movie',
  pelicula: 'movie',
  'película de anime': 'movie',
  movie: 'movie',
  ova: 'ova',
  ona: 'ona',
  especial: 'special',
  special: 'special',
}

function tipoDe(texto: string | undefined): 'tv' | 'movie' | 'ova' | 'ona' | 'special' | undefined {
  if (texto === undefined) return undefined

  return TIPO_DESDE_TEXTO[texto.trim().toLowerCase()]
}

function tarjetas(html: string): readonly SearchResult[] {
  const salida: SearchResult[] = []

  for (const coincidencia of html.matchAll(/<li class="[^"]*ficha_efecto[^"]*">([\s\S]*?)<\/li>/g)) {
    const bloque = coincidencia[1] ?? ''
    const href = /<a href="([^"]+)"/.exec(bloque)?.[1]
    const slug = slugDe(href)
    if (slug === undefined) continue

    const titulo = limpiar(/<h3[^>]*>([\s\S]*?)<\/h3>/.exec(bloque)?.[1] ?? '')
    const alterno = /alt="([^"]*)"/.exec(bloque)?.[1]
    const nombre = titulo === '' ? limpiar(alterno ?? '') : titulo
    if (nombre === '') continue

    const portada = comoUrl(absoluta(/data-src="([^"]+)"/.exec(bloque)?.[1] ?? ''))
    const tipo = tipoDe(
      /(?:text-uppercase|text-muted fs-6)">([^<]+)</.exec(bloque)?.[1],
    )

    salida.push({
      ref: { providerId: ID, value: slug },
      title: nombre,
      ...(portada === undefined ? {} : { coverUrl: portada }),
      ...(tipo === undefined ? {} : { kind: tipo }),
    })
  }

  return salida
}

/* -------------------------------------------------------------- fichas */

interface Ficha {
  readonly id: string | undefined
  readonly total: number | undefined
  readonly html: string
}

function fichaDeHtml(html: string): Ficha {
  const id = /id="dt"[^>]*data-i="(\d+)"/.exec(html)?.[1]
  const total = Number(/id="dt"[^>]*data-e="(\d+)"/.exec(html)?.[1] ?? '')

  return {
    id,
    total: Number.isInteger(total) && total > 0 ? total : undefined,
    html,
  }
}

const ESTADO_DESDE_TEXTO: Readonly<Record<string, 'airing' | 'finished' | 'upcoming'>> = {
  'en emisión': 'airing',
  'en emision': 'airing',
  finalizado: 'finished',
  próximamente: 'upcoming',
  proximamente: 'upcoming',
}

function estadoDe(texto: string | undefined): 'airing' | 'finished' | 'upcoming' | undefined {
  if (texto === undefined) return undefined

  return ESTADO_DESDE_TEXTO[texto.trim().toLowerCase()]
}

function detalleDe(ref: Referencia, html: string): AnimeDetail {
  const titulo = primero(html, /<h1[^>]*>([\s\S]*?)<\/h1>/)
  if (titulo === undefined) throw new Error(`MonosChinos2 no dio el título de ${ref.value}`)

  const alterno = primero(
    html,
    /<dt>Nombre alternativo:<\/dt>\s*<dd>([\s\S]*?)<\/dd>/,
  )
  const sinonpsis = primero(html, /<div class="mb-3">\s*<p>([\s\S]*?)<\/p>/)
  const portada = comoUrl(
    absoluta(/data-src="(https?:\/\/[^"]+\/cdn\/img\/anime\/[^"]+)"/.exec(html)?.[1] ?? ''),
  )
  const episodios = Number(/class="ep_count">(\d+)</.exec(html)?.[1] ?? '')
  const estado = estadoDe(primero(html, /<div class="text-muted d-block">Estado<\/div>\s*<div>([\s\S]*?)<\/div>/))
  const tipo = tipoDe(primero(html, /<dt>Tipo:<\/dt>\s*<dd>([\s\S]*?)<\/dd>/))
  const fecha = primero(html, /<dt>Fecha de emisión:<\/dt>\s*<dd>([\s\S]*?)<\/dd>/)
  const anio = fecha === undefined ? undefined : Number(/\b(19|20)\d{2}\b/.exec(fecha)?.[0])

  const generos: string[] = []
  for (const coincidencia of html.matchAll(
    /<a href="\.\/genero\/[^"]+"[^>]*>\s*<span class="badge[^"]*">([^<]+)<\/span>/g,
  )) {
    const genero = limpiar(coincidencia[1] ?? '')
    if (genero !== '' && !generos.includes(genero)) generos.push(genero)
  }

  return {
    ref,
    title: titulo,
    ...(alterno === undefined ? {} : { titleAlt: alterno }),
    ...(sinonpsis === undefined ? {} : { synopsis: sinonpsis }),
    ...(portada === undefined ? {} : { coverUrl: portada }),
    ...(Number.isInteger(anio) ? { year: anio } : {}),
    ...(tipo === undefined ? {} : { kind: tipo }),
    ...(estado === undefined ? {} : { status: estado }),
    ...(Number.isInteger(episodios) ? { episodeCount: episodios } : {}),
    genres: generos,
    studios: [],
  }
}

/* ------------------------------------------------------------ episodios */

const CAPITULO_EN_URL = /episodio-(\d+(?:\.\d+)?)/i

function episodiosDeHtml(html: string, slug: string): readonly Episode[] {
  const salida: Episode[] = []

  for (const coincidencia of html.matchAll(/<li class="col mb-3">([\s\S]*?)<\/li>/g)) {
    const bloque = coincidencia[1] ?? ''
    const href = /href="([^"]+)"/.exec(bloque)?.[1]
    const numero = CAPITULO_EN_URL.exec(href ?? '')?.[1]
    if (numero === undefined) continue

    const n = Number(numero)
    if (!Number.isFinite(n) || n < 0) continue

    salida.push({
      ref: { providerId: ID, value: `${slug}/${numero}` },
      animeRef: { providerId: ID, value: slug },
      number: n,
      mode: 'sub',
    })
  }

  return salida
}

function sinRepetir(episodios: readonly Episode[]): readonly Episode[] {
  const porNumero = new Map<number, Episode>()
  for (const episodio of episodios) porNumero.set(episodio.number, episodio)

  return [...porNumero.values()].sort((uno, otro) => uno.number - otro.number)
}

/** La ficha con el id y el total que necesitan las dos llamadas POST. */
async function fichaDe(slug: string, opciones: CallOptions): Promise<Ficha> {
  const respuesta = await pedir(`/anime/${rutaDe(slug)}`, opciones)

  return fichaDeHtml(respuesta.body)
}

/**
 * Una página de capítulos o la lista de servidores.
 *
 * `acc=episodes` necesita el id, el slug y la página; `acc=opt` sólo el token en
 * hexadecimal que el visor publica como `data-encrypt`.
 */
async function publicar(
  cuerpo: string,
  referer: string,
  opciones: CallOptions,
): Promise<string> {
  const respuesta = await pedir('/ajax_pagination', opciones, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
      referer,
    },
    body: cuerpo,
  })

  return respuesta.body
}

async function paginaDeEpisodios(
  ficha: Ficha,
  slug: string,
  pagina: number,
  opciones: CallOptions,
): Promise<string> {
  if (ficha.id === undefined) throw new Error(`MonosChinos2 no dio el id de ${slug}`)

  return publicar(
    `acc=episodes&i=${encodeURIComponent(ficha.id)}&u=${encodeURIComponent(slug)}&p=${pagina}`,
    `${BASE}/anime/${slug}`,
    opciones,
  )
}

/* --------------------------------------------------------------- fuentes */

interface Servidor {
  readonly nombre: string
  readonly url: string
}

function base64Texto(valor: string): string | undefined {
  try {
    const binario = atob(valor)
    const bytes = Uint8Array.from(binario, (letra) => letra.charCodeAt(0))

    return new TextDecoder().decode(bytes)
  } catch {
    return undefined
  }
}

/** Los servidores del capítulo, ya con la dirección del iframe decodificada. */
function servidoresDeHtml(html: string): readonly Servidor[] {
  const salida: Servidor[] = []
  const vistos = new Set<string>()

  for (const coincidencia of html.matchAll(/data-player="([^"]+)"[^>]*>([^<]*)</g)) {
    const url = comoUrl(base64Texto(coincidencia[1] ?? ''))
    if (url === undefined || vistos.has(url)) continue

    vistos.add(url)
    salida.push({ nombre: limpiar(coincidencia[2] ?? ''), url })
  }

  return salida
}

/**
 * Los servidores que entregan un archivo reproducible antes, y los caros después.
 *
 * El orden es el medido: Uqload y Netu dan HLS, Mixdrop un MP4 y Mp4upload un
 * archivo directo cuando el archivo sigue vivo. Los demás se intentan al final,
 * porque su página es JavaScript y casi nunca deja una URL en el HTML.
 */
function prioridadDe(servidor: Servidor): number {
  const host = new URL(servidor.url).hostname.toLowerCase()

  if (host.includes('uqload')) return 0
  if (host.includes('hqq') || host.includes('netu')) return 1
  if (host.includes('mixdrop') || host.includes('mxdrop')) return 2
  if (host.includes('mp4upload')) return 3

  return 10
}

function mediosDe(texto: string, referer: string): readonly StreamSource[] {
  const salida: StreamSource[] = []
  const vistos = new Set<string>()

  for (const coincidencia of texto.matchAll(/https?:\/\/[^\s"'<>\\|{}]+/g)) {
    const limpia = comoUrl(coincidencia[0].replace(/[),.;|]+$/, ''))
    if (limpia === undefined || vistos.has(limpia)) continue

    const ruta = new URL(limpia).pathname.toLowerCase()
    const esHls = ruta.endsWith('.m3u8')
    const esArchivo = /\.(mp4|mkv|webm)$/.test(ruta)
    if (!esHls && !esArchivo) continue

    vistos.add(limpia)
    salida.push({
      url: limpia,
      kind: esHls ? 'hls' : 'file',
      headers: { Referer: `${referer}/`, 'User-Agent': AGENTE },
    })
  }

  return salida
}

/**
 * Busca un archivo reproducible en la página de un servidor ajeno.
 *
 * Falla en silencio y se pasa al siguiente: un error por cada servidor que no
 * resuelve taparía el que sí. La dirección la eligió el sitio, así que antes de
 * pedirla se comprueba que no apunte a la red interna.
 */
async function fuentesDeEmbed(url: string, opciones: CallOptions): Promise<readonly StreamSource[]> {
  if (!destinoDeContenidoAceptable(url)) return []

  let html: string
  try {
    const respuesta = await redDe(opciones)(url, {
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'es-ES,es;q=0.9',
        referer: `${BASE}/`,
        'user-agent': AGENTE,
      },
      maxBytes: TOPE_CUERPO_BYTES,
    })

    if (!esEstadoOk(respuesta)) return []
    html = respuesta.body
  } catch {
    return []
  }

  const plano = html.replaceAll('\\/', '/')
  const interpretado = desempaquetar(plano)
  const origen = `${origenDe(url)}/`
  const salida: StreamSource[] = []

  // Mixdrop: el empaquetador deja `MDCore.wurl` con la dirección del MP4, a
  // veces con `//` delante porque hereda el esquema de la página.
  const wurl = /(?:wurl|furl)\s*=\s*["']([^"']+)["']/.exec(interpretado)?.[1]
  if (wurl !== undefined && wurl.trim() !== '') {
    const normalizada = comoUrl(wurl.startsWith('//') ? `https:${wurl}` : wurl)
    if (normalizada !== undefined) {
      salida.push({
        url: normalizada,
        kind: 'file',
        headers: { Referer: origen, 'User-Agent': AGENTE },
      })
    }
  }

  for (const texto of [interpretado, plano]) {
    for (const fuente of mediosDe(texto, origenDe(url))) {
      if (!salida.some((una) => una.url === fuente.url)) salida.push(fuente)
    }
  }

  return salida
}

/* ------------------------------------------------------------- proveedor */

function partirEpisodio(valor: string): { slug: string; numero: string } {
  const corte = valor.lastIndexOf('/')
  if (corte <= 0 || corte === valor.length - 1) {
    throw new Error(`la referencia de episodio '${valor}' no es <slug>/<número>`)
  }

  const slug = valor.slice(0, corte)
  const numero = valor.slice(corte + 1)
  const n = Number(numero)

  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`la referencia de episodio '${valor}' no lleva un número válido`)
  }

  return { slug, numero }
}

const proveedor: Provider = {
  id: ID,
  name: 'MonosChinos2',
  apiVersion: '1',
  // El sitio es subtitulado en español; no publica una pista de doblaje propia,
  // así que `dub` va en falso para no ofrecer un botón que no lleva a ninguna
  // parte. No hay una lista de novedades con fecha —`feed`— ni un ranking de
  // tendencias: la home es «últimos capítulos» y «series recientes», que no es
  // lo mismo. `episodePages` sí: el paginador permite pedir una página, un
  // número y el último sin traer la serie entera de golpe.
  capabilities: {
    search: true,
    sub: true,
    subLanguage: 'es',
    dub: false,
    trending: false,
    feed: false,
    episodePages: true,
  },

  async search(query, options) {
    const respuesta = await pedir(`/animes?buscar=${encodeURIComponent(query)}`, options)

    return tarjetas(respuesta.body)
  },

  async getAnime(ref, options) {
    const respuesta = await pedir(`/anime/${rutaDe(ref.value)}`, options)

    return detalleDe(ref, respuesta.body)
  },

  async getEpisodes(ref, options) {
    const ficha = await fichaDe(ref.value, options)
    const primera = await paginaDeEpisodios(ficha, ref.value, 1, options)
    const total = ficha.total ?? episodiosDeHtml(primera, ref.value).length
    const ultima = Math.min(
      Math.max(1, Math.ceil(total / EPISODIOS_POR_PAGINA)),
      Math.ceil(TOPE_EPISODIOS / EPISODIOS_POR_PAGINA),
    )

    const paginas: number[] = []
    for (let pagina = 2; pagina <= ultima; pagina += 1) paginas.push(pagina)

    const resto: string[] = []
    for (let inicio = 0; inicio < paginas.length; inicio += PAGINAS_EN_PARALELO) {
      const lote = paginas.slice(inicio, inicio + PAGINAS_EN_PARALELO)
      resto.push(
        ...(await Promise.all(
          lote.map((pagina) => paginaDeEpisodios(ficha, ref.value, pagina, options)),
        )),
      )
    }

    return sinRepetir(
      [primera, ...resto].flatMap((html) => episodiosDeHtml(html, ref.value)),
    )
  },

  async getEpisodesPage(ref, page, options) {
    if (!Number.isInteger(page) || page < 1) {
      throw new Error(`la página ${page} no es un número de página`)
    }

    const ficha = await fichaDe(ref.value, options)
    const html = await paginaDeEpisodios(ficha, ref.value, page, options)
    const total = ficha.total
    const paginas = total === undefined ? undefined : Math.ceil(total / EPISODIOS_POR_PAGINA)
    const episodios = sinRepetir(episodiosDeHtml(html, ref.value))

    return {
      episodes: episodios,
      page,
      hasMore: paginas === undefined ? episodios.length > 0 : page < paginas,
      ...(total === undefined ? {} : { total }),
    }
  },

  async getEpisode(ref, number, options) {
    if (!Number.isFinite(number) || number < 0) {
      throw new Error(`el episodio ${number} no es un número válido`)
    }

    const ficha = await fichaDe(ref.value, options)
    if (ficha.total !== undefined && number > ficha.total) {
      throw new Error(
        `MonosChinos2 no tiene el episodio ${number} de ${ref.value}: la ficha dice ${ficha.total}`,
      )
    }

    return {
      ref: { providerId: ID, value: `${ref.value}/${number}` },
      animeRef: ref,
      number,
      mode: 'sub',
    }
  },

  async getLatestEpisode(ref, options) {
    const ficha = await fichaDe(ref.value, options)
    const html = await paginaDeEpisodios(ficha, ref.value, 1, options)
    const episodios = sinRepetir(episodiosDeHtml(html, ref.value))
    const ultimo = episodios.at(-1)

    if (ultimo === undefined) {
      throw new Error(`MonosChinos2 no dio ningún episodio de ${ref.value}`)
    }

    return ultimo
  },

  async resolveStream(request, options) {
    // El sitio no tiene doblaje propio: pedirlo devolvería el mismo audio con la
    // etiqueta equivocada, que es peor que no ofrecerlo.
    if (request.mode === 'dub') return []

    const { slug, numero } = partirEpisodio(request.episodeRef.value)
    const ruta = `/ver/${rutaDe(slug)}-episodio-${encodeURIComponent(numero)}`
    const visor = await pedir(ruta, options)
    const token = /data-encrypt="([0-9a-f]+)"/i.exec(visor.body)?.[1]

    if (token === undefined) {
      throw new Error(`MonosChinos2 no publicó servidores para ${slug} ${numero}`)
    }

    const lista = servidoresDeHtml(
      await publicar(`acc=opt&i=${encodeURIComponent(token)}`, `${BASE}${ruta}`, options),
    )
    const ordenados = [...lista].sort((uno, otro) => prioridadDe(uno) - prioridadDe(otro))
    const candidatos = ordenados.slice(0, MAX_SERVIDORES)
    const fuentes: StreamSource[] = []

    /*
     * Los servidores se prueban de tres en tres, no de uno en uno: cada embed es
     * una página ajena y en serie diez de ellas son varios segundos de espera
     * para enseñar el video. En paralelo, el primer lote —Uqload, Netu,
     * Mixdrop— suele bastar.
     */
    for (let inicio = 0; inicio < candidatos.length; inicio += 3) {
      if (fuentes.length >= MAX_FUENTES) break

      const lote = candidatos.slice(inicio, inicio + 3)
      const encontradas = await Promise.all(lote.map((servidor) => fuentesDeEmbed(servidor.url, options)))

      for (const grupo of encontradas) {
        for (const fuente of grupo) {
          if (fuentes.length >= MAX_FUENTES) break
          if (!fuentes.some((una) => una.url === fuente.url)) fuentes.push(fuente)
        }
      }
    }

    if (fuentes.length === 0) {
      throw new Error(
        `MonosChinos2 no dio ninguna fuente reproducible para ${slug} ${numero}: se probaron ${ordenados.length} servidores`,
      )
    }

    return fuentes
  },
}

export default proveedor
