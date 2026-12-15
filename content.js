(() => {
  let content;
  let proofDialog;
  let activeProofCard;

  function proofsForCard(key, card) {
    const proofs = Object.prototype.hasOwnProperty.call(content, 'paymentProofs') ? content.paymentProofs : {
      'legacy-ai-trainer': { type: 'link', url: content.proof?.url, title: content.proof?.label || { id: 'Bukti pembayaran AI Trainer', en: 'AI Trainer payment proof' }, note: content.proof?.note, card: '', section: 'ai-trainer' },
    };
    return Object.values(proofs || {}).filter(proof => {
      const selectedProof = proof?.section === 'top-picks' && (content.topPicks || []).includes(key);
      if (!proof || (proof.card !== key && (!proof.section || proof.section !== card.section) && !selectedProof)) return false;
      if (proof.type === 'image') return /^\/api\/proof-image\.php\?file=[a-f0-9]{32}\.(jpg|png|webp)$/.test(proof.url);
      if (proof.type !== 'link' || typeof proof.url !== 'string') return false;
      try {
        const url = new URL(proof.url);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch (_) { return false; }
    });
  }

  function renderProofDialog(lang) {
    if (!activeProofCard || !proofDialog) return;
    const card = content.cards[activeProofCard];
    const proofs = card ? proofsForCard(activeProofCard, card) : [];
    if (!proofs.length) {
      proofDialog.close();
      activeProofCard = null;
      return;
    }
    proofDialog.querySelector('h2').textContent = (lang === 'id' ? 'Bukti pembayaran: ' : 'Payment proof: ') + card.name[lang];
    proofDialog.querySelector('.proof-close').textContent = lang === 'id' ? 'Tutup' : 'Close';
    const list = proofDialog.querySelector('.proof-list');
    list.replaceChildren();
    proofs.forEach(proof => {
      const item = document.createElement('article');
      item.className = 'proof-entry';
      const title = document.createElement('h3');
      title.textContent = proof.title?.[lang] || proof.title?.id || (lang === 'id' ? 'Bukti pembayaran' : 'Payment proof');
      item.append(title);
      const note = proof.note?.[lang] || proof.note?.id;
      if (note) {
        const description = document.createElement('p');
        description.textContent = note;
        item.append(description);
      }
      const link = document.createElement('a');
      // Saved photos keep their /api/proof-image.php address; open them through the folder address Cloudflare allows.
      const address = proof.type === 'image' ? proof.url.replace('/api/proof-image.php?', '/api/proof-image/?') : proof.url;
      link.href = address;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (proof.type === 'image') {
        const image = document.createElement('img');
        image.src = address;
        image.alt = title.textContent;
        image.loading = 'lazy';
        image.decoding = 'async';
        link.className = 'proof-image-link';
        link.setAttribute('aria-label', (lang === 'id' ? 'Buka foto: ' : 'Open photo: ') + title.textContent);
        link.append(image);
        const unavailable = document.createElement('p');
        unavailable.className = 'proof-image-error';
        unavailable.hidden = true;
        unavailable.textContent = lang === 'id' ? 'Foto tidak tersedia. Muat ulang halaman lalu coba lagi.' : 'Photo unavailable. Reload the page and try again.';
        image.addEventListener('error', () => { link.hidden = true; unavailable.hidden = false; });
        item.append(link, unavailable);
      } else {
        link.className = 'proof-source-link';
        link.textContent = lang === 'id' ? 'Lihat bukti pembayaran' : 'View payment proof';
        item.append(link);
      }
      list.append(item);
    });
  }

  function openProofs(key) {
    activeProofCard = key;
    if (!proofDialog) {
      proofDialog = document.createElement('dialog');
      proofDialog.id = 'payment-proofs';
      proofDialog.className = 'proof-dialog';
      proofDialog.setAttribute('aria-labelledby', 'payment-proofs-title');
      proofDialog.setAttribute('data-lenis-prevent', '');
      const header = document.createElement('div');
      header.className = 'proof-dialog-header';
      const title = document.createElement('h2');
      title.id = 'payment-proofs-title';
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'proof-close';
      close.addEventListener('click', () => proofDialog.close());
      header.append(title, close);
      const list = document.createElement('div');
      list.className = 'proof-list';
      proofDialog.append(header, list);
      proofDialog.addEventListener('close', () => { activeProofCard = null; });
      proofDialog.addEventListener('click', event => { if (event.target === proofDialog) proofDialog.close(); });
      document.body.append(proofDialog);
    }
    renderProofDialog(document.documentElement.lang === 'id' ? 'id' : 'en');
    if (activeProofCard && !proofDialog.open) proofDialog.showModal();
  }

  function renderProofButton(element, key, card, lang) {
    const proofs = proofsForCard(key, card);
    let button = element.querySelector('.card-prove');
    element.classList.toggle('has-payment-proof', proofs.length > 0);
    if (!proofs.length) {
      if (button) button.remove();
      return;
    }
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'card-prove';
      button.textContent = 'Prove';
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', 'payment-proofs');
      button.addEventListener('click', () => openProofs(key));
      element.prepend(button);
    }
    button.setAttribute('aria-label', (lang === 'id' ? 'Bukti pembayaran: ' : 'Payment proof: ') + card.name[lang]);
  }

  function richText(element, value) {
    const template = document.createElement('template');
    template.innerHTML = value;
    template.content.querySelectorAll('*').forEach(node => {
      if (!['STRONG', 'EM', 'B', 'BR'].includes(node.tagName)) {
        node.replaceWith(document.createTextNode(node.textContent));
      } else {
        Array.from(node.attributes).forEach(attribute => node.removeAttribute(attribute.name));
      }
    });
    element.replaceChildren(template.content);
  }

  function createCard(key, card, isPick = false) {
    const element = document.createElement('div');
    element.className = 'card';
    if (isPick) element.dataset.cmsPick = key;
    else element.dataset.cmsCard = key;
    const body = document.createElement('div');
    body.className = 'card-body';
    const top = document.createElement('div');
    top.className = 'card-top';
    const name = document.createElement('div');
    name.className = 'card-name';
    const payout = document.createElement('span');
    payout.className = 'card-payout';
    top.append(name, payout);
    const description = document.createElement('div');
    description.className = 'card-desc';
    description.dataset.i18n = card.description;
    const meta = document.createElement('div');
    meta.className = 'card-meta';
    const effort = document.createElement('span');
    effort.className = 'tag effort';
    meta.append(effort);
    body.append(top, description, meta);
    const links = document.createElement('div');
    links.className = 'card-links';
    card.links.forEach(() => {
      const link = document.createElement('a');
      link.className = 'btn btn-primary';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      links.append(link);
    });
    element.append(body, links);
    return element;
  }

  function applyContent() {
    if (!content) return;
    const lang = document.documentElement.lang === 'id' ? 'id' : 'en';
    document.querySelectorAll('[data-i18n]').forEach(element => {
      const value = content.translations[lang][element.dataset.i18n];
      if (typeof value === 'string') richText(element, value);
    });
    const elements = new Map();
    document.querySelectorAll('[data-cms-card]').forEach(element => {
      if (!content.cards[element.dataset.cmsCard]) element.remove();
      else elements.set(element.dataset.cmsCard, element);
    });
    const selectedPicks = [...new Set(content.topPicks || [])].filter(key => content.cards[key]);
    const pickElements = new Map();
    document.querySelectorAll('[data-cms-pick]').forEach(element => {
      if (!selectedPicks.includes(element.dataset.cmsPick)) element.remove();
      else pickElements.set(element.dataset.cmsPick, element);
    });
    const placements = Object.entries(content.cards).map(([key, card]) => ({ key, card, isPick: false }));
    selectedPicks.forEach(key => placements.push({ key, card: content.cards[key], isPick: true }));
    placements.forEach(({ key, card, isPick }) => {
      const target = document.getElementById(isPick ? 'top-picks' : card.section)?.querySelector('.cards');
      if (!target) return;
      const element = (isPick ? pickElements : elements).get(key) || createCard(key, card, isPick);
      if (element.parentElement !== target) target.append(element);
      element.dataset.category = card.section;
      if (isPick) {
        element.classList.toggle('star-card', true);
        let badge = element.querySelector('.card-badge-label');
        if (!badge) {
          badge = document.createElement('div');
          badge.className = 'card-badge-label';
          element.prepend(badge);
        }
        badge.className = 'card-badge-label';
        badge.textContent = content.translations[lang]['badge-top-pick'] || (lang === 'id' ? 'Pilihan Terbaik' : 'Top Pick');
      }
      element.classList.toggle('ai-card', card.section === 'ai-trainer');
      let body = element.querySelector('.card-body');
      if (card.section === 'ai-trainer' && !body) {
        body = document.createElement('div');
        body.className = 'card-body';
        Array.from(element.children).forEach(child => {
          if (!child.classList.contains('card-links') && !child.classList.contains('card-prove')) body.append(child);
        });
        element.prepend(body);
      }
      element.querySelector('.card-name').textContent = card.name[lang];
      element.querySelector('.card-payout').textContent = card.payout;
      richText(element.querySelector('.card-desc'), content.translations[lang][card.description]);
      element.dataset.effort = card.effort;
      element.dataset.payout = card.payouts;
      if (card.effortLabel) {
        const effort = element.querySelector('.tag.effort');
        if (effort) effort.textContent = content.translations[lang][card.effortLabel];
      }
      element.querySelectorAll('.card-links a').forEach((link, index) => {
        const item = card.links[index];
        if (!item || !/^https:\/\//i.test(item.url)) return;
        link.href = item.url;
        link.textContent = item.label[lang];
      });
      let code = element.querySelector('.card-code');
      if (code && !card.code) {
        code.remove();
        code = null;
      }
      if (card.code && !code) {
        code = document.createElement('div');
        code.className = 'card-code';
        if (body) body.append(code);
        else element.querySelector('.card-links').before(code);
      }
      if (code) {
        if (body && code.parentElement !== body) body.append(code);
        const value = document.createElement('span');
        value.className = 'code-val';
        value.textContent = card.code;
        const button = document.createElement('button');
        button.className = 'copy-btn';
        button.type = 'button';
        button.textContent = lang === 'id' ? 'Salin' : 'Copy';
        button.addEventListener('click', () => copyCode(button, card.code));
        code.replaceChildren(lang === 'id' ? 'Kode: ' : 'Code: ', value, button);
      }
      renderProofButton(element, key, card, lang);
    });
    renderProofDialog(lang);
    // Reapply the current filter after its metadata changes, without toggling it off.
    if (typeof setFilter === 'function' && typeof currentFilter !== 'undefined') {
      const active = document.querySelector('.filter-btn.active');
      if (active) active.classList.remove('active');
      setFilter(active || document.getElementById('filterAll'), currentFilter);
    }
  }

  window.addEventListener('spawnvault:language', applyContent);
  async function loadContent() {
    // Folder address: Cloudflare blocks addresses that end in .php.
    for (const url of ['/api/content/', 'data/content.default.json']) {
      try {
        // no-cache: always ask the server, but an unchanged copy comes back as a body-less 304.
        const response = await fetch(url, { cache: 'no-cache', credentials: 'omit' });
        if (!response.ok) continue;
        const data = await response.json();
        if (!data.translations?.id || !data.translations?.en || !data.cards || !data.proof) continue;
        content = data;
        applyContent();
        return;
      } catch (_) { /* Keep the published HTML usable when CMS is unavailable. */ }
    }
  }
  loadContent();
})();
