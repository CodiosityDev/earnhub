const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const vm = require('node:vm');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const tempRoot = path.resolve(root, '..', '.tmp');

test('default storage keeps local accounts and uses domain private storage within open_basedir', () => {
  fs.mkdirSync(tempRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(tempRoot, 'cms-test-'));
  const webRoot = path.join(directory, 'public_html');
  const legacyDirectory = path.join(directory, '.spawnvault-cms');
  const privateRoot = path.join(directory, 'private');
  const privateDirectory = path.join(privateRoot, '.spawnvault-cms');
  const env = { ...process.env };
  delete env.SPAWNVAULT_CMS_DIR;
  try {
    fs.mkdirSync(path.join(webRoot, 'admin'), { recursive: true });
    fs.copyFileSync(path.join(root, 'admin', 'cms.php'), path.join(webRoot, 'admin', 'cms.php'));
    fs.mkdirSync(legacyDirectory);
    fs.writeFileSync(path.join(legacyDirectory, 'config.json'), JSON.stringify({ username: 'legacy_admin' }));
    const locate = 'require $argv[1]; echo cmsDirectory();';
    assert.equal(execFileSync('php', ['-r', locate, path.join(webRoot, 'admin', 'cms.php')], { env, encoding: 'utf8' }), fs.realpathSync(legacyDirectory));
    fs.mkdirSync(privateDirectory, { recursive: true });
    fs.writeFileSync(path.join(privateDirectory, 'config.json'), JSON.stringify({ username: 'private_admin' }));
    const restricted = spawnSync('php', [
      '-r', 'ini_set("open_basedir", $argv[2]); require $argv[1]; echo cmsJson(cmsDirectory() . "/config.json")["username"];',
      path.join(webRoot, 'admin', 'cms.php'),
      [webRoot, privateRoot].join(path.delimiter),
    ], { env, encoding: 'utf8' });
    assert.equal(restricted.status, 0, restricted.stderr);
    assert.equal(restricted.stdout, 'private_admin');
    assert.equal(restricted.stderr, '');
    assert.equal(execFileSync('php', ['-r', locate, path.join(webRoot, 'admin', 'cms.php')], {
      env: { ...env, SPAWNVAULT_CMS_DIR: legacyDirectory }, encoding: 'utf8',
    }), fs.realpathSync(legacyDirectory));
  } finally {
    assert.equal(path.dirname(directory), tempRoot);
    assert.ok(path.basename(directory).startsWith('cms-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('deployment setup imports a hash privately and never overwrites an existing account', () => {
  fs.mkdirSync(tempRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(tempRoot, 'cms-test-'));
  const env = { ...process.env, SPAWNVAULT_CMS_DIR: directory };
  const args = ['scripts/setup-cms.php', '--account-stdin'];
  try {
    for (const passwordHash of ['plaintext', '$2y$99$' + 'A'.repeat(53), '$2y$10$' + '!'.repeat(53)]) {
      const invalid = spawnSync('php', args, { cwd: root, env, input: JSON.stringify({ username: 'import_admin', password_hash: passwordHash }), encoding: 'utf8' });
      assert.equal(invalid.status, 1);
      assert.ok(!fs.existsSync(path.join(directory, 'config.json')));
    }
    const hash = execFileSync('php', ['-r', 'echo password_hash("known-test-password-123", PASSWORD_DEFAULT);'], { encoding: 'utf8' });
    const account = { username: 'import_admin', password_hash: hash };
    const output = execFileSync('php', args, { cwd: root, env, input: JSON.stringify(account), encoding: 'utf8' });
    assert.match(output, /Username: import_admin/);
    assert.ok(!output.includes(hash));
    assert.ok(!output.includes('known-test-password-123'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'config.json'))), account);
    const repeated = spawnSync('php', args, { cwd: root, env, input: JSON.stringify({ ...account, username: 'other_admin' }), encoding: 'utf8' });
    assert.equal(repeated.status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'config.json'))), account);
  } finally {
    assert.equal(path.dirname(directory), tempRoot);
    assert.ok(path.basename(directory).startsWith('cms-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CMS login, publishing, validation, conflicts, and password rotation', async t => {
  fs.mkdirSync(tempRoot, { recursive: true });
  const privateDirectory = fs.mkdtempSync(path.join(tempRoot, 'cms-test-'));
  const env = { ...process.env, SPAWNVAULT_CMS_DIR: privateDirectory };
  const password = ' test-password-with-spaces ';
  const setup = ['scripts/setup-cms.php', '--username=test_admin', '--password-stdin'];
  execFileSync('php', setup, { cwd: root, env, input: password + '\n' });
  const port = await new Promise(resolve => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
  const server = spawn('php', ['-d', 'display_errors=0', '-S', `127.0.0.1:${port}`, '-t', root], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let logs = '';
  server.stderr.on('data', data => { logs += data; });
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';
  async function request(url, fields, sendCookie = true, upload = null, method = null) {
    const headers = { Connection: 'close' };
    if (sendCookie && cookie) headers.Cookie = cookie;
    let body = '';
    if (fields) {
      if (upload) {
        const boundary = 'cms-test-proof-boundary';
        const parts = Object.entries(fields).map(([key, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="proof_image"; filename="${upload.filename}"\r\nContent-Type: ${upload.type}\r\n\r\n`), upload.data, Buffer.from(`\r\n--${boundary}--\r\n`));
        body = Buffer.concat(parts);
        headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary;
      } else {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(fields)) {
          if (Array.isArray(value)) value.forEach(item => params.append(key + '[]', item));
          else params.append(key, value);
        }
        body = params.toString();
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    return new Promise((resolve, reject) => {
      const req = http.request(base + url, { method: method || (fields ? 'POST' : 'GET'), headers, agent: false }, response => {
        const chunks = [];
        response.on('data', chunk => { chunks.push(chunk); });
        response.on('end', () => {
          const setCookie = response.headers['set-cookie'] || [];
          if (sendCookie && setCookie.length) cookie = setCookie[0].split(';')[0];
          const responseHeaders = new Headers();
          for (const [name, values] of Object.entries(response.headers)) {
            for (const value of Array.isArray(values) ? values : [values]) responseHeaders.append(name, value);
          }
          const data = Buffer.concat(chunks);
          resolve({ status: response.statusCode, headers: responseHeaders, text: data.toString('utf8'), data });
        });
        response.on('error', reject);
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  function csrf(html) { return html.match(/name="csrf" value="([a-f0-9]+)"/)[1]; }
  function revision(html) { return html.match(/name="revision" value="([a-f0-9]+)"/)[1]; }
  function capture(name, html) {
    if (process.env.CMS_CAPTURE_HTML !== '1') return;
    const directory = path.join(root, '.tmp', 'cms-design');
    fs.mkdirSync(directory, { recursive: true });
    const css = fs.readFileSync(path.join(root, 'admin', 'cms.css'), 'utf8');
    const rendered = html.replace(/<link rel="stylesheet" href="cms\.css(?:\?[^"]*)?">/, '<style>' + css + '</style>').replace(/src="\/api\/proof-image(?:\.php|\/)\?file=([a-f0-9]{32}\.(jpg|png|webp))"/g, (_, file, extension) => {
      const data = fs.readFileSync(path.join(privateDirectory, 'proof-images', file)).toString('base64');
      return 'src="data:image/' + (extension === 'jpg' ? 'jpeg' : extension) + ';base64,' + data + '"';
    });
    fs.writeFileSync(path.join(directory, name + '.html'), rendered);
  }
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { await request('/api/content.php', null, false); break; }
      catch (_) { if (attempt === 49) throw new Error(logs); await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    let token;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRKwAAAAASUVORK5CYII=', 'base64');
    const imageUpload = { filename: '../../receipt.php', type: 'image/jpeg', data: png };
    const proofFiles = () => fs.existsSync(path.join(privateDirectory, 'proof-images')) ? fs.readdirSync(path.join(privateDirectory, 'proof-images')).sort() : [];
    async function savePaymentProof(fields, upload = null) {
      const page = await request('/admin/?key=platform-1');
      return request('/admin/', {
        action: 'save-payment-proof', type: 'link', title_id: 'Bukti uji', title_en: '',
        note_id: 'Bukti pembayaran uji', note_en: '', card: '', section: 'games', url: 'https://example.com/proof',
        csrf: token, revision: revision(page.text), ...fields,
      }, true, upload);
    }
    await t.test('public content exposes no account data and writes require authentication', async () => {
      const publicContent = await request('/api/content.php', null, false);
      assert.equal(publicContent.status, 200);
      assert.equal(JSON.parse(publicContent.text).proof.url, 'https://vt.tiktok.com/ZSpKY6vhf/');
      assert.ok(!publicContent.text.includes('password_hash'));
      assert.ok(!publicContent.text.includes('test_admin'));
      const login = await request('/admin/');
      capture('login', login.text);
      token = csrf(login.text);
      assert.match(login.headers.get('set-cookie'), /HttpOnly/i);
      assert.match(login.headers.get('set-cookie'), /SameSite=Strict/i);
      assert.match(login.headers.get('content-security-policy'), /frame-ancestors 'none'/);
      assert.equal((await request('/admin/', { action: 'save-proof', csrf: token })).status, 401);
      assert.equal((await request('/admin/', { action: 'create-card', csrf: token })).status, 401);
      assert.equal((await request('/admin/', { action: 'delete-card', csrf: token })).status, 401);
      assert.equal((await request('/admin/', { action: 'save-proof', csrf: 'forged' })).status, 403);
      assert.equal((await request('/.spawnvault-cms/config.json', null, false)).status, 404);
      assert.equal((await request('/scripts/setup-cms.php', null, false)).status, 404);
    });
    await t.test('public content revalidates with an ETag and the banner answers from its private copy', async () => {
      const get = (url, headers = {}) => new Promise((resolve, reject) => {
        http.get(base + url, { headers: { Connection: 'close', ...headers }, agent: false }, response => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { text += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
        }).on('error', reject);
      });
      const first = await get('/api/content.php');
      assert.equal(first.status, 200);
      assert.equal(first.headers['cache-control'], 'no-cache');
      assert.match(first.headers.etag, /^"[a-f0-9]{32}"$/);
      for (const tag of [first.headers.etag, 'W/' + first.headers.etag, '"other", ' + first.headers.etag]) {
        const unchanged = await get('/api/content.php', { 'If-None-Match': tag });
        assert.equal(unchanged.status, 304);
        assert.equal(unchanged.text, '');
      }
      assert.equal((await get('/api/content.php', { 'If-None-Match': '"stale"' })).status, 200);
      // Cloudflare blocks addresses ending in .php, so pages call the folder address; it must be the same endpoint.
      const folder = await get('/api/content/');
      assert.equal(folder.status, 200);
      assert.equal(folder.headers.etag, first.headers.etag);
      assert.equal((await get('/api/content/', { 'If-None-Match': first.headers.etag })).status, 304);

      // A fresh private copy is served as is; codiosity.com is not contacted.
      const cache = path.join(privateDirectory, 'codiosity-works.json');
      const works = [{ name: 'Karya uji', href: { id: 'https://codiosity.com/about/insights/karya-uji', en: 'https://codiosity.com/en/about/insights/karya-uji' }, text: { id: 'Teks', en: 'Text' } }];
      fs.writeFileSync(cache, JSON.stringify({ checked: Math.floor(Date.now() / 1000), works }));
      const banner = await get('/api/codiosity-works.php');
      assert.equal(banner.status, 200);
      assert.equal(banner.headers['content-type'], 'application/json; charset=utf-8');
      assert.deepEqual(JSON.parse(banner.text), { works });
      assert.deepEqual(JSON.parse((await get('/api/codiosity-works/')).text), { works });
      fs.writeFileSync(cache, JSON.stringify({ checked: Math.floor(Date.now() / 1000), failed: true }));
      const failed = await get('/api/codiosity-works.php');
      assert.equal(failed.status, 503);
      assert.deepEqual(JSON.parse(failed.text), { works: [] });
      assert.equal((await request('/api/codiosity-works.php', {}, false)).status, 405);
      fs.rmSync(cache);
    });
    await t.test('successful login rotates the session and publishes persisted content', async () => {
      const oldCookie = cookie;
      assert.equal((await request('/admin/', { action: 'login', csrf: token, username: 'test_admin', password })).status, 303);
      assert.notEqual(cookie, oldCookie);
      const page = await request('/admin/?view=proof&proof_key=legacy-ai-trainer');
      capture('proof', page.text);
      capture('platform', (await request('/admin/?key=platform-1')).text);
      token = csrf(page.text);
      assert.notEqual(token, csrf((await request('/admin/', null, false)).text));
      const saved = await request('/admin/?view=proof&proof_key=legacy-ai-trainer', {
        action: 'save-proof', csrf: token, revision: revision(page.text),
        url: 'https://www.tiktok.com/@test/video/123', label_id: 'Prove baru', label_en: 'Proof',
        note_id: 'Bukti pembayaran terbaru', note_en: 'Latest payment proof',
      });
      assert.equal(saved.status, 303, saved.text);
      const content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(content.proof.label.id, 'Prove baru');
      assert.equal(content.proof.url, 'https://www.tiktok.com/@test/video/123');
      assert.equal(JSON.parse(fs.readFileSync(path.join(privateDirectory, 'content.json'))).proof.label.id, 'Prove baru');
      assert.equal((await request('/admin/', { action: 'save-proof', csrf: token, revision: revision(page.text) })).status, 409);
    });
    await t.test('unsafe links and executable markup are rejected without changing saved data', async () => {
      let page = await request('/admin/?view=proof&proof_key=legacy-ai-trainer');
      const before = fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8');
      const response = await request('/admin/?view=proof&proof_key=legacy-ai-trainer', { action: 'save-proof', csrf: token, revision: revision(page.text), url: 'javascript:alert(1)' });
      assert.equal(response.status, 422);
      page = await request('/admin/?view=texts&key=hero-h1');
      assert.equal((await request('/admin/?view=texts&key=hero-h1', { action: 'save-text', csrf: token, revision: revision(page.text), key: 'hero-h1', text_id: '<img src=x onerror=alert(1)>', text_en: 'Hello' })).status, 422);
      assert.equal(fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8'), before);
      const saved = await request('/admin/?view=texts&key=hero-h1', { action: 'save-text', csrf: token, revision: revision(page.text), key: 'hero-h1', text_id: 'Judul <strong>baru</strong>', text_en: 'New <em>title</em>' });
      assert.equal(saved.status, 303);
      assert.equal(JSON.parse((await request('/api/content.php', null, false)).text).translations.id['hero-h1'], 'Judul <strong>baru</strong>');
    });
    await t.test('payment proof targets validate and legacy deletion survives later saves', async () => {
      const contentPath = path.join(privateDirectory, 'content.json');
      const oldContent = JSON.parse(fs.readFileSync(contentPath, 'utf8'));
      delete oldContent.paymentProofs;
      fs.writeFileSync(contentPath, JSON.stringify(oldContent));
      let content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(content.paymentProofs['legacy-ai-trainer'].section, 'ai-trainer');
      assert.equal(content.paymentProofs['legacy-ai-trainer'].url, content.proof.url);
      assert.deepEqual(content.paymentProofs['legacy-ai-trainer'].title, content.proof.label);
      let page = await request('/admin/?key=platform-1');
      const removeLegacy = { action: 'delete-payment-proof', key: 'legacy-ai-trainer', csrf: token, revision: revision(page.text) };
      const before = fs.readFileSync(contentPath, 'utf8');
      assert.equal((await request('/admin/', removeLegacy)).status, 422);
      assert.equal(fs.readFileSync(contentPath, 'utf8'), before);
      assert.equal((await request('/admin/', { ...removeLegacy, confirm: 'yes' })).status, 303);
      assert.equal(Object.keys(JSON.parse((await request('/api/content.php', null, false)).text).paymentProofs).length, 0);
      page = await request('/admin/?view=texts&key=hero-h1');
      assert.equal((await request('/admin/', { action: 'save-text', key: 'hero-h1', csrf: token, revision: revision(page.text), text_id: 'Judul tersimpan', text_en: 'Saved title' })).status, 303);
      assert.equal(Object.keys(JSON.parse((await request('/api/content.php', null, false)).text).paymentProofs).length, 0);
      const invalidBefore = fs.readFileSync(contentPath, 'utf8');
      for (const fields of [
        { card: '', section: '' },
        { card: 'unknown-card', section: '' },
        { card: 'platform-1', section: 'unknown-category' },
        { url: 'javascript:alert(1)' },
      ]) {
        assert.equal((await savePaymentProof({ key: 'proof-aaaaaaaaaaaaaaaa', ...fields })).status, 422);
        assert.equal(fs.readFileSync(contentPath, 'utf8'), invalidBefore);
      }
      assert.equal((await savePaymentProof({ key: 'proof-aaaaaaaaaaaaaaaa', card: 'platform-1', section: 'games' })).status, 303);
      assert.equal((await savePaymentProof({ key: 'proof-bbbbbbbbbbbbbbbb', card: '', section: 'ai-trainer' })).status, 303);
      content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(Object.keys(content.paymentProofs).length, 2);
      assert.equal(content.paymentProofs['proof-aaaaaaaaaaaaaaaa'].card, 'platform-1');
      assert.equal(content.paymentProofs['proof-aaaaaaaaaaaaaaaa'].section, 'games');
      assert.equal(content.paymentProofs['proof-aaaaaaaaaaaaaaaa'].title.en, 'Bukti uji');
      assert.equal(content.paymentProofs['legacy-ai-trainer'], undefined);
      capture('proof-list', (await request('/admin/?view=proof')).text);
      capture('proof-new', (await request('/admin/?view=proof&proof_key=new')).text);
    });
    await t.test('proof photos require authorization and valid files, serve safely, and clean up referenced files', async () => {
      const key = 'proof-cccccccccccccccc';
      const fields = { key, type: 'image', url: '', card: 'platform-1', section: '' };
      const contentPath = path.join(privateDirectory, 'content.json');
      const before = fs.readFileSync(contentPath, 'utf8');
      const beforeFiles = proofFiles();
      const tooWide = Buffer.from(png); tooWide.writeUInt32BE(12001, 16);
      const tooManyPixels = Buffer.from(png); tooManyPixels.writeUInt32BE(4000, 16); tooManyPixels.writeUInt32BE(4000, 20);
      for (const upload of [
        { filename: 'bad.svg', type: 'image/png', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
        { ...imageUpload, data: Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]) },
        { ...imageUpload, data: tooWide },
        { ...imageUpload, data: tooManyPixels },
      ]) {
        assert.equal((await savePaymentProof(fields, upload)).status, 422);
        assert.deepEqual(proofFiles(), beforeFiles);
        assert.equal(fs.readFileSync(contentPath, 'utf8'), before);
      }
      for (const [extra, expected] of [
        [{ card: '', section: '' }, 422],
        [{ csrf: 'forged' }, 403],
        [{ revision: '0'.repeat(64) }, 409],
      ]) {
        assert.equal((await savePaymentProof({ ...fields, ...extra }, imageUpload)).status, expected);
        assert.deepEqual(proofFiles(), beforeFiles);
        assert.equal(fs.readFileSync(contentPath, 'utf8'), before);
      }
      const authenticatedCookie = cookie;
      cookie = '';
      const anonymous = await request('/admin/');
      assert.equal((await request('/admin/', { action: 'save-payment-proof', ...fields, csrf: csrf(anonymous.text), revision: '0'.repeat(64) }, true, imageUpload)).status, 401);
      cookie = authenticatedCookie;
      assert.deepEqual(proofFiles(), beforeFiles);
      assert.equal(fs.readFileSync(contentPath, 'utf8'), before);
      const uploaded = await savePaymentProof(fields, imageUpload);
      assert.equal(uploaded.status, 303, uploaded.text);
      let content = JSON.parse((await request('/api/content.php', null, false)).text);
      const photo = content.paymentProofs[key];
      assert.match(photo.file, /^[a-f0-9]{32}\.png$/);
      assert.equal(photo.url, '/api/proof-image.php?file=' + photo.file);
      const proofPage = (await request('/admin/?view=proof&proof_key=' + key)).text;
      capture('proof-image', proofPage);
      assert.ok(proofPage.includes('src="/api/proof-image/?file=' + photo.file + '"'), 'the admin shows photos through the folder address');
      assert.ok(!proofPage.includes('/api/proof-image.php?'), 'the admin avoids the .php address Cloudflare blocks');
      let image = await request(photo.url, null, false);
      assert.equal(image.status, 200);
      assert.match(image.headers.get('content-type'), /^image\/png/);
      assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(image.data, png);
      const head = await request(photo.url, null, false, null, 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(head.data.length, 0);
      const folderImage = await request('/api/proof-image/?file=' + photo.file, null, false);
      assert.equal(folderImage.status, 200);
      assert.deepEqual(folderImage.data, png);
      assert.equal((await request('/api/proof-image/?file=..%2Fconfig.json', null, false)).status, 404);
      assert.equal((await request('/api/proof-image.php?file=..%2Fconfig.json', null, false)).status, 404);
      assert.equal((await request('/api/proof-image.php?file=' + 'f'.repeat(32) + '.png', null, false)).status, 404);
      assert.equal((await request(photo.url, {}, false)).status, 405);
      const sharedKey = 'proof-dddddddddddddddd';
      const saved = JSON.parse(fs.readFileSync(contentPath, 'utf8'));
      saved.paymentProofs[sharedKey] = { ...photo, title: { id: 'Foto bersama', en: 'Shared photo' } };
      fs.writeFileSync(contentPath, JSON.stringify(saved));
      assert.equal((await savePaymentProof(fields, imageUpload)).status, 303);
      content = JSON.parse((await request('/api/content.php', null, false)).text);
      const replacement = content.paymentProofs[key];
      assert.notEqual(replacement.file, photo.file);
      assert.equal((await request(photo.url, null, false)).status, 200);
      for (const [proofKey, url, filename] of [[sharedKey, photo.url, photo.file], [key, replacement.url, replacement.file]]) {
        const page = await request('/admin/?key=platform-1');
        capture('proof-delete', (await request('/admin/?view=delete-proof&proof_key=' + proofKey)).text);
        assert.equal((await request('/admin/', { action: 'delete-payment-proof', key: proofKey, confirm: 'yes', csrf: token, revision: revision(page.text) })).status, 303);
        assert.equal((await request(url, null, false)).status, 404);
        assert.ok(!fs.existsSync(path.join(privateDirectory, 'proof-images', filename)));
      }
      assert.deepEqual(proofFiles(), beforeFiles);
    });
    await t.test('platform names, descriptions, referral codes, and filters persist together', async () => {
      const page = await request('/admin/?key=platform-1');
      const saved = await request('/admin/?key=platform-1', {
        action: 'save-card', key: 'platform-1', section: 'ai-trainer', csrf: token, revision: revision(page.text),
        name_id: 'Mercor <aman>', name_en: 'Mercor updated', description_id: 'Deskripsi baru', description_en: 'New description',
        payout: 'PayPal / USD', code: "CODE'123", effort: 'low', payouts: ['paypal', 'project'],
        link_url_0: 'https://example.com/referral', link_label_0_id: 'Daftar sekarang', link_label_0_en: 'Apply now',
      });
      assert.equal(saved.status, 303, saved.text);
      const content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(content.cards['platform-1'].name.id, 'Mercor <aman>');
      assert.equal(content.cards['platform-1'].code, "CODE'123");
      assert.equal(content.cards['platform-1'].payouts, 'paypal project');
      assert.equal(content.cards['platform-1'].effortLabel, 'effort-low');
      assert.equal(content.translations.id['card1-desc'], 'Deskripsi baru');
      const rendered = await request('/admin/?key=platform-1');
      assert.match(rendered.text, /Mercor &lt;aman&gt;/);
      assert.ok(!rendered.text.includes('value="Mercor <aman>"'));
    });
    await t.test('validation errors preserve effort and an empty payout selection', async () => {
      const page = await request('/admin/?key=platform-1');
      const response = await request('/admin/?key=platform-1', {
        action: 'save-card', key: 'platform-1', section: 'games', csrf: token, revision: revision(page.text),
        name_id: 'Mercor', name_en: 'Mercor', description_id: 'Deskripsi', description_en: 'Description',
        payout: 'PayPal', code: '', effort: 'very-low', link_url_0: 'javascript:alert(1)',
      });
      assert.equal(response.status, 422);
      assert.match(response.text, /value="very-low" selected/);
      assert.match(response.text, /value="games" selected/);
      assert.ok(!/name="payouts\[\]"[^>]* checked/.test(response.text));
    });
    await t.test('each category card has an independent description', async () => {
      for (const id of ['platform-11', 'platform-19']) {
        const content = JSON.parse((await request('/api/content.php', null, false)).text);
        const card = content.cards[id];
        const page = await request('/admin/?key=' + id);
        const fields = {
          action: 'save-card', key: id, section: card.section, csrf: token, revision: revision(page.text),
          name_id: card.name.id, name_en: card.name.en, description_id: 'Deskripsi ' + id, description_en: 'Description ' + id,
          payout: card.payout, code: card.code, effort: card.effort, payouts: card.payouts.split(' '),
        };
        card.links.forEach((link, index) => {
          fields['link_url_' + index] = link.url;
          fields['link_label_' + index + '_id'] = link.label.id;
          fields['link_label_' + index + '_en'] = link.label.en;
        });
        assert.equal((await request('/admin/?key=' + id, fields)).status, 303);
      }
      const content = JSON.parse((await request('/api/content.php', null, false)).text);
      const keys = Object.values(content.cards).map(card => card.description);
      assert.equal(new Set(keys).size, keys.length);
      for (const id of ['platform-11', 'platform-19']) {
        assert.equal(content.translations.id[content.cards[id].description], 'Deskripsi ' + id);
        assert.equal(content.translations.en[content.cards[id].description], 'Description ' + id);
      }
    });
    await t.test('Top Picks selects existing cards without moving categories and preserves an empty selection', async () => {
      const page = await request('/admin/?view=top-picks');
      capture('top-picks', page.text);
      assert.match(page.text, /name="action" value="save-top-picks"/);
      assert.match(page.text, /name="topPicks\[\]" value="platform-11"/);
      const original = JSON.parse((await request('/api/content.php', null, false)).text);
      const fields = { action: 'save-top-picks', csrf: token, revision: revision(page.text), topPicks: ['platform-1', 'platform-11', 'platform-11'] };
      assert.equal((await request('/admin/?view=top-picks', { ...fields, topPicks: ['missing'] })).status, 422);
      assert.equal((await request('/admin/?view=top-picks', fields)).status, 303);
      const selected = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.deepEqual(selected.topPicks, ['platform-1', 'platform-11']);
      assert.deepEqual(selected.cards, original.cards);
      const edit = await request('/admin/?key=platform-11');
      assert.ok(!/<option value="top-picks"/.test(edit.text));
      const picker = await request('/admin/?view=top-picks');
      assert.equal((await request('/admin/?view=top-picks', { action: 'save-top-picks', csrf: token, revision: revision(picker.text) })).status, 303);
      for (let read = 0; read < 2; read++) {
        assert.deepEqual(JSON.parse((await request('/api/content.php', null, false)).text).topPicks, []);
      }
    });
    await t.test('payment suggestions allow custom text and retain it after another field fails validation', async () => {
      const page = await request('/admin/?key=platform-1');
      assert.match(page.text, /list="payout-suggestions"/);
      assert.match(page.text, /<datalist id="payout-suggestions">/);
      assert.match(page.text, /<option value="PayPal">/);
      assert.match(page.text, /Pembayaran yang tampil di kartu/);
      const card = JSON.parse((await request('/api/content.php', null, false)).text).cards['platform-1'];
      const fields = {
        action: 'save-card', key: 'platform-1', section: card.section, csrf: token, revision: revision(page.text),
        name_id: card.name.id, name_en: card.name.en, description_id: 'Deskripsi', description_en: 'Description',
        payout: 'Wise / Transfer bank', code: '', effort: 'low', payouts: ['idr'],
        link_url_0: 'https://example.com/payments', link_label_0_id: 'Daftar', link_label_0_en: 'Join',
      };
      const invalid = await request('/admin/?key=platform-1', { ...fields, link_url_0: 'invalid' });
      assert.equal(invalid.status, 422);
      assert.match(invalid.text, /value="Wise \/ Transfer bank"/);
      assert.equal((await request('/admin/?key=platform-1', fields)).status, 303);
      const updated = JSON.parse((await request('/api/content.php', null, false)).text).cards['platform-1'];
      assert.equal(updated.payout, 'Wise / Transfer bank');
      assert.equal(updated.payouts, 'idr');
    });
    await t.test('cards can be created, moved, confirmed for deletion, and kept deleted', async () => {
      const add = await request('/admin/?view=new');
      capture('new-card', add.text);
      assert.equal(add.status, 200);
      const id = add.text.match(/name="key" value="(custom-[a-f0-9]{16})"/)[1];
      const fields = {
        action: 'create-card', key: id, section: 'games', csrf: token, revision: revision(add.text),
        name_id: 'Platform baru', name_en: 'New platform', description_id: 'Deskripsi baru', description_en: 'New description',
        payout: 'PayPal', code: '', effort: 'low', payouts: ['paypal'],
        link_url_0: 'https://example.com/new', link_label_0_id: 'Daftar', link_label_0_en: 'Join',
      };
      const before = fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8');
      assert.equal((await request('/admin/?view=new', { ...fields, section: 'unknown-category' })).status, 422);
      assert.equal(fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8'), before);
      const created = await request('/admin/?view=new', fields);
      assert.equal(created.status, 303, created.text);
      assert.equal(created.headers.get('location'), './?key=' + id);
      let content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(Object.keys(content.cards).length, 28);
      assert.equal(content.cards[id].section, 'games');
      assert.equal(content.translations.id[content.cards[id].description], 'Deskripsi baru');
      const cardProofKey = 'proof-eeeeeeeeeeeeeeee';
      const categoryProofKey = 'proof-ffffffffffffffff';
      assert.equal((await savePaymentProof({ key: cardProofKey, type: 'image', card: id, section: '', url: '' }, imageUpload)).status, 303);
      assert.equal((await savePaymentProof({ key: categoryProofKey, card: id, section: 'games' })).status, 303);
      const cardPhoto = JSON.parse((await request('/api/content.php', null, false)).text).paymentProofs[cardProofKey];
      const edit = await request('/admin/?key=' + id);
      assert.match(edit.text, /value="games" selected/);
      assert.equal((await request('/admin/?view=new', { ...fields, revision: revision(edit.text) })).status, 422);
      assert.equal((await request('/admin/?key=' + id, { ...fields, action: 'save-card', section: 'ai-trainer', revision: revision(edit.text) })).status, 303);
      content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(content.cards[id].section, 'ai-trainer');
      assert.equal(Object.keys(content.cards).length, 28);
      const confirm = await request('/admin/?view=delete&key=' + id);
      capture('delete-card', confirm.text);
      const persisted = fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8');
      assert.match(confirm.text, /Hapus kartu\?/);
      assert.equal(fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8'), persisted);
      assert.equal((await request('/admin/?view=delete&key=' + id, { action: 'delete-card', key: id, csrf: token, revision: revision(confirm.text) })).status, 422);
      assert.equal(fs.readFileSync(path.join(privateDirectory, 'content.json'), 'utf8'), persisted);
      assert.equal((await request('/admin/?view=delete&key=' + id, { action: 'delete-card', key: id, confirm: 'yes', csrf: 'forged', revision: revision(confirm.text) })).status, 403);
      assert.equal((await request('/admin/?view=delete&key=' + id, { action: 'delete-card', key: id, confirm: 'yes', csrf: token, revision: revision(confirm.text) })).status, 303);
      content = JSON.parse((await request('/api/content.php', null, false)).text);
      assert.equal(content.cards[id], undefined);
      assert.equal(content.deletedCards[id], true);
      assert.equal(content.paymentProofs[cardProofKey], undefined);
      assert.ok(!content.paymentProofs[categoryProofKey].card);
      assert.equal(content.paymentProofs[categoryProofKey].section, 'games');
      assert.equal((await request(cardPhoto.url, null, false)).status, 404);
      assert.ok(!fs.existsSync(path.join(privateDirectory, 'proof-images', cardPhoto.file)));
      const existing = await request('/admin/?view=delete&key=platform-2');
      assert.equal((await request('/admin/?view=delete&key=platform-2', { action: 'delete-card', key: 'platform-2', confirm: 'yes', csrf: token, revision: revision(existing.text) })).status, 303);
      for (let read = 0; read < 2; read++) {
        const persisted = JSON.parse((await request('/api/content.php', null, false)).text);
        assert.equal(persisted.cards['platform-2'], undefined);
        assert.equal(persisted.deletedCards['platform-2'], true);
      }
      assert.match((await request('/admin/?view=delete&key=missing')).text, /Kartu tidak ditemukan/);
    });
    await t.test('deleting all cards leaves a working empty editor and permits new cards', async () => {
      const cards = JSON.parse((await request('/api/content.php', null, false)).text).cards;
      for (const id of Object.keys(cards)) {
        const page = await request('/admin/?view=delete&key=' + id);
        assert.equal((await request('/admin/?view=delete&key=' + id, { action: 'delete-card', key: id, confirm: 'yes', csrf: token, revision: revision(page.text) })).status, 303);
      }
      const empty = await request('/admin/');
      capture('empty', empty.text);
      assert.equal(empty.status, 200);
      assert.match(empty.text, /Belum ada kartu/);
      assert.equal(Object.keys(JSON.parse((await request('/api/content.php', null, false)).text).cards).length, 0);
      const add = await request('/admin/?view=new');
      const id = add.text.match(/name="key" value="(custom-[a-f0-9]{16})"/)[1];
      assert.equal((await request('/admin/?view=new', {
        action: 'create-card', key: id, section: 'passive', csrf: token, revision: revision(add.text),
        name_id: 'Kartu pertama', name_en: 'First card', description_id: 'Deskripsi', description_en: 'Description',
        payout: 'PayPal', code: '', effort: 'low', payouts: ['paypal'],
        link_url_0: 'https://example.com/first', link_label_0_id: 'Daftar', link_label_0_en: 'Join',
      })).status, 303);
      assert.match((await request('/admin/')).text, /Kartu pertama/);
      assert.equal(Object.keys(JSON.parse((await request('/api/content.php', null, false)).text).cards).length, 1);
    });
    await t.test('password rotation invalidates old sessions and logout blocks writes', async () => {
      const page = await request('/admin/?view=password');
      const oldCookie = cookie;
      const newPassword = 'new-test-password-123456';
      assert.equal((await request('/admin/?view=password', { action: 'password', csrf: token, current_password: password, new_password: newPassword, confirm_password: newPassword })).status, 303);
      cookie = oldCookie;
      const expired = await request('/admin/');
      assert.match(expired.text, /Masuk ke CMS/);
      token = csrf(expired.text);
      assert.equal((await request('/admin/', { action: 'login', csrf: token, username: 'test_admin', password: newPassword })).status, 303);
      const loggedIn = await request('/admin/');
      token = csrf(loggedIn.text);
      assert.equal((await request('/admin/', { action: 'logout', csrf: token })).status, 303);
      assert.equal((await request('/admin/', { action: 'save-proof', csrf: token })).status, 403);
      assert.match((await request('/admin/')).text, /Masuk ke CMS/);
      assert.ok(!fs.readFileSync(path.join(privateDirectory, 'config.json'), 'utf8').includes(newPassword));
    });
    await t.test('login throttling survives fresh browser sessions', async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        cookie = '';
        const login = await request('/admin/');
        const result = await request('/admin/', { action: 'login', csrf: csrf(login.text), username: 'test_admin', password: 'wrong-password' });
        assert.equal(result.status, 401);
      }
      cookie = '';
      const login = await request('/admin/');
      assert.equal((await request('/admin/', { action: 'login', csrf: csrf(login.text), username: 'test_admin', password: 'wrong-password' })).status, 429);
    });
    assert.ok(!/PHP (?:Fatal error|Warning|Parse error)/.test(logs), logs);
  } finally {
    server.kill();
    await new Promise(resolve => server.once('close', resolve));
    assert.equal(path.dirname(privateDirectory), tempRoot);
    assert.ok(path.basename(privateDirectory).startsWith('cms-test-'));
    fs.rmSync(privateDirectory, { recursive: true, force: true });
  }
});

test('published HTML, translations, and CMS records stay aligned', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const content = JSON.parse(fs.readFileSync(path.join(root, 'data', 'content.default.json'), 'utf8'));
  const ids = [...html.matchAll(/data-cms-card="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids, Object.keys(content.cards));
  for (const card of Object.values(content.cards)) {
    assert.ok(html.includes('data-i18n="' + card.description + '"'), card.description);
  }
  for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) {
    for (const lang of ['id', 'en']) assert.equal(typeof content.translations[lang][match[1]], 'string', lang + ': ' + match[1]);
  }
  for (const match of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (match[1].includes('application/ld+json')) JSON.parse(match[2]);
    else new vm.Script(match[2]);
  }
});

test('public filters count selected cards once and follow their origin category', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const start = html.lastIndexOf('  function updateFilterUI(filter)');
  const script = html.slice(start, html.indexOf('</script>', start));
  const classes = initial => {
    const values = new Set(initial || []);
    return { contains: value => values.has(value), add: value => values.add(value), remove: value => values.delete(value), toggle: (value, force) => force ? values.add(value) : values.delete(value) };
  };
  const sections = ['ai-trainer', 'top-picks', 'games'].map(id => ({ id, classList: classes() }));
  const cards = [
    { dataset: { cmsCard: 'alpha', effort: 'medium', payout: 'project' }, section: sections[0] },
    { dataset: { cmsPick: 'alpha', category: 'ai-trainer', effort: 'medium', payout: 'project' }, section: sections[1] },
    { dataset: { cmsCard: 'beta', effort: 'low', payout: 'paypal' }, section: sections[2] },
  ];
  cards.forEach(card => { card.classList = classes(); card.closest = () => card.section; });
  sections.forEach(section => { section.querySelector = selector => selector === '.cards' ? {} : cards.find(card => card.section === section && !card.classList.contains('hidden')); });
  const reset = { classList: classes(['filter-btn']), setAttribute() {} };
  const button = { classList: classes(['filter-btn']), setAttribute() {} };
  const paymentButton = { classList: classes(['filter-btn']), setAttribute() {} };
  const count = { classList: classes() };
  const empty = {};
  const document = {
    getElementById: id => ({ filterAll: reset, filterCount: count, 'cms-empty': empty })[id],
    querySelector: () => cards.find(card => !card.classList.contains('hidden')),
    querySelectorAll: selector => ({ '.card': cards, '.card:not(.hidden)': cards.filter(card => !card.classList.contains('hidden')), '.filter-btn': [reset, button, paymentButton], section: sections })[selector],
  };
  const context = { document, currentLang: 'en' };
  vm.runInNewContext(script, context);
  assert.equal(count.textContent, '2 items');
  context.setFilter(button, 'cat-ai-trainer');
  assert.equal(cards[0].classList.contains('hidden'), false);
  assert.equal(cards[1].classList.contains('hidden'), false);
  assert.equal(cards[2].classList.contains('hidden'), true);
  assert.equal(count.textContent, '1 of 2');
  assert.equal(sections[1].classList.contains('section-empty'), false);
  context.setFilter(paymentButton, 'paypal');
  assert.equal(cards[1].classList.contains('hidden'), true);
  assert.equal(cards[2].classList.contains('hidden'), false);
  assert.equal(count.textContent, '1 of 2');
  context.setFilter(reset, 'all');
  assert.equal(count.textContent, '2 items');
});

test('public rendering adds, moves, and removes cards without duplicates across languages', async () => {
  class Element {
    constructor(tag = 'div', className = '') {
      this.tagName = tag.toUpperCase(); this.className = className;
      this.dataset = {}; this.children = []; this.parentElement = null; this._text = '';
      this.listeners = {};
    }
    get classList() {
      return {
        contains: value => this.className.split(' ').includes(value),
        remove: value => { this.className = this.className.split(' ').filter(item => item !== value).join(' '); },
        toggle: (value, force) => {
          const classes = new Set(this.className.split(' ').filter(Boolean));
          if (force) classes.add(value); else classes.delete(value);
          this.className = [...classes].join(' ');
        },
      };
    }
    append(...nodes) {
      for (let node of nodes) {
        if (typeof node === 'string') { const text = new Element('#text'); text._text = node; node = text; }
        node.remove(); node.parentElement = this; this.children.push(node);
      }
    }
    prepend(node) { node.remove(); node.parentElement = this; this.children.unshift(node); }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
    before(node) { const parent = this.parentElement; node.remove(); node.parentElement = parent; parent.children.splice(parent.children.indexOf(this), 0, node); }
    replaceChildren(...nodes) { this.children.forEach(node => { node.parentElement = null; }); this.children = []; this._text = ''; this.append(...nodes); }
    set textContent(value) { this.replaceChildren(String(value)); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set innerHTML(value) { this.content = new Element('#fragment'); this.content._text = value; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
      if (selector.includes(' ')) {
        const [parent, ...rest] = selector.split(' ');
        return this.querySelectorAll(parent).flatMap(element => element.querySelectorAll(rest.join(' ')));
      }
      const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
      return descendants.filter(node => {
        if (selector === '*') return !node.tagName.startsWith('#');
        if (selector === '[data-cms-card]') return node.dataset.cmsCard !== undefined;
        if (selector === '[data-cms-pick]') return node.dataset.cmsPick !== undefined;
        if (selector === '[data-i18n]') return node.dataset.i18n !== undefined;
        if (selector.startsWith('.')) return selector.slice(1).split('.').every(value => node.classList.contains(value));
        return node.tagName === selector.toUpperCase();
      });
    }
  }
  const rootElement = new Element('body');
  const sections = {};
  for (const id of ['ai-trainer', 'games', 'top-picks']) {
    const section = new Element('section');
    section.id = id;
    const cards = new Element('div', 'cards');
    section.append(cards); rootElement.append(section); sections[id] = section;
  }
  const existing = new Element('div', 'card'); existing.dataset.cmsCard = 'existing';
  const top = new Element('div', 'card-top');
  top.append(new Element('div', 'card-name'), new Element('span', 'card-payout'));
  const description = new Element('div', 'card-desc'); description.dataset.i18n = 'existing-desc';
  const meta = new Element('div', 'card-meta'); meta.append(new Element('span', 'tag effort'));
  const oldCode = new Element('div', 'card-code');
  const links = new Element('div', 'card-links'); links.append(new Element('a', 'btn btn-primary'));
  existing.append(top, description, meta, oldCode, links);
  const deleted = new Element('div', 'card'); deleted.dataset.cmsCard = 'deleted';
  sections.games.querySelector('.cards').append(existing, deleted);
  const filter = new Element('button');
  let copied = '', filtered;
  const content = {
    topPicks: ['existing'],
    translations: {
      id: { 'effort-low': 'Usaha Rendah', 'existing-desc': 'Deskripsi lama', 'new-desc': 'Deskripsi baru' },
      en: { 'effort-low': 'Low Effort', 'existing-desc': 'Existing description', 'new-desc': 'New description' },
    },
    cards: {
      existing: { section: 'ai-trainer', name: { id: 'Platform uji', en: 'Test platform' }, description: 'existing-desc', payout: 'PayPal', effort: 'low', effortLabel: 'effort-low', payouts: 'paypal', code: '', links: [{ url: 'https://example.com/existing', label: { id: 'Daftar', en: 'Join' } }] },
      new: { section: 'games', name: { id: 'Baru <aman>', en: 'New platform' }, description: 'new-desc', payout: 'Crypto', effort: 'low', effortLabel: 'effort-low', payouts: 'crypto-pay', code: 'NEW-CODE', links: [{ url: 'https://example.com/new', label: { id: 'Gabung', en: 'Visit' } }] },
    },
    proof: {},
  };
  const listeners = {};
  const document = {
    documentElement: { lang: 'id' },
    querySelectorAll: selector => rootElement.querySelectorAll(selector),
    querySelector: selector => rootElement.querySelector(selector),
    getElementById: id => id === 'filterAll' ? filter : sections[id],
    createElement: tag => new Element(tag),
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'content.js'), 'utf8'), {
    document, window: { addEventListener(name, callback) { listeners[name] = callback; } },
    fetch: async () => ({ ok: true, json: async () => content }),
    copyCode: (button, code) => { copied = code; },
    currentFilter: 'cat-games', setFilter: (button, value) => { filtered = value; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deleted.parentElement, null);
  assert.equal(oldCode.parentElement, null);
  assert.equal(existing.parentElement, sections['ai-trainer'].querySelector('.cards'));
  assert.ok(existing.querySelector('.card-body'));
  assert.equal(existing.querySelector('.card-name').textContent, 'Platform uji');
  const pick = rootElement.querySelectorAll('[data-cms-pick]')[0];
  assert.equal(pick.parentElement, sections['top-picks'].querySelector('.cards'));
  assert.equal(pick.dataset.category, 'ai-trainer');
  assert.equal(pick.querySelector('.card-name').textContent, 'Platform uji');
  assert.equal(existing.querySelector('.tag.effort').textContent, 'Usaha Rendah');
  const added = rootElement.querySelectorAll('[data-cms-card]').find(element => element.dataset.cmsCard === 'new');
  assert.equal(added.parentElement, sections.games.querySelector('.cards'));
  assert.equal(added.querySelector('.card-name').textContent, 'Baru <aman>');
  assert.equal(added.querySelector('.card-desc').textContent, 'Deskripsi baru');
  assert.equal(added.querySelector('.card-links a').href, 'https://example.com/new');
  added.querySelector('.copy-btn').listeners.click();
  assert.equal(copied, 'NEW-CODE');
  assert.equal(filtered, 'cat-games');
  document.documentElement.lang = 'en';
  listeners['spawnvault:language']();
  assert.equal(rootElement.querySelectorAll('[data-cms-card]').length, 2);
  assert.equal(existing.querySelector('.card-name').textContent, 'Test platform');
  assert.equal(added.querySelector('.card-desc').textContent, 'New description');
  assert.equal(added.querySelector('.tag.effort').textContent, 'Low Effort');
  assert.equal(added.querySelector('.card-links a').textContent, 'Visit');
  assert.equal(rootElement.querySelectorAll('[data-cms-pick]').length, 1);
  assert.equal(pick.querySelector('.card-name').textContent, 'Test platform');
  content.cards.existing.payout = 'Wise / Transfer bank';
  content.cards.existing.section = 'games';
  listeners['spawnvault:language']();
  assert.equal(existing.querySelector('.card-payout').textContent, 'Wise / Transfer bank');
  assert.equal(pick.querySelector('.card-payout').textContent, 'Wise / Transfer bank');
  assert.equal(pick.dataset.category, 'games');
  content.topPicks = [];
  listeners['spawnvault:language']();
  assert.equal(rootElement.querySelectorAll('[data-cms-pick]').length, 0);
  assert.equal(rootElement.querySelectorAll('[data-cms-card]').length, 2);
  content.topPicks = ['existing'];
  delete content.cards.existing;
  listeners['spawnvault:language']();
  assert.equal(rootElement.querySelectorAll('[data-cms-pick]').length, 0);
  assert.equal(rootElement.querySelectorAll('[data-cms-card]').length, 1);
});
