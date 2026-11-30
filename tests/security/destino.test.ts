/**
 * H-02 y H-04: la guarda de destino y el tope de cuerpo de un plugin real
 * (`jkanime`), con la red interceptada en la capacidad del motor.
 *
 * La base del plugin es la pública, que es el caso normal, así que la rama que
 * **bloquea** un destino interno se ejercita de verdad.
 */
import { describe, expect, test } from 'bun:test'
import { espiarFetch, opcionesDePrueba, type Espia } from './apoyo'

const proveedor = (await import('../../providers/jkanime')).default

const ref = (value: string) => ({ providerId: 'jkanime', value })
const M3U8 = 'https://cdn.example/master.m3u8?token=token-secreto'
const GRANDE = 9 * 1024 * 1024
/** El tope que el plugin declara a la capacidad en cada petición. */
const TOPE = 8 * 1024 * 1024

/** La página del episodio con un solo reproductor, que es lo que el plugin lee. */
function episodio(reproductor: string): string {
  return `<html><body><script>video[0] = '<iframe src="${reproductor}"></iframe>';</script></body></html>`
}

const PAGINA = episodio('https://um.example/player/uno')
const PAGINA_INTERNA = episodio('http://127.0.0.1:9999/player/uno')
const JUGADOR = `<html><body><script>var video = { file: '${M3U8}' };</script></body></html>`

function montar(): Espia {
  return espiarFetch((url) => {
    if (url.pathname === '/naruto/1/') return { body: PAGINA }
    if (url.pathname === '/naruto/2/') return { body: PAGINA_INTERNA }
    if (url.pathname === '/naruto/grande/') return { body: 'x'.repeat(GRANDE) }
    if (url.pathname === '/player/uno') return { body: JUGADOR }

    return undefined
  })
}

describe('el camino público sigue entero', () => {
  test('devuelve el manifiesto del reproductor', async () => {
    const { fetch } = montar()
    const fuentes = await proveedor.resolveStream(
      { episodeRef: ref('naruto/1'), mode: 'sub' },
      opcionesDePrueba(fetch),
    )

    expect(fuentes).toHaveLength(1)
    expect(fuentes[0]?.url).toBe(M3U8)
    expect(fuentes[0]?.kind).toBe('hls')
  })
})

describe('un destino interno no se pide', () => {
  test('el reproductor a 127.0.0.1 se descarta', async () => {
    const { fetch, pedidas } = montar()

    await expect(
      proveedor.resolveStream(
        { episodeRef: ref('naruto/2'), mode: 'sub' },
        opcionesDePrueba(fetch),
      ),
    ).rejects.toThrow('destino interno')

    expect(pedidas.some((pedida) => pedida.includes('127.0.0.1'))).toBe(false)
  })
})

describe('el cuerpo tiene tope', () => {
  test('un cuerpo de 9 MiB se corta', async () => {
    const { fetch } = montar()

    await expect(
      proveedor.resolveStream(
        { episodeRef: ref('naruto/grande'), mode: 'sub' },
        opcionesDePrueba(fetch),
      ),
    ).rejects.toThrow('se corta')
  })

  /**
   * El corte por `content-length` ya no lo hace el plugin: esa cabecera no cruza
   * la capacidad, que es la que corta —contando bytes— mientras llega el cuerpo.
   * Lo que este repositorio puede seguir midiendo es que el plugin **declare** su
   * tope en cada petición; el corte del motor se prueba en `media-proxy`.
   */
  test('el plugin declara su tope en cada petición', async () => {
    const { fetch, peticiones } = montar()
    await proveedor.resolveStream({ episodeRef: ref('naruto/1'), mode: 'sub' }, opcionesDePrueba(fetch))

    expect(peticiones.length).toBeGreaterThan(0)
    expect(peticiones.every((peticion) => peticion.maxBytes === TOPE)).toBe(true)
  })
})
