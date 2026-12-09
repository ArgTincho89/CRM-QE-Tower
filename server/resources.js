import { mkdir, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { HttpError, contentTypeFor, readJson, sendJson, sendNoContent } from './http.js';
import { ADMIN_PROFILE_ID } from '../src/permissions.js';
import { safeExternalUrl } from '../src/people.js';

/** URL prefix of the private documents (internal HTML docs and their images). */
export const RESOURCES_PREFIX = '/resources/';

/** Only these file types are served from the resources folder; anything else is a 404. */
export const RESOURCE_EXTENSIONS = new Set(['.html', '.png', '.webp', '.jpg', '.jpeg', '.svg', '.css', '.js']);

export const RESOURCE_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const RESOURCE_UPLOAD_TYPES = Object.freeze({
  '.csv': 'text/csv; charset=utf-8', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.htm': 'text/html; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf', '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rtf': 'application/rtf', '.txt': 'text/plain; charset=utf-8',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});

const RESOURCE_INDEX = 'resource-index.json';
const RESOURCE_UPLOAD_DIR = 'uploads';
const RESOURCE_BUILTIN_DIR = 'builtins';
const BUILTIN_RESOURCE_TYPES = Object.freeze({
  'resource-normativa-calidad': 'document',
  'resource-quality-gates': 'document',
  'resource-agentic-quality-engineering': 'document',
  sharepointQaSolTech: 'link',
  qaAcceleratorsDemos: 'link',
});
let mutationQueue = Promise.resolve();

function enqueueMutation(task) {
  const result = mutationQueue.then(task, task);
  mutationQueue = result.catch(() => {});
  return result;
}

function badResource(message, field) {
  return new HttpError(400, 'invalid_resource', message, field);
}

function normalizedDisplayTitle(value) {
  if (typeof value !== 'string') throw badResource('El título del documento es obligatorio y no puede superar 200 caracteres.', 'displayTitle');
  const title = value.normalize('NFC').trim();
  if (/[\u0000-\u001f\u007f]/.test(value) || !title || /^undefined$/i.test(title) || title.length > 200) {
    throw badResource('El título del documento es obligatorio y no puede superar 200 caracteres.', 'displayTitle');
  }
  return title;
}

function readUpload(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(req.headers['content-length']);
    let overflow = Number.isFinite(declaredLength) && declaredLength > maxBytes;
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) { overflow = true; chunks.length = 0; return; }
      if (!overflow) chunks.push(chunk);
    });
    req.on('end', () => {
      if (overflow) return finish(reject, new HttpError(413, 'payload_too_large', 'El documento supera el límite de 20 MB.'));
      const data = Buffer.concat(chunks);
      if (!data.length) return finish(reject, badResource('El documento está vacío.', 'file'));
      finish(resolve, data);
    });
    req.on('error', (error) => finish(reject, error));
  });
}

function validBuiltinTitle(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const title = value.normalize('NFC').trim();
  return Boolean(title && !/^undefined$/i.test(title) && title.length <= 200);
}

function normalizedIndex(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { documents: [], links: [] };
  return {
    documents: Array.isArray(raw.documents) ? raw.documents.filter((item) => item && typeof item.id === 'string' && typeof item.fileName === 'string').map((item) => {
      const title = typeof item.displayTitle === 'string' && !/[\u0000-\u001f\u007f]/.test(item.displayTitle) ? item.displayTitle.normalize('NFC').trim() : '';
      return { ...item, displayTitle: title && !/^undefined$/i.test(title) && title.length <= 200 ? title : item.fileName };
    }) : [],
    links: Array.isArray(raw.links) ? raw.links.filter((item) => item && typeof item.id === 'string' && typeof item.url === 'string' && safeExternalUrl(item.url)) : [],
    builtins: raw.builtins && typeof raw.builtins === 'object' && !Array.isArray(raw.builtins)
      ? Object.fromEntries(Object.entries(raw.builtins).filter(([id, item]) => BUILTIN_RESOURCE_TYPES[id] && item && typeof item === 'object' && !Array.isArray(item)).map(([id, item]) => [id, {
        ...(validBuiltinTitle(item.title) ? { title: item.title.normalize('NFC').trim() } : {}),
        ...(BUILTIN_RESOURCE_TYPES[id] === 'link' && safeExternalUrl(item.url) && item.url.length <= 2048 ? { url: safeExternalUrl(item.url) } : {}),
        ...(item.hidden === true ? { hidden: true } : {}),
        ...(typeof item.storagePath === 'string' && /^builtins\/[a-zA-Z0-9-]+-[0-9a-f-]{36}\.html$/.test(item.storagePath) ? { storagePath: item.storagePath } : {}),
      }]))
      : {},
  };
}

async function loadResourceIndex(resourcesDir) {
  try {
    return normalizedIndex(JSON.parse(await readFile(path.join(resourcesDir, RESOURCE_INDEX), 'utf8')));
  } catch (error) {
    if (error?.code === 'ENOENT') return { documents: [], links: [], builtins: {} };
    throw new HttpError(500, 'resource_index_unavailable', 'No se pudo consultar el catálogo de recursos.');
  }
}

async function storeResourceIndex(resourcesDir, index) {
  const target = path.join(resourcesDir, RESOURCE_INDEX);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await mkdir(resourcesDir, { recursive: true });
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(index), 'utf8'); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function safeOriginalFileName(raw) {
  let name = String(raw ?? '').normalize('NFC').trim();
  if (!name || name.length > 180 || /[\\/\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') return '';
  if (path.basename(name) !== name) return '';
  return name;
}

function safeDownloadName(name) {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'document';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function matchesUploadType(extension, data) {
  if (extension === '.pdf') return data.subarray(0, 1024).includes(Buffer.from('%PDF-'));
  if (['.docx', '.xlsx', '.pptx'].includes(extension)) return data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (['.doc', '.xls', '.ppt'].includes(extension)) return data.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  if (extension === '.rtf') return /^\s*\{\\rtf/i.test(data.subarray(0, 32).toString('ascii'));
  if (['.txt', '.csv', '.html', '.htm'].includes(extension)) {
    if (data.includes(0)) return false;
    try { new TextDecoder('utf-8', { fatal: true }).decode(data); return true; } catch { return false; }
  }
  return false;
}

function validStoragePath(item, id, extension) {
  if (typeof item.storagePath !== 'string' || path.dirname(item.storagePath) !== RESOURCE_UPLOAD_DIR) return false;
  const fileName = path.basename(item.storagePath);
  if (path.extname(fileName).toLowerCase() !== extension) return false;
  const stem = fileName.slice(0, -extension.length);
  return stem === id || new RegExp(`^${id}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`, 'i').test(stem);
}

async function ensureUploadDirectory(resourcesDir) {
  const root = path.resolve(resourcesDir);
  const uploads = path.join(root, RESOURCE_UPLOAD_DIR);
  await mkdir(uploads, { recursive: true });
  const [realRoot, realUploads] = await Promise.all([realpath(root), realpath(uploads)]);
  if (!realUploads.startsWith(realRoot + path.sep)) throw new HttpError(500, 'resource_storage_unavailable', 'El almacenamiento de documentos no está disponible.');
  return realUploads;
}

async function uploadDocument(resourcesDir, req) {
  let fileName;
  try { fileName = decodeURIComponent(String(req.headers['x-resource-name'] ?? '')); } catch { throw badResource('El nombre del documento no es válido.', 'fileName'); }
  fileName = safeOriginalFileName(fileName);
  if (!fileName) throw badResource('Usa un nombre de archivo sin rutas ni caracteres de control.', 'fileName');
  const extension = path.extname(fileName).toLowerCase();
  let displayTitle;
  try { displayTitle = normalizedDisplayTitle(decodeURIComponent(String(req.headers['x-resource-title'] ?? ''))); } catch (error) {
    if (error instanceof HttpError) throw error;
    throw badResource('El título del documento no es válido.', 'displayTitle');
  }
  const contentType = RESOURCE_UPLOAD_TYPES[extension];
  if (!contentType) throw badResource('Tipo de archivo no permitido. Usa PDF, Office, RTF, CSV, texto o HTML.', 'file');
  const data = await readUpload(req, RESOURCE_UPLOAD_MAX_BYTES);
  if (!matchesUploadType(extension, data)) throw badResource('El contenido no coincide con el tipo de archivo.', 'file');
  const id = randomUUID();
  const relativePath = `${RESOURCE_UPLOAD_DIR}/${id}${extension}`;
  const directory = await ensureUploadDirectory(resourcesDir);
  const target = path.join(directory, `${id}${extension}`);
  const handle = await open(target, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } catch (error) { await unlink(target).catch(() => {}); throw error; } finally { await handle.close(); }
  return { id, fileName, displayTitle, contentType, size: data.length, storagePath: relativePath, createdAt: new Date().toISOString() };
}

async function replaceDocument(resourcesDir, req, existing) {
  let fileName;
  try { fileName = decodeURIComponent(String(req.headers['x-resource-name'] ?? '')); } catch { throw badResource('El nombre del documento no es válido.', 'fileName'); }
  fileName = safeOriginalFileName(fileName);
  if (!fileName) throw badResource('Usa un nombre de archivo sin rutas ni caracteres de control.', 'fileName');
  let displayTitle = existing.displayTitle || existing.fileName;
  if (req.headers['x-resource-title'] !== undefined) {
    try { displayTitle = normalizedDisplayTitle(decodeURIComponent(String(req.headers['x-resource-title']))); } catch (error) {
      if (error instanceof HttpError) throw error;
      throw badResource('El título del documento no es válido.', 'displayTitle');
    }
  }
  const extension = path.extname(fileName).toLowerCase();
  const contentType = RESOURCE_UPLOAD_TYPES[extension];
  if (!contentType) throw badResource('Tipo de archivo no permitido. Usa PDF, Office, RTF, CSV, texto o HTML.', 'file');
  const data = await readUpload(req, RESOURCE_UPLOAD_MAX_BYTES);
  if (!matchesUploadType(extension, data)) throw badResource('El contenido no coincide con el tipo de archivo.', 'file');
  const directory = await ensureUploadDirectory(resourcesDir);
  const storageName = `${existing.id}-${randomUUID()}${extension}`;
  const target = path.join(directory, storageName);
  const handle = await open(target, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } catch (error) { await unlink(target).catch(() => {}); throw error; } finally { await handle.close(); }
  return {
    ...existing,
    fileName,
    displayTitle,
    contentType,
    size: data.length,
    storagePath: `${RESOURCE_UPLOAD_DIR}/${storageName}`,
  };
}

function resourceIdIsValid(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

async function serveUploadedDocument(req, res, resourcesDir, id) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('allow', 'GET, HEAD'); throw new HttpError(405, 'method_not_allowed', 'Método no permitido.'); }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const index = await loadResourceIndex(resourcesDir);
  const item = index.documents.find((document) => document.id === id);
  if (!item) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  if (safeOriginalFileName(item.fileName) !== item.fileName) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const extension = path.extname(item.fileName).toLowerCase();
  if (!RESOURCE_UPLOAD_TYPES[extension] || !validStoragePath(item, id, extension)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const realUploads = await ensureUploadDirectory(resourcesDir);
  const target = path.resolve(resourcesDir, item.storagePath);
  const expectedDirectory = path.resolve(resourcesDir, RESOURCE_UPLOAD_DIR) + path.sep;
  if (!target.startsWith(expectedDirectory)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  let realTarget;
  try { realTarget = await realpath(target); }
  catch { throw new HttpError(404, 'not_found', 'Documento no encontrado.'); }
  if (!realTarget.startsWith(realUploads + path.sep)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const stats = await stat(realTarget).catch(() => null);
  if (!stats?.isFile()) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const data = await readFile(realTarget);
  res.writeHead(200, {
    'content-type': item.contentType,
    'content-length': data.length,
    'content-disposition': safeDownloadName(item.fileName),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/** Serves uploaded HTML only to the isolated, sandboxed preview iframe; never used for downloads. */
async function serveUploadedHtmlPreview(req, res, resourcesDir, id) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('allow', 'GET, HEAD'); throw new HttpError(405, 'method_not_allowed', 'Método no permitido.'); }
  if (!resourceIdIsValid(id)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const index = await loadResourceIndex(resourcesDir);
  const item = index.documents.find((document) => document.id === id);
  if (!item || safeOriginalFileName(item.fileName) !== item.fileName) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const extension = path.extname(item.fileName).toLowerCase();
  if (!['.html', '.htm'].includes(extension) || !validStoragePath(item, id, extension)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const realUploads = await ensureUploadDirectory(resourcesDir);
  const target = path.resolve(resourcesDir, item.storagePath);
  const expectedDirectory = path.resolve(resourcesDir, RESOURCE_UPLOAD_DIR) + path.sep;
  if (!target.startsWith(expectedDirectory)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  let realTarget;
  try { realTarget = await realpath(target); }
  catch { throw new HttpError(404, 'not_found', 'Documento no encontrado.'); }
  if (!realTarget.startsWith(realUploads + path.sep)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const stats = await stat(realTarget).catch(() => null);
  if (!stats?.isFile()) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const data = await readFile(realTarget);
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': data.length,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; sandbox",
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/** Serves replacement content for a built-in HTML document through the isolated preview policy. */
async function serveBuiltinPreview(req, res, resourcesDir, id) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('allow', 'GET, HEAD'); throw new HttpError(405, 'method_not_allowed', 'Método no permitido.'); }
  if (BUILTIN_RESOURCE_TYPES[id] !== 'document') throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const index = await loadResourceIndex(resourcesDir);
  const item = index.builtins[id];
  if (item?.hidden || !item?.storagePath || path.dirname(item.storagePath) !== RESOURCE_BUILTIN_DIR || !path.basename(item.storagePath).startsWith(`${id}-`) || !/^[0-9a-f-]{36}\.html$/i.test(path.basename(item.storagePath).slice(id.length + 1))) {
    throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  }
  const root = path.resolve(resourcesDir);
  const directory = path.join(root, RESOURCE_BUILTIN_DIR);
  const [realRoot, realDirectory] = await Promise.all([realpath(root), realpath(directory)]).catch(() => []);
  if (!realRoot || !realDirectory?.startsWith(realRoot + path.sep)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const target = path.join(realDirectory, path.basename(item.storagePath));
  if (!target.startsWith(realDirectory + path.sep)) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const realTarget = await realpath(target).catch(() => '');
  const stats = realTarget && await stat(realTarget).catch(() => null);
  if (!realTarget.startsWith(realDirectory + path.sep) || !stats?.isFile()) throw new HttpError(404, 'not_found', 'Documento no encontrado.');
  const data = await readFile(realTarget);
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'content-length': data.length,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; sandbox",
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/** Handles the authenticated resource catalogue and admin mutations. */
export async function routeResourceApi(req, res, pathname, { resourcesDir, user }) {
  if (pathname === '/api/resources' && req.method === 'GET') {
    const { documents, links, builtins } = await loadResourceIndex(resourcesDir);
    return sendJson(res, 200, {
      documents: documents.map(({ storagePath, ...document }) => ({ ...document, displayTitle: document.displayTitle || document.fileName })),
      links,
      builtins: Object.fromEntries(Object.entries(builtins).map(([id, item]) => [id, { ...Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'storagePath')), replaced: Boolean(item.storagePath) }])),
    });
  }
  if (pathname === '/api/resources/files/') return false;
  const previewMatch = /^\/api\/resources\/previews\/([^/]+)$/.exec(pathname);
  if (previewMatch && (req.method === 'GET' || req.method === 'HEAD')) return serveUploadedHtmlPreview(req, res, resourcesDir, previewMatch[1]);
  const builtinPreviewMatch = /^\/api\/resources\/builtins\/([a-zA-Z0-9-]+)\/preview$/.exec(pathname);
  if (builtinPreviewMatch && (req.method === 'GET' || req.method === 'HEAD')) return serveBuiltinPreview(req, res, resourcesDir, builtinPreviewMatch[1]);
  const fileMatch = /^\/api\/resources\/files\/([^/]+)$/.exec(pathname);
  if (fileMatch && (req.method === 'GET' || req.method === 'HEAD')) return serveUploadedDocument(req, res, resourcesDir, fileMatch[1]);

  const documentUpload = pathname === '/api/resources/documents' && req.method === 'POST';
  const linkCreate = pathname === '/api/resources/links' && req.method === 'POST';
  const builtinContentMatch = /^\/api\/resources\/builtins\/([a-zA-Z0-9-]+)\/content$/.exec(pathname);
  const builtinMatch = /^\/api\/resources\/builtins\/([a-zA-Z0-9-]+)$/.exec(pathname);
  const removeMatch = /^\/api\/resources\/(documents|links)\/([^/]+)$/.exec(pathname);
  const updateMatch = removeMatch && (req.method === 'PATCH' || (removeMatch[1] === 'documents' && req.method === 'PUT')) ? removeMatch : null;
  const builtinMutation = Boolean((builtinMatch && ['PATCH', 'DELETE'].includes(req.method)) || (builtinContentMatch && req.method === 'PUT'));
  if (!documentUpload && !linkCreate && !(removeMatch && req.method === 'DELETE') && !updateMatch && !builtinMutation) return false;
  if (user?.profileId !== ADMIN_PROFILE_ID) throw new HttpError(403, 'forbidden', 'Solo un Administrador puede gestionar los recursos.');

  if (builtinMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const id = builtinMatch[1];
    const type = BUILTIN_RESOURCE_TYPES[id];
    if (!type) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
    const updated = await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const current = index.builtins[id] || {};
      const previousStoragePath = current.storagePath;
      if (req.method === 'DELETE') {
        index.builtins[id] = { hidden: true };
      } else {
        const body = await readJson(req, 16384);
        const title = normalizedDisplayTitle(body.title);
        const next = { ...current, title };
        if (type === 'link') {
          const url = safeExternalUrl(body.url);
          if (!url || url.length > 2048) throw badResource('Introduce una URL http o https válida.', 'url');
          next.url = url;
        }
        index.builtins[id] = next;
      }
      await storeResourceIndex(resourcesDir, index);
      if (req.method === 'DELETE' && previousStoragePath) await unlink(path.join(resourcesDir, previousStoragePath)).catch(() => {});
      return index.builtins[id];
    });
    if (req.method === 'DELETE') return sendNoContent(res);
    return sendJson(res, 200, { resource: { id: builtinMatch[1], ...Object.fromEntries(Object.entries(updated).filter(([key]) => key !== 'storagePath')) } });
  }

  if (builtinContentMatch && req.method === 'PUT') {
    const id = builtinContentMatch[1];
    if (BUILTIN_RESOURCE_TYPES[id] !== 'document') throw new HttpError(404, 'not_found', 'Documento no encontrado.');
    const result = await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const current = index.builtins[id] || {};
      let title;
      if (req.headers['x-resource-title'] !== undefined) {
        try { title = normalizedDisplayTitle(decodeURIComponent(String(req.headers['x-resource-title']))); } catch (error) {
          if (error instanceof HttpError) throw error;
          throw badResource('El título del documento no es válido.', 'title');
        }
      }
      const data = await readUpload(req, RESOURCE_UPLOAD_MAX_BYTES);
      if (!matchesUploadType('.html', data)) throw badResource('El contenido debe ser HTML UTF-8 válido y no puede contener bytes nulos.', 'file');
      const root = path.resolve(resourcesDir);
      const directory = path.join(root, RESOURCE_BUILTIN_DIR);
      await mkdir(directory, { recursive: true });
      const [realRoot, realDirectory] = await Promise.all([realpath(root), realpath(directory)]);
      if (!realDirectory.startsWith(realRoot + path.sep)) throw new HttpError(500, 'resource_storage_unavailable', 'El almacenamiento de documentos no está disponible.');
      const storageName = `${id}-${randomUUID()}.html`;
      const target = path.join(realDirectory, storageName);
      const handle = await open(target, 'wx', 0o600);
      try { await handle.writeFile(data); await handle.sync(); } catch (error) { await unlink(target).catch(() => {}); throw error; } finally { await handle.close(); }
      index.builtins[id] = { ...current, ...(title === undefined ? {} : { title }), storagePath: `${RESOURCE_BUILTIN_DIR}/${storageName}` };
      try { await storeResourceIndex(resourcesDir, index); }
      catch (error) { await unlink(target).catch(() => {}); throw error; }
      if (current.storagePath) await unlink(path.join(root, current.storagePath)).catch(() => {});
      return { id, replaced: true };
    });
    return sendJson(res, 200, { resource: result });
  }

  if (documentUpload) {
    const document = await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const created = await uploadDocument(resourcesDir, req);
      try { await storeResourceIndex(resourcesDir, { ...index, documents: [...index.documents, created] }); }
      catch (error) {
        const directory = await ensureUploadDirectory(resourcesDir).catch(() => '');
        if (directory) await unlink(path.join(directory, `${created.id}${path.extname(created.fileName).toLowerCase()}`)).catch(() => {});
        throw error;
      }
      const { storagePath, ...publicDocument } = created;
      return publicDocument;
    });
    return sendJson(res, 201, { document });
  }
  if (linkCreate) {
    const body = await readJson(req, 16384);
    const title = String(body.title ?? '').trim();
    const url = safeExternalUrl(body.url);
    if (!title || title.length > 200 || /[\u0000-\u001f\u007f]/.test(title)) throw badResource('El nombre del enlace es obligatorio y no puede superar 200 caracteres.', 'title');
    if (!url || url.length > 2048) throw badResource('Introduce una URL http o https válida.', 'url');
    const link = await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const created = { id: randomUUID(), title, url, createdAt: new Date().toISOString() };
      await storeResourceIndex(resourcesDir, { ...index, links: [...index.links, created] });
      return created;
    });
    return sendJson(res, 201, { link });
  }
  if (updateMatch) {
    const [, kind, id] = updateMatch;
    if (!resourceIdIsValid(id)) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
    if (kind === 'links') {
      const body = await readJson(req, 16384);
      const title = String(body.title ?? '').trim();
      const url = safeExternalUrl(body.url);
      if (!title || title.length > 200 || /[\u0000-\u001f\u007f]/.test(title)) throw badResource('El nombre del enlace es obligatorio y no puede superar 200 caracteres.', 'title');
      if (!url || url.length > 2048) throw badResource('Introduce una URL http o https válida.', 'url');
      const link = await enqueueMutation(async () => {
        const index = await loadResourceIndex(resourcesDir);
        const existing = index.links.find((item) => item.id === id);
        if (!existing) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
        const updated = { ...existing, title, url };
        await storeResourceIndex(resourcesDir, { ...index, links: index.links.map((item) => item.id === id ? updated : item) });
        return updated;
      });
      return sendJson(res, 200, { link });
    }

    if (req.method === 'PATCH') {
      const body = await readJson(req, 16384);
      const currentTitle = normalizedDisplayTitle(body.displayTitle);
      const document = await enqueueMutation(async () => {
        const index = await loadResourceIndex(resourcesDir);
        const existing = index.documents.find((item) => item.id === id);
        if (!existing) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
        const updated = { ...existing, displayTitle: currentTitle };
        await storeResourceIndex(resourcesDir, { ...index, documents: index.documents.map((item) => item.id === id ? updated : item) });
        return updated;
      });
      const { storagePath, ...publicDocument } = document;
      return sendJson(res, 200, { document: publicDocument });
    }

    const document = await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const existing = index.documents.find((item) => item.id === id);
      if (!existing) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
      const updated = await replaceDocument(resourcesDir, req, existing);
      try {
        await storeResourceIndex(resourcesDir, { ...index, documents: index.documents.map((item) => item.id === id ? updated : item) });
      } catch (error) {
        const directory = await ensureUploadDirectory(resourcesDir).catch(() => '');
        if (directory) await unlink(path.join(directory, path.basename(updated.storagePath))).catch(() => {});
        throw error;
      }
      const oldPath = path.join(await ensureUploadDirectory(resourcesDir), path.basename(existing.storagePath));
      if (oldPath !== path.join(await ensureUploadDirectory(resourcesDir), path.basename(updated.storagePath))) await unlink(oldPath).catch(() => {});
      return updated;
    });
    const { storagePath, ...publicDocument } = document;
    return sendJson(res, 200, { document: publicDocument });
  }
  if (removeMatch) {
    const [, kind, id] = removeMatch;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
    await enqueueMutation(async () => {
      const index = await loadResourceIndex(resourcesDir);
      const key = kind === 'documents' ? 'documents' : 'links';
      const item = index[key].find((entry) => entry.id === id);
      if (!item) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
      let documentPath = '';
      if (kind === 'documents') {
        const extension = path.extname(item.fileName).toLowerCase();
        if (!RESOURCE_UPLOAD_TYPES[extension] || !validStoragePath(item, id, extension)) throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
        const directory = await ensureUploadDirectory(resourcesDir);
        documentPath = path.join(directory, path.basename(item.storagePath));
      }
      await storeResourceIndex(resourcesDir, { ...index, [key]: index[key].filter((entry) => entry.id !== id) });
      if (documentPath) await unlink(documentPath).catch(() => {});
    });
    return sendNoContent(res);
  }
  return false;
}

function invalidPath() {
  return new HttpError(400, 'invalid_path', 'La ruta solicitada no es válida.');
}

function notFound() {
  return new HttpError(404, 'not_found', 'Recurso no encontrado.');
}

/**
 * Maps a `/resources/...` URL pathname to a file inside `root`, or throws.
 * The raw pathname is decoded once, then rejected when it holds null bytes, backslashes,
 * an absolute or drive-letter path, or any empty, `.` or `..` segment. The resolved path must
 * still sit inside `root`, so nothing outside the folder is reachable even if a check is missed.
 */
export function resolveResourcePath(root, rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname.startsWith(RESOURCES_PREFIX)) throw notFound();

  let relative;
  try {
    relative = decodeURIComponent(rawPathname.slice(RESOURCES_PREFIX.length));
  } catch {
    throw invalidPath();
  }

  if (relative === '') throw notFound();
  if (relative.includes('\0') || relative.includes('\\')) throw invalidPath();
  if (relative.startsWith('/') || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) throw invalidPath();
  if (relative.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) throw invalidPath();
  if (!RESOURCE_EXTENSIONS.has(path.extname(relative).toLowerCase())) throw notFound();

  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, relative);
  if (!target.startsWith(resolvedRoot + path.sep)) throw invalidPath();
  return target;
}

/**
 * Serves one private resource to an authenticated user. `isAuthenticated` is checked before
 * the path is even resolved, so anonymous callers learn nothing about which files exist.
 * A top-level browser navigation without a session is sent to the app root (the login screen);
 * every other anonymous request (iframe, image, fetch) gets a 401.
 */
export async function serveResource(req, res, pathname, { resourcesDir, isAuthenticated }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD');
    throw new HttpError(405, 'method_not_allowed', 'Método no permitido.');
  }

  if (!isAuthenticated()) {
    if (req.headers['sec-fetch-dest'] === 'document') {
      res.writeHead(302, { location: '/', 'cache-control': 'no-store' });
      res.end();
      return;
    }
    throw new HttpError(401, 'unauthorized', 'La sesión no es válida o ha expirado.');
  }

  const target = resolveResourcePath(resourcesDir, pathname);

  // Follow symlinks before reading so a link inside the folder cannot expose outside files.
  let realTarget;
  let realRoot;
  try {
    [realTarget, realRoot] = await Promise.all([realpath(target), realpath(path.resolve(resourcesDir))]);
  } catch {
    throw notFound();
  }
  if (!realTarget.startsWith(realRoot + path.sep)) throw notFound();

  const stats = await stat(realTarget).catch(() => null);
  if (!stats?.isFile()) throw notFound();

  const data = await readFile(realTarget);
  const isHtml = path.extname(realTarget).toLowerCase() === '.html';
  res.writeHead(200, {
    'content-type': contentTypeFor(realTarget),
    'content-length': data.length,
    // Private: shared caches must never keep authenticated content. Documents revalidate so a
    // replaced doc shows up at once; images may be reused for an hour by the same browser.
    'cache-control': isHtml ? 'private, no-cache' : 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    // The documents are embedded by the app itself and nowhere else.
    'x-frame-options': 'SAMEORIGIN',
    'content-security-policy': "frame-ancestors 'self'",
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}
