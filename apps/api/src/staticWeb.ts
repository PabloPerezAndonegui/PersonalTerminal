import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

/**
 * Sirve la web ya compilada (`apps/web/dist`) desde la propia API.
 *
 * Asi la aplicacion entera es un proceso y un puerto: no hace falta un segundo
 * servidor, la web y la API comparten origen (sin CORS) y se puede abrir desde
 * otro dispositivo de la red privada con la misma URL.
 *
 * Sin dependencias: son ficheros estaticos y una regla de respaldo.
 */

const TIPOS: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Ruta en disco de lo que pide una URL, o null si se sale de la carpeta.
 *
 * Todo lo que llega es texto no fiable: `..`, barras invertidas codificadas,
 * bytes nulos. Se resuelve y se comprueba que el resultado sigue DENTRO de la
 * raiz; comparar cadenas antes de resolver no basta.
 */
export function resolverEstatico(raiz: string, ruta: string): string | null {
  let decodificada: string;
  try {
    decodificada = decodeURIComponent(ruta);
  } catch {
    return null;
  }
  // El ':' no aparece en ningun fichero de la web y en Windows abre unidades y
  // flujos alternativos (`index.html::$DATA`).
  if (decodificada.includes('\0') || decodificada.includes(':')) return null;
  const base = resolve(raiz);
  const destino = resolve(base, `.${decodificada.startsWith('/') ? '' : '/'}${decodificada}`);
  if (destino !== base && !destino.startsWith(base + sep)) return null;
  return destino;
}

async function esFichero(ruta: string): Promise<number | null> {
  try {
    const s = await stat(ruta);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}

/**
 * Responde con el fichero pedido, o con `index.html` si es una ruta de la app.
 *
 * Las rutas son reales (`/defi/parity`), no hash: recargar una tiene que
 * devolver la pagina, y es el navegador quien decide que pantalla pintar. Un
 * fichero con extension que no existe SI es un 404: devolver HTML donde se
 * esperaba un script solo esconde el fallo.
 *
 * Devuelve false si no hay nada que servir; el 404 lo pone quien llama.
 */
export async function servirWeb(res: ServerResponse, raiz: string, ruta: string, soloCabeceras: boolean): Promise<boolean> {
  const pedido = resolverEstatico(raiz, ruta);
  if (pedido === null) return false;

  let fichero = pedido;
  let bytes = await esFichero(fichero);
  if (bytes === null) {
    if (extname(ruta) !== '') return false;
    fichero = join(resolve(raiz), 'index.html');
    bytes = await esFichero(fichero);
    if (bytes === null) return false;
  }

  const esHtml = extname(fichero) === '.html';
  res.writeHead(200, {
    'content-type': TIPOS[extname(fichero).toLowerCase()] ?? 'application/octet-stream',
    'content-length': bytes,
    // Los ficheros de /assets llevan el hash en el nombre: no cambian nunca.
    // El HTML si, y es el que apunta a ellos.
    'cache-control': !esHtml && ruta.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  if (soloCabeceras) {
    res.end();
    return true;
  }
  await new Promise<void>((hecho) => {
    const flujo = createReadStream(fichero);
    flujo.on('error', () => { res.destroy(); hecho(); });
    flujo.on('end', hecho);
    flujo.pipe(res);
  });
  return true;
}
