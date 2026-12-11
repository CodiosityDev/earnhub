/* Home banner: Codiosity's latest works + an ad slot.
   Swipe on phones (native scroll-snap), drag with a mouse, dots on any screen. Turns by itself slowly,
   but stops for good once someone swipes or clicks, pauses while hovered, focused or off screen, and
   never moves for people who asked for reduced motion.
   The slides in index.html are the fallback. /api/codiosity-works/ reads codiosity.com/feed.xml on
   the server; every work slide then takes its picture, text and link straight from Codiosity. */
(() => {
  const root = document.querySelector('.promo-wrap');
  const track = root && root.querySelector('.promo-track');
  const dots = root && root.querySelector('.promo-dots');
  if (!track || !dots) return;

  const AUTOPLAY_MS = 7000;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lang = () => (document.documentElement.lang === 'id' ? 'id' : 'en');
  const slides = () => Array.from(track.children);
  let active = 0, stopped = false, paused = false, visible = false;

  /* ── carousel ── */
  function go(index, byUser = true) {
    const count = slides().length;
    if (!count) return;
    if (byUser) stopped = true;
    track.scrollTo({ left: ((index + count) % count) * track.clientWidth, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  function markActive() {
    Array.from(dots.children).forEach((dot, index) => {
      if (index === active) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
  }

  function labelDots() {
    const id = lang() === 'id';
    const list = slides();
    Array.from(dots.children).forEach((dot, index) => {
      const title = list[index]?.querySelector('.promo-title')?.textContent || '';
      dot.setAttribute('aria-label', (id ? 'Tampilkan ' : 'Show ') + (index + 1) + ': ' + title);
    });
    root.setAttribute('aria-label', id ? 'Sorotan Codiosity dan iklan' : 'Codiosity highlights and ads');
  }

  function renderDots() {
    const count = slides().length;
    dots.replaceChildren();
    if (count < 2) return;
    for (let index = 0; index < count; index++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'promo-dot';
      dot.addEventListener('click', () => go(index));
      dots.append(dot);
    }
    labelDots();
    markActive();
  }

  let ticking = false;
  track.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const next = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      if (next !== active) { active = next; markActive(); }
    });
  }, { passive: true });

  track.addEventListener('touchstart', () => { stopped = true; }, { passive: true });
  root.addEventListener('mouseenter', () => { paused = true; });
  root.addEventListener('mouseleave', () => { paused = false; });
  root.addEventListener('focusin', () => { paused = true; });
  root.addEventListener('focusout', () => { paused = false; });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => { visible = entries[0].isIntersecting; }).observe(root);
  } else {
    visible = true;
  }
  if (!reduceMotion) {
    setInterval(() => {
      if (stopped || paused || !visible || document.hidden || slides().length < 2) return;
      go(active + 1, false);
    }, AUTOPLAY_MS);
  }

  /* Mouse drag (touch screens already swipe natively). A drag of more than a few pixels is not a click. */
  let drag = null, moved = false;
  track.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    stopped = true;
    moved = false;
    drag = { x: event.clientX, left: track.scrollLeft };
  });
  track.addEventListener('pointermove', event => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    if (!moved && Math.abs(dx) > 6) {
      moved = true;
      track.classList.add('is-dragging');
      track.setPointerCapture(event.pointerId);
    }
    if (moved) track.scrollLeft = drag.left - dx;
  });
  function endDrag() {
    if (!drag) return;
    const start = drag;
    drag = null;
    if (!moved) return;
    track.classList.remove('is-dragging');
    const width = Math.max(1, track.clientWidth);
    const from = Math.round(start.left / width);
    const dx = track.scrollLeft - start.left;
    const count = slides().length;
    go(Math.min(count - 1, Math.max(0, Math.abs(dx) > width * 0.15 ? from + Math.sign(dx) : from)));
    // The click that ends a drag arrives after pointerup: ignore it, then accept clicks again.
    setTimeout(() => { moved = false; }, 0);
  }
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
  track.addEventListener('click', event => {
    if (moved) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  track.addEventListener('dragstart', event => event.preventDefault());

  /* ── language: links, and the texts of works that came from the feed ── */
  function applyLang() {
    const current = lang();
    slides().forEach(slide => {
      const href = slide.dataset['href' + (current === 'id' ? 'Id' : 'En')];
      if (href) slide.href = href;
      const text = slide.dataset['text' + (current === 'id' ? 'Id' : 'En')];
      if (text !== undefined) slide.querySelector('.promo-text').textContent = text;
    });
    labelDots();
  }
  window.addEventListener('spawnvault:language', applyLang);

  /* ── newest works from Codiosity ── */
  function codiosityUrl(value) {
    if (typeof value !== 'string' || value.length > 300) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === 'codiosity.com' && !url.username && !url.password;
    } catch (_) { return false; }
  }
  const imageUrl = value => typeof value === 'string'
    && /^https:\/\/codiosity\.com\/img\/r\/[a-z0-9-]+\.[a-f0-9]+-(?:768|1080)\.webp$/.test(value);
  const plainText = value => typeof value === 'string' && value.length <= 400;

  // Fills a slide with a work from the feed. The picture is loaded from codiosity.com, so a new banner
  // there shows here too. Changing src keeps the old picture on screen until the new one has loaded.
  function fillWork(slide, work) {
    slide.dataset.hrefId = work.href.id;
    slide.dataset.hrefEn = work.href.en;
    slide.dataset.textId = work.text.id;
    slide.dataset.textEn = work.text.en;
    slide.querySelector('.promo-title').textContent = work.name;
    // The eyebrow and button keep data-i18n, so the page's language switch still covers them.
    slide.querySelector('.promo-text').removeAttribute('data-i18n');
    let image = slide.querySelector('.promo-image');
    if (work.image && imageUrl(work.image.small) && imageUrl(work.image.large)) {
      if (!image) {
        image = document.createElement('img');
        image.className = 'promo-image';
        image.width = 768; image.height = 512;
        image.loading = 'lazy'; image.decoding = 'async';
        image.sizes = '(min-width: 720px) 330px, 42vw';
        slide.prepend(image);
      }
      image.src = work.image.small;
      image.srcset = work.image.small + ' 768w, ' + work.image.large + ' 1080w';
      image.alt = work.name + ' banner';
      slide.classList.remove('is-plain');
    } else {
      if (image) image.remove();
      slide.classList.add('is-plain');
    }
  }

  function useWorks(works) {
    if (!Array.isArray(works)) return;
    const fresh = works.filter(work => work && typeof work.name === 'string' && work.name && work.name.length <= 80
      && codiosityUrl(work.href?.id) && codiosityUrl(work.href?.en)
      && plainText(work.text?.id) && plainText(work.text?.en))
      .filter((work, index, list) => list.findIndex(other => other.href.id === work.href.id) === index).slice(0, 3);
    const current = Array.from(track.querySelectorAll('[data-work]'));
    if (!fresh.length || !current.length) return;
    const sameWorks = current.map(slide => slide.dataset.hrefId).join('|') === fresh.map(work => work.href.id).join('|');
    // A work that is already on the page keeps its slide, so nothing moves; a new one is cloned from the first slide.
    const existing = new Map(current.map(slide => [slide.dataset.hrefId, slide]));
    const built = fresh.map(work => existing.get(work.href.id) || current[0].cloneNode(true));
    built.forEach((slide, index) => fillWork(slide, fresh[index]));
    if (!sameWorks) {
      current.forEach(slide => { if (!built.includes(slide)) slide.remove(); });
      track.prepend(...built);
      track.scrollLeft = 0;
      active = 0;
      renderDots();
    }
    applyLang();
  }

  renderDots();
  applyLang();
  // Folder address: Cloudflare blocks addresses that end in .php.
  fetch('/api/codiosity-works/', { credentials: 'omit' })
    .then(response => (response.ok ? response.json() : null))
    .then(data => { if (data) useWorks(data.works); })
    .catch(() => { /* keep the slides already on the page */ });
})();
