import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import { RESOURCE_UPLOAD_MAX_BYTES, resolveResourcePath } from './resources.js';
import { startTestServer } from './testing.js';

/** Sends a request with a raw path so URL normalization cannot hide a traversal attempt. */
function rawGet(port, requestPath, cookie = '') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(`GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ''}Connection: close\r\n\r\n`);
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('raw request timed out')));
  });
}

const statusOf = (raw) => Number(raw.split(' ')[1]);

describe('resource path resolution', () => {
  const root = path.resolve('/srv/resources');

  test('plain and nested files resolve inside the folder', () => {
    assert.equal(resolveResourcePath(root, '/resources/doc.html'), path.join(root, 'doc.html'));
    assert.equal(resolveResourcePath(root, '/resources/images/Sub%20folder/a.webp'), path.join(root, 'images', 'Sub folder', 'a.webp'));
  });

  for (const [label, pathname, status] of [
    ['dot-dot segments', '/resources/../secret.html', 400],
    ['encoded dot-dot segments', '/resources/%2e%2e/secret.html', 400],
    ['nested dot-dot segments', '/resources/images/../../secret.png', 400],
    ['encoded slashes hiding dot-dot', '/resources/images%2f..%2f..%2fsecret.png', 400],
    ['backslashes', '/resources/images%5c..%5csecret.png', 400],
    ['null bytes', '/resources/doc.html%00.png', 400],
    ['absolute paths', '/resources//etc/passwd.html', 400],
    ['drive letters', '/resources/C:%2fsecret.html', 400],
    ['malformed escapes', '/resources/%E0%A4%A.html', 400],
    ['the bare folder', '/resources/', 404],
    ['unsupported file types', '/resources/notes.txt', 404],
  ]) {
    test(`rejects ${label}`, () => {
      assert.throws(() => resolveResourcePath(root, pathname), (error) => error.status === status);
    });
  }
});

describe('GET /resources/*', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  let session;
  let memberSession;

  before(async () => {
    app = await startTestServer();
    const registered = await app.register({ email: 'docs@example.com', name: 'Docs Reader', password: 'password123' });
    assert.equal(registered.status, 201);
    session = registered.cookie;
    const member = await app.register({ email: 'member-docs@example.com', name: 'Docs Member' });
    assert.equal(member.status, 201);
    memberSession = member.cookie;
  });

  after(async () => {
    await app.cleanup();
  });

  const get = (pathname, headers = {}) => fetch(`${app.baseUrl}${pathname}`, { headers, redirect: 'manual' });

  test('anonymous requests get a 401 and no content', async () => {
    const response = await get('/resources/doc.html');
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.equal(body.error.code, 'unauthorized');
  });

  test('anonymous image requests get a 401 too', async () => {
    assert.equal((await get('/resources/images/logo.png')).status, 401);
  });

  test('an anonymous top-level navigation is redirected to the app root', async () => {
    const response = await get('/resources/doc.html', { 'sec-fetch-dest': 'document' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/');
  });

  test('a forged session cookie is rejected', async () => {
    assert.equal((await get('/resources/doc.html', { cookie: 'crm_session=forged.value' })).status, 401);
  });

  test('signed-in users get the document with private, nosniff headers', async () => {
    const response = await get('/resources/doc.html', { cookie: session });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(response.headers.get('cache-control'), /^private\b/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(await response.text(), /<title>Doc<\/title>/);
  });

  for (const [pathname, type] of [
    ['/resources/images/logo.png', 'image/png'],
    ['/resources/images/Sub%20folder/photo.webp', 'image/webp'],
    ['/resources/images/photo.jpg', 'image/jpeg'],
    ['/resources/images/icon.svg', 'image/svg+xml'],
    ['/resources/style.css', 'text/css; charset=utf-8'],
    ['/resources/script.js', 'text/javascript; charset=utf-8'],
  ]) {
    test(`serves ${pathname} as ${type}`, async () => {
      const response = await get(pathname, { cookie: session });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), type);
      assert.match(response.headers.get('cache-control'), /^private\b/);
      await response.arrayBuffer();
    });
  }

  test('missing files and unsupported types are 404', async () => {
    assert.equal((await get('/resources/missing.html', { cookie: session })).status, 404);
    assert.equal((await get('/resources/notes.txt', { cookie: session })).status, 404);
  });

  test('traversal attempts never reach files outside the folder', async () => {
    for (const requestPath of [
      '/resources/../secret.txt',
      '/resources/..%2fsecret.txt',
      '/resources/%2e%2e/secret.txt',
      '/resources/images/..%5c..%5csecret.txt',
      '/resources/..%2f..%2fdist%2findex.html',
      '/resources/doc.html%00.png',
    ]) {
      const raw = await rawGet(app.port, requestPath, session);
      assert.ok([400, 404].includes(statusOf(raw)), `${requestPath} answered ${statusOf(raw)}`);
      assert.doesNotMatch(raw, /top-secret/);
    }
  });

  test('only GET and HEAD are allowed', async () => {
    const response = await fetch(`${app.baseUrl}/resources/doc.html`, { method: 'POST', headers: { cookie: session } });
    assert.equal(response.status, 405);
  });

  test('HEAD returns the headers without a body', async () => {
    const response = await fetch(`${app.baseUrl}/resources/images/logo.png`, { method: 'HEAD', headers: { cookie: session } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(await response.text(), '');
  });

  test('an Administrator upload is stored durably and downloaded privately with a safe filename', async () => {
    const bytes = Buffer.from('%PDF-1.7 internal content');
    const response = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('Informe interno.pdf') }, body: bytes,
    });
    assert.equal(response.status, 201);
    const { document } = await response.json();
    assert.match(document.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(document.fileName, 'Informe interno.pdf');
    assert.equal('storagePath' in document, false);
    assert.deepEqual(await readFile(path.join(app.config.resourcesDir, 'uploads', `${document.id}.pdf`)), bytes);

    const listed = await fetch(`${app.baseUrl}/api/resources`, { headers: { cookie: session } });
    const catalog = await listed.json();
    assert.ok(catalog.documents.some((item) => item.id === document.id));
    assert.equal('storagePath' in catalog.documents.find((item) => item.id === document.id), false);

    const downloaded = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: memberSession } });
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('content-type'), 'application/pdf');
    assert.match(downloaded.headers.get('content-disposition'), /attachment;.*filename\*=UTF-8''Informe%20interno\.pdf/);
    assert.equal(downloaded.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(downloaded.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
    assert.equal((await fetch(`${app.baseUrl}/api/resources/files/${document.id}`)).status, 401);
  });

  test('HTML and HTM documents upload, download only as attachments, and replace successfully', async () => {
    for (const extension of ['.html', '.htm']) {
      const originalBytes = Buffer.from(`<!doctype html><title>Original ${extension}</title>`);
      const created = await fetch(`${app.baseUrl}/api/resources/documents`, {
        method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(`Guide${extension}`) }, body: originalBytes,
      });
      assert.equal(created.status, 201);
      const { document } = await created.json();
      assert.equal(document.contentType, 'text/html; charset=utf-8');
      assert.deepEqual(await readFile(path.join(app.config.resourcesDir, 'uploads', `${document.id}${extension}`)), originalBytes);

      const initialDownload = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: memberSession } });
      assert.equal(initialDownload.status, 200);
      assert.equal(initialDownload.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.match(initialDownload.headers.get('content-disposition'), /^attachment;/);
      assert.ok(initialDownload.headers.get('content-disposition').includes(`filename*=UTF-8''Guide${extension}`));
      assert.equal(initialDownload.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await initialDownload.arrayBuffer()), originalBytes);

      const replacementBytes = Buffer.from(`<!doctype html><title>Replacement ${extension}</title>`);
      const replacement = await fetch(`${app.baseUrl}/api/resources/documents/${document.id}`, {
        method: 'PUT', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(`Updated${extension}`) }, body: replacementBytes,
      });
      assert.equal(replacement.status, 200);
      const { document: updated } = await replacement.json();
      assert.equal(updated.id, document.id);
      assert.equal(updated.fileName, `Updated${extension}`);
      assert.equal(updated.contentType, 'text/html; charset=utf-8');

      const replacementDownload = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: memberSession } });
      assert.equal(replacementDownload.status, 200);
      assert.equal(replacementDownload.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.match(replacementDownload.headers.get('content-disposition'), /^attachment;/);
      assert.equal(replacementDownload.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await replacementDownload.arrayBuffer()), replacementBytes);
    }
  });

  test('HTML preview is a separate authorized sandbox-target response and never changes attachment downloads', async () => {
    const bytes = Buffer.from('<!doctype html><script>window.previewExecuted = true</script><img src="https://example.test/remote.png"><style>body{color:navy}</style>');
    const created = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('Preview.html') }, body: bytes,
    });
    assert.equal(created.status, 201);
    const { document } = await created.json();

    const preview = await fetch(`${app.baseUrl}/api/resources/previews/${document.id}`, { headers: { cookie: memberSession } });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(preview.headers.get('cache-control'), 'private, no-store');
    assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(preview.headers.get('content-disposition'), null);
    assert.match(preview.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(preview.headers.get('content-security-policy'), /script-src 'none'/);
    assert.match(preview.headers.get('content-security-policy'), /connect-src 'none'/);
    assert.match(preview.headers.get('content-security-policy'), /form-action 'none'/);
    assert.match(preview.headers.get('content-security-policy'), /object-src 'none'/);
    assert.match(preview.headers.get('content-security-policy'), /style-src 'unsafe-inline'/);
    assert.match(preview.headers.get('content-security-policy'), /img-src data:/);
    assert.match(preview.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.match(preview.headers.get('content-security-policy'), /; sandbox$/);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);

    const download = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: memberSession } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    assert.equal((await fetch(`${app.baseUrl}/api/resources/previews/${document.id}`)).status, 401);
    assert.equal((await fetch(`${app.baseUrl}/api/resources/previews/not-an-id`, { headers: { cookie: memberSession } })).status, 404);

    const pdf = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('NoPreview.pdf') }, body: Buffer.from('%PDF-1.7 data'),
    });
    const { document: pdfDocument } = await pdf.json();
    assert.equal((await fetch(`${app.baseUrl}/api/resources/previews/${pdfDocument.id}`, { headers: { cookie: memberSession } })).status, 404);
  });

  test('HTML and HTM uploads and replacements reject invalid UTF-8 and NUL bytes', async () => {
    const invalidContents = [
      ['invalid UTF-8', Buffer.from([0xc3, 0x28])],
      ['NUL-containing', Buffer.from('<p>unsafe\0content</p>')],
    ];
    for (const extension of ['.html', '.htm']) {
      const originalBytes = Buffer.from('<p>Valid document</p>');
      const created = await fetch(`${app.baseUrl}/api/resources/documents`, {
        method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(`Valid${extension}`) }, body: originalBytes,
      });
      assert.equal(created.status, 201);
      const { document } = await created.json();

      for (const [label, invalidBytes] of invalidContents) {
        const upload = await fetch(`${app.baseUrl}/api/resources/documents`, {
          method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(`Invalid${extension}`) }, body: invalidBytes,
        });
        assert.equal(upload.status, 400, `${extension} upload should reject ${label}`);

        const replacement = await fetch(`${app.baseUrl}/api/resources/documents/${document.id}`, {
          method: 'PUT', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(`Invalid${extension}`) }, body: invalidBytes,
        });
        assert.equal(replacement.status, 400, `${extension} replacement should reject ${label}`);
      }

      const unchanged = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: session } });
      assert.equal(unchanged.status, 200);
      assert.deepEqual(Buffer.from(await unchanged.arrayBuffer()), originalBytes);
    }
  });

  test('resource writes reject non-Administrators and unsafe external URLs', async () => {
    const memberWrite = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: memberSession, 'content-type': 'application/octet-stream', 'x-resource-name': 'member.html' }, body: Buffer.from('<p>not stored</p>'),
    });
    assert.equal(memberWrite.status, 403);
    const unsafeLink = await app.json('POST', '/api/resources/links', { cookie: session, body: { title: 'Unsafe', url: 'javascript:alert(1)' } });
    assert.equal(unsafeLink.status, 400);
    const privateProtocol = await app.json('POST', '/api/resources/links', { cookie: session, body: { title: 'Unsafe', url: 'file:///etc/passwd' } });
    assert.equal(privateProtocol.status, 400);
    const safeLink = await app.json('POST', '/api/resources/links', { cookie: session, body: { title: 'Guide', url: 'https://example.test/guide' } });
    assert.equal(safeLink.status, 201);
    const deniedLinkEdit = await app.json('PATCH', `/api/resources/links/${safeLink.body.link.id}`, { cookie: memberSession, body: { title: 'Changed', url: 'https://example.test/changed' } });
    assert.equal(deniedLinkEdit.status, 403);
    const linkEdit = await app.json('PATCH', `/api/resources/links/${safeLink.body.link.id}`, { cookie: session, body: { title: 'Updated guide', url: 'https://example.test/updated' } });
    assert.equal(linkEdit.status, 200);
    assert.equal(linkEdit.body.link.id, safeLink.body.link.id);
    assert.equal(linkEdit.body.link.title, 'Updated guide');
    assert.equal(linkEdit.body.link.url, 'https://example.test/updated');
    const deniedLinkDelete = await app.json('DELETE', `/api/resources/links/${safeLink.body.link.id}`, { cookie: memberSession });
    assert.equal(deniedLinkDelete.status, 403);
    const removed = await app.json('DELETE', `/api/resources/links/${safeLink.body.link.id}`, { cookie: session });
    assert.equal(removed.status, 204);
  });

  test('document rename and replacement retain the resource ID and failed replacement preserves the previous file', async () => {
    const originalBytes = Buffer.from('%PDF-1.7 original contents');
    const created = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('Original.pdf') }, body: originalBytes,
    });
    assert.equal(created.status, 201);
    const { document } = await created.json();

    const deniedRename = await app.json('PATCH', `/api/resources/documents/${document.id}`, { cookie: memberSession, body: { fileName: 'Unauthorized.pdf' } });
    assert.equal(deniedRename.status, 403);
    const deniedReplacement = await fetch(`${app.baseUrl}/api/resources/documents/${document.id}`, {
      method: 'PUT', headers: { cookie: memberSession, 'content-type': 'application/octet-stream', 'x-resource-name': 'Replacement.pdf' }, body: Buffer.from('%PDF-1.7 denied'),
    });
    assert.equal(deniedReplacement.status, 403);

    const renamed = await app.json('PATCH', `/api/resources/documents/${document.id}`, { cookie: session, body: { fileName: 'Renamed.pdf' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.document.id, document.id);
    assert.equal(renamed.body.document.fileName, 'Renamed.pdf');
    const indexPath = path.join(app.config.resourcesDir, 'resource-index.json');
    const metadataBeforeFailedReplacement = JSON.parse(await readFile(indexPath, 'utf8')).documents.find((item) => item.id === document.id);

    const invalidReplacement = await fetch(`${app.baseUrl}/api/resources/documents/${document.id}`, {
      method: 'PUT', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('Broken.pdf') }, body: Buffer.from('not a PDF'),
    });
    assert.equal(invalidReplacement.status, 400);
    const metadataAfterFailedReplacement = JSON.parse(await readFile(indexPath, 'utf8')).documents.find((item) => item.id === document.id);
    assert.deepEqual(metadataAfterFailedReplacement, metadataBeforeFailedReplacement);
    const unchanged = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: session } });
    assert.equal(unchanged.status, 200);
    assert.match(unchanged.headers.get('content-disposition'), /filename\*=UTF-8''Renamed\.pdf/);
    assert.deepEqual(Buffer.from(await unchanged.arrayBuffer()), originalBytes);

    const replacementBytes = Buffer.from('%PDF-1.7 replacement contents');
    const replacement = await fetch(`${app.baseUrl}/api/resources/documents/${document.id}`, {
      method: 'PUT', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent('Replaced.pdf') }, body: replacementBytes,
    });
    assert.equal(replacement.status, 200);
    const { document: updated } = await replacement.json();
    assert.equal(updated.id, document.id);
    assert.equal(updated.fileName, 'Replaced.pdf');
    const downloaded = await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: memberSession } });
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), replacementBytes);

    const deniedDelete = await app.json('DELETE', `/api/resources/documents/${document.id}`, { cookie: memberSession });
    assert.equal(deniedDelete.status, 403);
    const removed = await app.json('DELETE', `/api/resources/documents/${document.id}`, { cookie: session });
    assert.equal(removed.status, 204);
    assert.equal((await fetch(`${app.baseUrl}/api/resources/files/${document.id}`, { headers: { cookie: session } })).status, 404);
  });

  test('resource uploads reject path-like names, unsupported types and files above the size limit', async () => {
    for (const [name, expectedStatus] of [['../escape.pdf', 400], ['active.exe', 400], ['mismatched.pdf', 400]]) {
      const response = await fetch(`${app.baseUrl}/api/resources/documents`, {
        method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(name) }, body: Buffer.from('payload'),
      });
      assert.equal(response.status, expectedStatus);
    }
    const tooLarge = await fetch(`${app.baseUrl}/api/resources/documents`, {
      method: 'POST', headers: { cookie: session, 'content-type': 'application/octet-stream', 'x-resource-name': 'large.pdf' }, body: Buffer.alloc(RESOURCE_UPLOAD_MAX_BYTES + 1),
    });
    assert.equal(tooLarge.status, 413);
  });
});
