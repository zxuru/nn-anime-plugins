/**
 * MonosChinos2: el empaquetador de los servidores y la guarda de destino.
 *
 * El sitio entrega las direcciones de los reproductores ya empaquetadas con el
 * empaquetador de Dean Edwards, así que la prueba cubre dos cosas: que el plugin
 * lo interpreta hasta sacar el `.m3u8`, y que una dirección interna elegida por
 * el sitio no se pide nunca.
 */
import { describe, expect, test } from 'bun:test'
import { espiarFetch, opcionesDePrueba } from './apoyo'

const proveedor = (await import('../../providers/monoschinos2')).default

const ref = (value: string) => ({ providerId: 'monoschinos2', value })
const M3U8 = 'https://cdn.example/master.m3u8?token=secreto'

/** La página del visor sólo aporta el token con el que se piden los servidores. */
function visor(): string {
  return '<html><body><ul class="opt" data-encrypt="3430382d31"></ul></body></html>'
}

/** Un servidor con su dirección en base64, como la publica el sitio. */
function servidores(url: string): string {
  const base64 = Buffer.from(url, 'utf8').toString('base64')

  return `<ul><li><button data-player="${base64}">uqload</button></li></ul>`
}

/**
 * Un cuerpo empaquetado con la forma del sitio.
 *
 * El alfabeto es la base 10 para que el ejemplo se lea: `0` y `1` se sustituyen
 * por las dos palabras de la tabla, que es exactamente lo que hace el `eval` del
 * sitio en el navegador.
 */
function empaquetado(): string {
  const palabras = `${M3U8}|video`

  return `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1',10,2,'${palabras}'.split('|'),0,{}))`
}

function montar(embed: string) {
  const pagina = empaquetado()

  return espiarFetch((url) => {
    if (url.pathname === '/ver/naruto-episodio-1') return { body: visor() }
    if (url.pathname === '/ajax_pagination') return { body: servidores(embed) }
    if (url.pathname === '/e/uno') return { body: pagina }

    return undefined
  })
}

describe('el empaquetador de un servidor', () => {
  test('deja el .m3u8 que el plugin devuelve como HLS', async () => {
    const { fetch } = montar('https://reproductor.example/e/uno')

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
  test('el embed a 127.0.0.1 se descarta y no sale ninguna fuente', async () => {
    const { fetch, pedidas } = montar('http://127.0.0.1:9999/e/uno')

    await expect(
      proveedor.resolveStream(
        { episodeRef: ref('naruto/1'), mode: 'sub' },
        opcionesDePrueba(fetch),
      ),
    ).rejects.toThrow('no dio ninguna fuente reproducible')

    expect(pedidas.some((pedida) => pedida.includes('127.0.0.1'))).toBe(false)
  })
})
