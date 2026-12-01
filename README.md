# nn-anime-plugins

Proveedores de nn-anime que **no** viven en su repositorio. El repositorio de la aplicación publica el
contrato de plugin, el cargador y un proveedor de prueba con datos inventados; los scrapers de sitios
reales van aquí, separados a propósito.

> **Un plugin se ejecuta con tus permisos y sin sandbox.** El proceso que carga el plugin es el mismo
> que sirve la aplicación: un plugin hostil puede leer todo lo que puedas leer tú. Copia sólo lo que
> hayas leído. El detalle está en [SECURITY.md](https://github.com/zxuru/nn-anime/blob/main/SECURITY.md)
> del repositorio de la aplicación, y también en la pantalla de Ajustes.

## Qué hay

| Id | Sitio | Sirve (`media`) | Buscar | Sub | Dub | Tendencias | Feed | Episodios por página |
|---|---|---|---|---|---|---|---|---|
| `jkanime` | [jkanime.net](https://jkanime.net) | `anime` | sí | sí | no | sí | sí | sí |
| `animeav1` | [animeav1.com](https://animeav1.com) | `anime` | sí | sí | sí | sí | no | no |
| `animex` | [animex.one](https://animex.one) | `anime` | sí | sí | sí | no | no | no |
| `monoschinos2` | [vww.monoschinos2.net](https://vww.monoschinos2.net) | `anime` | sí | sí | no | no | no | sí |

Los cuatro son adaptadores de lectura: piden las páginas del sitio, extraen lo que el contrato pide y
devuelven datos. Ninguno descarga, aloja ni redistribuye contenido, y ninguno guarda credenciales
—no hay ninguna que guardar.

Los cuatro declaran además `capabilities.media`, que es lo que nn-anime lee para saber **en qué mitad de
la aplicación** se busca en cada fuente: `anime` en `jkanime`, `animeav1`, `animex` y `monoschinos2`. El campo es
opcional y ausente significa `anime`, que es lo que eran los plugins de antes; aquí se escribe en los
cuatro para que cada archivo diga lo que sirve sin que haya que deducirlo, y para que la tabla de arriba y
el código no puedan decir cosas distintas.

Hoy los cuatro sirven **anime**, así que la mitad de películas de la aplicación —películas, series y
doramas— no tiene fuente en este repositorio. Una fuente que sirviera las dos cosas declararía `both` y
repartiría por el `kind` de cada título, que es lo que distingue una película del resto.

`animex` es el único con **API de verdad**: el catálogo va por GraphQL (`graphql.animex.one`) y los
episodios, los servidores y los enlaces por REST (`pp.animex.one`), así que no hay HTML que parsear
en ninguna parte. Dos cosas que se midieron y están en el código: el host del manifiesto **ata el
token al `User-Agent` con el que se pidió** —la misma URL da 200 con el agente que la pidió y 403 con
cualquier otro, o sin ninguno—, así que la fuente declara el mismo agente que usa el plugin para
hablar con la API; y las pistas de subtítulos del JSON **no se devuelven**, porque su host contesta
403 «Website Access Blocked» desde Cloudflare a cualquier petición que salga de aquí.

## Instalar

```bash
mkdir -p ~/.config/nn-anime/providers
cp providers/*.ts ~/.config/nn-anime/providers/
```

Se recargan al arrancar la aplicación. En **Ajustes → Proveedores** aparecen con su estado; si uno se
rechaza, ahí está el motivo.

Para trabajar sobre ellos, un enlace simbólico evita copiar en cada cambio:

```bash
ln -sf "$PWD/providers/jkanime.ts" ~/.config/nn-anime/providers/jkanime.ts
```

## Escribir uno

El contrato —qué campos tiene un proveedor, qué devuelve cada método y qué se considera conformidad—
está en la guía del repositorio de la aplicación: `docs/providers.md`. Hay una prueba de conformidad
que se puede correr contra un plugin antes de confiar en él.

Las reglas que este repositorio se pone a sí mismo:

1. **Nada de credenciales.** Ni tokens, ni cookies fijas, ni claves de API. Si un sitio exige una
   sesión, se obtiene en tiempo de ejecución y no se persiste.
2. **Nada de datos de nadie.** Ni listas de usuarios, ni historiales, ni ficheros de la máquina de
   quien escribe el plugin.
3. **Nada de ejecutar código ajeno.** Ni `eval`, ni `new Function`, ni intérpretes de bytecode, ni
   WebAssembly del sitio. El empaquetador de Dean Edwards se interpreta; lo que exija ejecutarse se
   declara con su motivo y no se usa.
4. **Nada de salir a la red interna.** Una dirección que elige el contenido del sitio se pide sólo
   si es http(s) y no apunta a loopback, a una red privada, a un enlace local ni a la metadata de
   la nube.

## Seguridad

Estos archivos se ejecutan **dentro del proceso de nn-anime, sin sandbox y con los permisos de quien
los copia**: el aviso de arriba no es retórico. Éstas son las guardas que llevan los cuatro, para que
una revisión futura sepa qué no se puede quitar sin querer:

| Guarda | Dónde | Por qué |
|---|---|---|
| Salida a la red | `CallOptions.fetch`, en los cuatro | Es la capacidad del motor: lista blanca de destinos, el nombre resuelto **una vez** y la dirección fijada antes de conectar. El `fetch` global se saltaría las tres cosas, y `sin-fetch-global.test.ts` impide que vuelva |
| Redacción de credenciales | `sinCredenciales()`, en `jkanime`, que mete una dirección en un mensaje | El motor redacta **por nombre de clave**: una credencial dentro de una cadena sólo la ve quien la escribe |
| Destino del contenido | `destinoDeContenidoAceptable()`, en los dos que siguen una dirección elegida por el sitio | Una página comprometida no puede hacer que el plugin pida tu router, tu `127.0.0.1` ni `169.254.169.254` |
| Tope de cuerpo | `maxBytes` en cada petición, y `cuerpo()` lo vuelve a mirar | El motor corta por bytes **mientras llega**; la cuenta del plugin es la segunda defensa, no la única |
| Rutas de referencia | `rutaDe()` | Un `..` no mueve la petición a otra ruta del sitio, y la del paginador lleva la sesión |
| Cabeceras reenviadas | Lista blanca, en `animex` | Las cabeceras con las que se pide el medio no las elige un tercero |

Un límite que conviene saber:

- La comprobación de destino del plugin es **literal**: descarta lo que se ve en la cadena, sin
  resolver el nombre. Ya no es la única —toda petición sale por `CallOptions.fetch`, y esa capacidad
  resuelve el nombre, mira **todas** sus direcciones y fija la dirección antes de conectar—, pero se
  queda como primer filtro, que es barato y explica el motivo del descarte. Al añadir una petición a
  una dirección que elige el sitio, se usan las funciones que ya están.

### Integridad de lo que copias

`SHA256SUMS` lleva el hash de los cuatro archivos. Sirve para lo que sirve un hash guardado junto al
código: comprobar que lo instalado es lo que leíste, no para defenderte de un repositorio
comprometido —quien pueda escribir aquí reescribe los dos—. Se regenera y se comprueba con:

```bash
sh scripts/hashes.sh                              # reescribe SHA256SUMS
sh scripts/hashes.sh --verificar ~/.config/nn-anime/providers
```

Y al instalar desde la aplicación, fija un **commit** y no una rama: con una rama, el código que se
ejecuta puede cambiar sin que hagas nada.

### Si quieres aislarlos

Copiar sólo lo que hayas leído es la mitigación barata. La mitad de la cara ya está hecha: los cuatro
salen a la red por la **capacidad del motor** —`CallOptions.fetch`—, con la lista blanca de destinos,
el nombre resuelto una vez y la dirección fijada, así que a dónde se les puede mandar ya no lo decide
cada archivo. Lo que falta es la otra mitad: **sacarlos del proceso** de la aplicación. El motor tiene
el camino medido —un proceso *Node* con `--permission` y sin red, con el padre haciendo el HTTP por el
hijo: 41 ms de arranque y 37 MiB— y el contrato está preparado para el puente, porque lo que cruza es
clonable a propósito. Un sandbox que sólo aísle el sistema de archivos no cambia nada aquí, porque el
riesgo de estos archivos no es el disco: es a dónde se les puede mandar y cuánto se les puede hacer
tragar.

## Aviso

Estos archivos automatizan la lectura de sitios de terceros. Los sitios cambian —y a veces lo
prohíben—: úsalos para lo que son, en tu equipo, y asume lo que digan sus términos de uso. El
repositorio de la aplicación no incluye ninguno de estos archivos, y esta separación es justo el
motivo.

## Licencia

MIT. Ver [LICENSE](LICENSE).
