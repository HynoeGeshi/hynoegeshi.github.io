// The first portrait stays visible without scripting or if the next photo fails.
const hero = document.querySelector('.hero');
const controls = hero.querySelector('.frames');
const frames = [...controls.querySelectorAll('[data-frame-id]')];
const media = hero.querySelector('.hero-media');
const message = document.getElementById('frameStatus');
const number = document.getElementById('frameNumber');
const name = document.getElementById('frameName');
const formatNumber = value => String(value).padStart(2, '0');
let selected = 0;
let current = 0;
let request = 0;

async function showFrame(index) {
  const id = ++request;
  selected = (index + frames.length) % frames.length;
  message.textContent = '';
  if (current === selected) return;

  const button = frames[selected];
  const frame = button.dataset.frameId;
  const image = new Image();
  const base = 'assets/img/portfolio/';
  const collection = width => base + width + '/' + frame + '.webp';
  image.sizes = media.firstElementChild.sizes;
  image.srcset = collection('thumb') + ' 640w, ' + collection('card') + ' 1280w, ' + collection('large') + ' 2200w';
  image.src = collection('card');
  image.alt = button.dataset.description;

  try {
    await image.decode();
  } catch {
    if (request === id) {
      selected = current;
      message.textContent = 'Photo unavailable. Try again or view the portfolio.';
    }
    return;
  }
  if (request !== id) return;
  current = selected;
  media.replaceChildren(image);
  hero.dataset.frame = frame;
  number.textContent = formatNumber(current + 1);
  name.textContent = button.dataset.title;
  frames.forEach((item, i) => item.setAttribute('aria-pressed', String(current === i)));
}

frames.forEach((frame, index) => frame.addEventListener('click', () => showFrame(index)));
controls.querySelectorAll('[data-step]').forEach(button => {
  button.addEventListener('click', () => showFrame(selected + Number(button.dataset.step)));
});
controls.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  showFrame(selected + (event.key === 'ArrowLeft' ? -1 : 1));
  if (frames.includes(event.target)) frames[selected].focus();
});
controls.hidden = false;
