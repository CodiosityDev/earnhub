const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('card Prove combines category and card evidence safely and follows edits and language', async () => {
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase(); this.className = ''; this.dataset = {};
      this.children = []; this.parentElement = null; this._text = ''; this.listeners = {}; this.attrs = {};
    }
    get classList() {
      return {
        contains: value => this.className.split(' ').includes(value),
        remove: value => { this.className = this.className.split(' ').filter(item => item !== value).join(' '); },
        toggle: (value, force) => {
          const values = new Set(this.className.split(' ').filter(Boolean));
          if (force) values.add(value); else values.delete(value);
          this.className = [...values].join(' ');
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
    setAttribute(name, value) { this.attrs[name] = String(value); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    showModal() { this.open = true; }
    close() { this.open = false; this.listeners.close?.(); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
      if (selector.includes(' ')) {
        const [first, ...rest] = selector.split(' ');
        return this.querySelectorAll(first).flatMap(node => node.querySelectorAll(rest.join(' ')));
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
  const body = new Element('body');
  const sections = {};
  for (const id of ['ai-trainer', 'games', 'top-picks']) {
    const section = new Element('section'); section.id = id;
    const cards = new Element('div'); cards.className = 'cards';
    section.append(cards); body.append(section); sections[id] = section;
  }
  const makeCard = section => ({ section, name: { id: 'Kartu uji', en: 'Test card' }, description: 'description', payout: 'PayPal', effort: 'low', payouts: 'paypal', code: '', links: [{ url: 'https://example.com/platform', label: { id: 'Daftar', en: 'Join' } }] });
  const common = { title: { id: 'Judul <aman>', en: 'Shared proof' }, note: { id: 'Catatan <img src=x>', en: 'Shared note' } };
  const data = {
    translations: { id: { description: 'Deskripsi' }, en: { description: 'Description' } },
    cards: { alpha: makeCard('ai-trainer'), beta: makeCard('ai-trainer'), unrelated: makeCard('games') },
    proof: { url: 'https://example.com/legacy', label: { id: 'Label bukti lama', en: 'Custom legacy label' }, note: { id: 'Bukti lama', en: 'Legacy proof' } },
    paymentProofs: {
      both: { ...common, type: 'link', url: 'https://example.com/shared', card: 'alpha', section: 'ai-trainer' },
      photo: { ...common, type: 'image', url: '/api/proof-image.php?file=' + 'a'.repeat(32) + '.png', card: 'alpha', section: '' },
      unsafeLink: { ...common, type: 'link', url: 'javascript:alert(1)', card: 'alpha', section: '' },
      credentialLink: { ...common, type: 'link', url: 'https://user:password@example.com/', card: 'alpha', section: '' },
      remoteImage: { ...common, type: 'image', url: 'https://example.com/photo.png', card: 'alpha', section: '' },
      traversal: { ...common, type: 'image', url: '/api/proof-image.php?file=../../config.json', card: 'alpha', section: '' },
    },
  };
  const events = {};
  const document = {
    body, documentElement: { lang: 'id' }, createElement: tag => new Element(tag),
    querySelectorAll: selector => body.querySelectorAll(selector), querySelector: selector => body.querySelector(selector),
    getElementById: id => sections[id] || body.querySelectorAll('*').find(node => node.id === id),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8'), {
    URL, document, window: { addEventListener: (name, callback) => { events[name] = callback; } },
    fetch: async () => ({ ok: true, json: async () => data }),
  });
  await new Promise(resolve => setImmediate(resolve));
  const card = key => body.querySelectorAll('[data-cms-card]').find(node => node.dataset.cmsCard === key);
  assert.equal(body.querySelectorAll('.card-prove').length, 2);
  assert.equal(card('unrelated').querySelector('.card-prove'), null);
  assert.equal(card('alpha').querySelector('.card-prove').textContent, 'Prove');
  assert.equal(card('alpha').querySelector('.card-prove').attrs['aria-haspopup'], 'dialog');
  card('alpha').querySelector('.card-prove').listeners.click();
  const dialog = document.getElementById('payment-proofs');
  assert.equal(dialog.open, true);
  assert.equal(dialog.attrs['aria-labelledby'], 'payment-proofs-title');
  assert.equal(dialog.querySelectorAll('.proof-entry').length, 2, 'both target scopes must not duplicate an entry');
  assert.equal(dialog.querySelectorAll('img').length, 1, 'untrusted image paths are not rendered');
  assert.equal(dialog.querySelector('h3').textContent, 'Judul <aman>');
  assert.equal(dialog.querySelector('p').textContent, 'Catatan <img src=x>');
  assert.equal(dialog.querySelector('.proof-source-link').href, 'https://example.com/shared');
  assert.equal(dialog.querySelector('.proof-source-link').rel, 'noopener noreferrer');
  const photo = dialog.querySelector('img');
  assert.equal(photo.loading, 'lazy');
  assert.equal(photo.src, '/api/proof-image/?file=' + 'a'.repeat(32) + '.png', 'photos load through the folder address Cloudflare allows');
  assert.equal(dialog.querySelector('.proof-image-link').href, photo.src);
  assert.equal(photo.alt, 'Judul <aman>');
  photo.listeners.error();
  assert.equal(dialog.querySelector('.proof-image-link').hidden, true);
  assert.equal(dialog.querySelector('.proof-image-error').hidden, false);

  document.documentElement.lang = 'en'; events['spawnvault:language']();
  assert.equal(body.querySelectorAll('.card-prove').length, 2);
  assert.equal(dialog.querySelectorAll('.proof-entry').length, 2);
  assert.equal(dialog.querySelector('h2').textContent, 'Payment proof: Test card');
  assert.equal(dialog.querySelector('h3').textContent, 'Shared proof');
  assert.equal(dialog.querySelector('.proof-close').textContent, 'Close');
  data.cards.beta.section = 'games'; events['spawnvault:language']();
  assert.equal(card('beta').querySelector('.card-prove'), null, 'moving a card removes inherited evidence');
  assert.equal(card('alpha').querySelectorAll('.card-prove').length, 1);

  data.paymentProofs = {}; events['spawnvault:language']();
  assert.equal(body.querySelectorAll('.card-prove').length, 0, 'explicit empty collection does not restore legacy proof');
  assert.equal(dialog.open, false);
  delete data.paymentProofs; events['spawnvault:language']();
  assert.equal(body.querySelectorAll('.card-prove').length, 1, 'old content retains legacy AI Trainer proof');
  card('alpha').querySelector('.card-prove').listeners.click();
  assert.equal(dialog.querySelectorAll('.proof-entry').length, 1);
  assert.equal(dialog.querySelector('.proof-source-link').href, 'https://example.com/legacy');
  assert.equal(dialog.querySelector('h3').textContent, 'Custom legacy label');
  dialog.querySelector('.proof-close').listeners.click();
  assert.equal(dialog.open, false);
  card('alpha').querySelector('.card-prove').listeners.click();
  delete data.cards.alpha; events['spawnvault:language']();
  assert.equal(dialog.open, false);
  assert.equal(body.querySelectorAll('.card-prove').length, 0);
  data.topPicks = ['unrelated'];
  data.paymentProofs = { selected: { ...common, type: 'link', url: 'https://example.com/selected', card: '', section: 'top-picks' } };
  events['spawnvault:language']();
  assert.equal(body.querySelectorAll('.card-prove').length, 2, 'Top Picks evidence follows the same card in both places');
  const pick = body.querySelectorAll('[data-cms-pick]')[0];
  pick.querySelector('.card-prove').listeners.click();
  assert.equal(dialog.querySelectorAll('.proof-entry').length, 1);
  assert.equal(dialog.querySelector('.proof-source-link').href, 'https://example.com/selected');
  data.topPicks = [];
  events['spawnvault:language']();
  assert.equal(body.querySelectorAll('[data-cms-pick]').length, 0);
  assert.equal(body.querySelectorAll('.card-prove').length, 0);
  assert.equal(dialog.open, false);
});
