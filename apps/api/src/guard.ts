import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { HttpProblem } from './http.ts';

/**
 * Quien puede hablar con la API.
 *
 * No hay login: la API se fia de que solo la usa la web de la propia maquina.
 * El navegador no garantiza eso por si solo, y hay dos formas conocidas de
 * saltarselo desde cualquier pagina abierta en otra pestana:
 *
 *  1. **Escritura entre sitios.** CORS decide quien LEE la respuesta, no quien
 *     manda la peticion. Un POST con cuerpo de texto es una peticion "simple":
 *     el navegador la envia sin preguntar y el servidor la ejecuta.
 *  2. **DNS rebinding.** Un dominio ajeno que acaba resolviendo a 127.0.0.1
 *     pasa a ser "mismo origen" y puede leer y escribir todo.
 *
 * Las dos se cortan aqui, antes de enrutar.
 */

/** La web en desarrollo (Vite) vive en otro puerto de la misma maquina. */
export const ORIGENES_LOCALES = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Nombre de host de una cabecera `Host`, sin puerto, sin corchetes y en minusculas. */
function nombreDeHost(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

/**
 * Si la cabecera `Host` es una por la que se sirve.
 *
 * Una IP literal siempre vale: el rebinding necesita un NOMBRE que el atacante
 * controle, y con una IP en `Host` la pagina que pregunta es la nuestra. Un
 * nombre que no sea `localhost` solo vale si esta en la lista (un nombre de
 * Tailscale, por ejemplo), que se da con `API_ALLOWED_HOSTS`.
 */
export function hostPermitido(host: string | undefined, permitidos: readonly string[]): boolean {
  if (host === undefined || host === '') return false;
  const nombre = nombreDeHost(host);
  if (nombre === null) return false;
  if (nombre === 'localhost' || isIP(nombre) !== 0) return true;
  return permitidos.includes(nombre);
}

/**
 * Si el origen de una ESCRITURA es de fiar.
 *
 * Sin cabecera `Origin` no es un navegador (curl, un script propio) y no hay
 * sitio ajeno que proteger. Con ella, tiene que ser la web local en desarrollo
 * o la que sirve esta misma API (mismo origen que el `Host`).
 */
export function origenPermitido(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined) return true;
  if (ORIGENES_LOCALES.test(origin)) return true;
  if (host === undefined) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    // 'null' (un iframe aislado, un fichero local) y cualquier cosa ilegible.
    return false;
  }
}

/** Corta la peticion con un 403 o un 415 si no viene de donde debe. */
export function comprobarPeticion(req: IncomingMessage, hostsPermitidos: readonly string[]): void {
  if (!hostPermitido(req.headers.host, hostsPermitidos)) throw new HttpProblem(403, 'host not allowed');

  const metodo = req.method ?? 'GET';
  if (metodo === 'GET' || metodo === 'HEAD' || metodo === 'OPTIONS') return;

  if (!origenPermitido(req.headers.origin, req.headers.host)) throw new HttpProblem(403, 'origin not allowed');

  // Segunda barrera: un cuerpo JSON declarado obliga al navegador a pedir
  // permiso antes (preflight), cosa que un formulario o un texto plano no.
  const conCuerpo = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
  if (conCuerpo && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpProblem(415, 'content-type must be application/json');
  }
}
