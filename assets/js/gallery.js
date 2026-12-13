import { nextIndex, normalizeCategory, previousIndex } from './gallery-utils.mjs';
import { trackEvent } from './analytics.js';

const bookingOptions = new Map([
  ['nightlife', { service: 'Nightlife', label: 'Book nightlife coverage' }],
  ['portraits', { service: 'Portraits', label: 'Book a portrait session' }],
  ['music-artists', { service: 'Music / Artist Content', label: 'Book a music shoot' }],
  ['brand-lifestyle', { service: 'Brand + Lifestyle', label: 'Book a brand shoot' }]
]);

export function initGallery(root) {
  const grid = root?.querySelector('[data-gallery-grid]');
  if (!grid) return;
  const items = [...grid.querySelectorAll('a.gallery-item')].map((link) => ({
    link,
    image: link.querySelector('img'),
    category: link.querySelector('.gallery-meta b').textContent,
    alsoCategory: link.dataset.alsoCategory,
    label: link.getAttribute('aria-label'),
    caption: link.querySelector('.gallery-meta span').textContent,
  }));
  if (!items.length) return;
  const controls = root.querySelector('[data-gallery-controls]');
  const filters = [...root.querySelectorAll('[data-gallery-filter]')];
  const quote = root.querySelector('#galleryQuote');
  const lightbox = document.getElementById('lightbox');
  const lbImg = document.getElementById('lightboxImage');
  const lbCaption = document.getElementById('lightboxCaption');
  const close = document.getElementById('lightboxClose');
  const prev = document.getElementById('lightboxPrev');
  const next = document.getElementById('lightboxNext');
  let activeCategory = 'all';
  let visibleItems = items;
  let activeIndex = 0;
  let lastFocus = null;
  let touchStart = null;

  const displayCategory = (item) => item.alsoCategory && normalizeCategory(item.alsoCategory) === activeCategory
    ? item.alsoCategory : item.category;

  const selectCategory = (filter) => {
    const category = normalizeCategory(filter?.dataset.galleryFilter);
    if (category !== activeCategory) {
      activeCategory = category;
      visibleItems = category === 'all'
        ? items
        : items.filter((item) => normalizeCategory(item.category) === category ||
            normalizeCategory(item.alsoCategory) === category);
      for (const item of visibleItems) {
        if (!item.alsoCategory) continue;
        const label = displayCategory(item);
        item.link.querySelector('.gallery-meta b').textContent = label;
        if (item.label) item.link.setAttribute('aria-label', item.label.replace(item.category, label));
      }
      grid.replaceChildren(...visibleItems.map((item) => item.link));
    }
    filters.forEach((button) => button.setAttribute('aria-pressed', String(button === filter)));
    if (quote) {
      const option = bookingOptions.get(category);
      quote.href = option ? `booking.html?service=${encodeURIComponent(option.service)}` : 'booking.html';
      quote.textContent = option?.label || 'Request a Quote';
    }
    trackEvent('portfolio_view', { category: activeCategory, count: visibleItems.length });
  };

  const updateLightbox = () => {
    const item = visibleItems[activeIndex];
    if (!item || !lbImg) return;
    lbImg.src = item.link.href;
    lbImg.alt = item.image.alt;
    if (lbCaption) lbCaption.textContent = `${displayCategory(item)} — ${item.caption}`;
  };

  const openLightbox = (index, trigger) => {
    if (!lightbox) return;
    activeIndex = index;
    lastFocus = trigger || document.activeElement;
    updateLightbox();
    lightbox.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    close?.focus();
    trackEvent('lightbox_open', { category: visibleItems[index]?.category || 'portfolio' });
  };

  const closeLightbox = () => {
    if (!lightbox || lightbox.getAttribute('aria-hidden') === 'true') return;
    lightbox.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    lastFocus?.focus?.();
  };

  const step = (direction) => {
    activeIndex = direction > 0
      ? nextIndex(activeIndex, visibleItems.length)
      : previousIndex(activeIndex, visibleItems.length);
    if (activeIndex >= 0) updateLightbox();
  };

  filters.forEach((filter) => {
    filter.addEventListener('click', () => {
      selectCategory(filter);
      // Keep the selection shareable without forcing an anchor scroll or filling Back history.
      const fragment = filter.dataset.galleryFragment;
      if (fragment && window.location.hash !== '#' + fragment) {
        history.replaceState(history.state, '', '#' + fragment);
      }
      trackEvent('portfolio_category_click', { category: activeCategory });
    });
  });

  if (lightbox && lbImg) {
    items.forEach((item) => {
      item.link.setAttribute('aria-haspopup', 'dialog');
      item.link.addEventListener('click', (event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openLightbox(visibleItems.indexOf(item), item.link);
      });
    });
  }

  close?.addEventListener('click', closeLightbox);
  prev?.addEventListener('click', () => step(-1));
  next?.addEventListener('click', () => step(1));
  lightbox?.addEventListener('click', (event) => { if (event.target === lightbox) closeLightbox(); });
  lightbox?.addEventListener('touchstart', (event) => {
    touchStart = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  lightbox?.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
  lightbox?.addEventListener('touchend', (event) => {
    const start = touchStart;
    touchStart = null;
    const end = event.changedTouches[0];
    if (!start || !end || end.identifier !== start.identifier || event.touches.length) return;
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.25) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (!lightbox || lightbox.getAttribute('aria-hidden') !== 'false') return;
    if (event.key === 'Escape') closeLightbox();
    if (event.key === 'ArrowRight') step(1);
    if (event.key === 'ArrowLeft') step(-1);
    if (event.key === 'Tab') {
      const controls = [close, prev, next].filter(Boolean);
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  const filterFromFragment = () => filters.find((filter) => filter.dataset.galleryFragment === window.location.hash.slice(1));
  window.addEventListener('hashchange', () => {
    const filter = filterFromFragment();
    if (filter) selectCategory(filter);
  });
  selectCategory(filterFromFragment() || filters[0]);
  if (controls) controls.hidden = false;
}

function legacyCard(item) {
  const caption = item.caption || 'Hynoe Flicks';
  const category = item.category || 'Portfolio';
  const link = document.createElement('a');
  link.className = 'gallery-item';
  link.href = item.large || item.card || item.thumb;
  link.setAttribute('aria-label', `Open ${caption} ${category}`);
  const image = document.createElement('img');
  image.src = item.card || item.large || item.thumb;
  image.alt = item.alt || caption;
  image.loading = 'lazy';
  image.decoding = 'async';
  const meta = document.createElement('span');
  meta.className = 'gallery-meta';
  const captionLabel = document.createElement('span');
  captionLabel.textContent = caption;
  const categoryLabel = document.createElement('b');
  categoryLabel.textContent = category;
  meta.append(captionLabel, ' ', categoryLabel);
  link.append(image, meta);
  return link;
}

async function bootGallery(root) {
  const grid = root?.querySelector('[data-gallery-grid]');
  if (!grid) return;

  // An older homepage can still request this module by its unversioned URL.
  if (!grid.childElementCount && !root.querySelector('[data-gallery-controls]')) {
    try {
      const response = await fetch('assets/data/portfolio.json', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Portfolio request failed: ${response.status}`);
      const items = await response.json();
      grid.replaceChildren(...items.map(legacyCard));
    } catch (error) {
      console.error(error);
      const message = document.createElement('div');
      message.className = 'gallery-empty';
      message.textContent = 'Portfolio is being refreshed. You can still request a quote or contact Hynoe Flicks directly.';
      grid.replaceChildren(message);
      return;
    }
  }
  initGallery(root);
}

bootGallery(document.querySelector('[data-gallery]'));
