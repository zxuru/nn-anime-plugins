/**
 * H-01: el testigo de un reproductor no puede salir en el mensaje de un fallo.
 *
 * Las direcciones de `jkanime` llevan la firma del manifiesto o el testigo del
 * servidor en la consulta (`?token=…`), y es una credencial: quien la lea puede
 * pedir el video por su cuenta. El motor redacta por **nombre de clave**, así que
 * una credencial dentro de una cadena sólo la quita quien la escribe.
 *
 * Aquí se sirve una página de episodio con un reproductor firmado y se fuerza el
 * camino de fallo que sí nombra la dirección: un estado que no es 2xx.
 */
import { describe, expect, test } from 'bun:test'
import { espiarFetch, opcionesDePrueba, type RespuestaFalsa } from './apoyo'

const proveedor = (await import('../../providers/jkanime')).default

const TOKEN = 'token-secreto'
const JUGADOR = `https://um.example/player/uno?token=${TOKEN}`
const ref = (value: string) => ({ providerId: 'jkanime', value })

const PAGINA = `<html><body><script>video[0] = '<iframe src="${JUGADOR}"></iframe>';</script></body></html>`

function montar(jugador: () => RespuestaFalsa): ReturnType<typeof espiarFetch> {
  return espiarFetch((url) => {
    if (url.pathname === '/naruto/1/') return { body: PAGINA }
    if (url.pathname === '/player/uno') return jugador()

    return undefined
  })
}

async function falloDe(jugador: () => RespuestaFalsa): Promise<string> {
  const { fetch } = montar(jugador)

  try {
    await proveedor.resolveStream(
      { episodeRef: ref('naruto/1'), mode: 'sub' },
      opcionesDePrueba(fetch),
    )
    return ''
  } catch (causa) {
    return String(causa)
  }
}

describe('el token del reproductor no viaja en el error', () => {
  test('ni con un estado que no es 2xx', async () => {
    const fallo = await falloDe(() => ({ body: 'nada', status: 403 }))

    expect(fallo).not.toContain(TOKEN)
    expect(fallo).toContain('[redactado]')
  })

  test('el mensaje sigue diciendo dónde falló', async () => {
    const fallo = await falloDe(() => ({ body: 'nada', status: 403 }))

    // Sin el motivo, el mensaje no sirve para arreglar nada: lo que se quita es la
    // credencial, no el diagnóstico.
    expect(fallo).toContain('um.example')
    expect(fallo).toContain('403')
  })
})
