const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'../..');
const pages=['index.html','booking.html','nightlife-photographer-chicago.html','portrait-photographer-chicago.html','event-photographer-chicago.html','music-photographer-chicago.html','brand-photographer-chicago.html','photo-editing-retouching.html'];
const artifactDir = resolve(process.env.FLICKS_QA_DIR || resolve(root, '.qa-artifacts'));
await mkdir(artifactDir, { recursive: true });
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.css':'text/css','.svg':'image/svg+xml','.jpg':'image/jpeg','.webp':'image/webp','.webmanifest':'application/manifest+json','.woff2':'font/woff2'};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    const providerMock = url.pathname === '/booking.html' && url.searchParams.get('test-site-send') === 'enabled';
    res.writeHead(200, {'Content-Type':mime[extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
    res.end(providerMock ? data.toString().replace('data-site-send="paused"', 'data-site-send="enabled"') : data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE_PATH || undefined,args:['--disable-gpu']});
const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
const errors=[],results=[],links=new Set(),buttons=new Set();
context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
await context.route('**/*', route => new URL(route.request().url()).origin === base && route.request().method() === 'GET' ? route.continue() : route.abort());
await context.route('https://cdn.jsdelivr.net/**',r=>r.fulfill({contentType:'text/javascript',body:'window.emailjs={init(){},async send(...args){window.qaSends.push(args);if(window.qaMode==="fail")throw new Error("Expected simulated provider failure");if(window.qaMode==="wait")await new Promise(r=>window.qaRelease=r);return {status:200};}};'}));
await context.addInitScript(()=>{window.qaSends=[];window.qaMode='success';window.qaEvents=[];window.addEventListener('hynoe:analytics',e=>qaEvents.push(e.detail));});
const page=await context.newPage();
await mkdir(resolve(artifactDir,'screenshots'),{recursive:true});
async function check(name,fn){try{await fn();results.push({name,pass:true});}catch(e){results.push({name,pass:false,error:e.message});}}
async function go(path){const r=await page.goto(new URL(path,base).href);assert.equal(r.status(),200);await page.waitForFunction(()=>document.getElementById('navToggle')?.getAttribute('aria-controls')==='mobileNav');}
async function readyForReview(){await go('/booking.html?service=Nightlife&test-site-send=enabled');await page.locator('#dateRange').fill('November 20');await page.locator('#location').fill('Chicago');await page.locator('.booking-step.active [data-next]').click();await page.locator('#details').fill('Private website QA. No real inquiry.');await page.locator('#references').fill('https://example.com/moodboard');await page.locator('#budgetNote').fill('500 dollars');await page.locator('.booking-step.active [data-next]').click();await page.locator('#name').fill('Website QA');await page.locator('#email').fill('qa@example.invalid');await page.locator('.booking-step.active [data-next]').click();await page.waitForTimeout(1900);}
try{
  await check('both brand font families load from the site',async()=>{
    await go('/');
    const fonts = await page.evaluate(async () => {
      const loaded = await Promise.all([
        document.fonts.load('400 16px Manrope', 'Chicago'),
        document.fonts.load('700 32px "Playfair Display"', 'Hynoe Flicks')
      ]);
      return loaded.map(faces => faces.some(face => face.status === 'loaded'));
    });
    assert.deepEqual(fonts, [true, true]);
  });
  await check('Service copy and quote links remain readable with 200% text at 320px', async () => {
    await page.setViewportSize({ width: 320, height: 900 });
    const services = pages.filter(path => path !== 'index.html' && path !== 'booking.html');
    for (const path of services) {
      await go('/' + path);
      await page.addStyleTag({ content: 'html { font-size: 32px !important; }' });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const layout = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        clipped: [...document.querySelectorAll('main h1, main h2, main h3, main p, main .button')]
          .filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2)
          .map(element => element.textContent.trim())
      }));
      assert.equal(layout.overflow, false, path + ' has horizontal overflow at 200% text');
      assert.deepEqual(layout.clipped, [], path + ' clips enlarged text');
    }
  });
  await check('Mobile navigation still works when JavaScript is blocked', async () => {
    const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
    try {
      const mobile = await noScript.newPage();
      for (const path of pages) {
        assert.equal((await mobile.goto(new URL(path, base).href)).status(), 200);
        assert.equal(await mobile.locator('.nav-links').isVisible(), true, path);
        assert.equal(await mobile.locator('#navToggle').isVisible(), false, path);
        assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, path);
      }
      await mobile.goto(base);
      await mobile.locator('.nav-links').getByRole('link', { name: 'Portfolio' }).click();
      assert.equal(new URL(mobile.url()).hash, '#portfolio');
      await mobile.locator('.nav-links').getByRole('link', { name: 'Request a Quote' }).click();
      await mobile.waitForURL('**/booking.html');
      assert.equal(await mobile.getByRole('link', { name: 'Email Hynoe Flicks' }).isVisible(), true);
    } finally {
      await noScript.close();
    }
  });
  await check('Mobile photo viewer arrows sit beside the caption and still change photos', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/');
    await page.locator('.gallery-item').first().click();
    const position = await page.locator('.lightbox-inner').evaluate(viewer => {
      const bottom = viewer.getBoundingClientRect().bottom;
      return [...viewer.querySelectorAll('.lightbox-nav')].map(arrow => Math.round(bottom - arrow.getBoundingClientRect().bottom));
    });
    assert.deepEqual(position, [8, 8]);
    const first = await page.locator('#lightboxImage').getAttribute('src');
    await page.locator('#lightboxNext').click();
    assert.notEqual(await page.locator('#lightboxImage').getAttribute('src'), first);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#lightbox').isVisible(), false);
  });
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900});
    for(const path of pages){
      await check(path+' at '+width+'px: render, assets, links and page controls',async()=>{
        await go('/'+path);
        assert.equal(await page.locator('h1').count(),1);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'horizontal overflow');
        const text=await page.locator('body').innerText();assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text),'control character in visible copy');
        const hrefs=await page.locator('a[href]').evaluateAll(a=>a.map(x=>x.href));hrefs.forEach(x=>links.add(x));
        (await page.locator('button').evaluateAll(a=>a.map(x=>x.getAttribute('aria-label')||x.textContent.trim()))).forEach(x=>buttons.add(x));
        const images=await page.locator('img').evaluateAll(a=>Promise.all(a.map(async x=>{x.loading='eager';try{await x.decode();return {src:x.getAttribute('src'),ok:x.naturalWidth>0};}catch{return {src:x.getAttribute('src'),ok:false};}})));
        assert.ok(images.every(x=>x.ok),'broken image '+JSON.stringify(images.filter(x=>!x.ok)));
        const faq=page.locator('.faq details');for(let n=0;n<await faq.count();n++){await faq.nth(n).locator('summary').click();assert.equal(await faq.nth(n).getAttribute('open'),'');await faq.nth(n).locator('summary').click();assert.equal(await faq.nth(n).getAttribute('open'),null);}
        if(width<981){await page.locator('#navToggle').click();assert.equal(await page.locator('#navToggle').getAttribute('aria-label'),'Close menu');await page.keyboard.press('Escape');assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'),'false');assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');}
        if(path==='index.html'&&width!==320)await page.screenshot({path:resolve(artifactDir,'screenshots/home-'+width+'.jpg'),type:'jpeg',quality:75,fullPage:true});
      });
    }
  }
  await check('Every internal link and fragment resolves; contact URLs are valid',async()=>{for(const href of links){const url=new URL(href);if(url.origin===new URL(base).origin){const r=await context.request.get(url.origin+url.pathname+url.search);assert.equal(r.status(),200,href);if(url.hash){const html=await r.text();assert.ok(await page.evaluate(({html,id})=>new DOMParser().parseFromString(html,'text/html').getElementById(id)!==null,{html,id:decodeURIComponent(url.hash.slice(1))}),href);}}else if(url.protocol==='mailto:'){assert.equal(url.pathname,'hynoe.flicks@gmail.com');}else{assert.equal(url.protocol,'https:');assert.equal(url.hostname,'www.instagram.com');assert.equal(url.pathname,'/hynoe.flicks/');}}});
  await check('All gallery filters, images, arrows, keyboard, focus and backdrop',async()=>{
    await page.setViewportSize({width:1280,height:900});await go('/');await page.waitForSelector('.gallery-item');
    for(const [label,count] of [['All',8],['Nightlife',2],['Portraits',3],['Music / Artists',2],['Brand / Lifestyle',2]]){
      await page.getByRole('button',{name:label,exact:true}).click();assert.equal(await page.locator('.gallery-item').count(),count);
      if (label !== 'All') {
        const categories = await page.locator('.gallery-item .gallery-meta b').allTextContents();
        assert.deepEqual(categories, Array(count).fill(label));
      }
      for(let n=0;n<count;n++){await page.locator('.gallery-item').nth(n).click();assert.equal(await page.locator('#lightbox').getAttribute('aria-hidden'),'false');assert.ok(await page.locator('#lightboxImage').evaluate(async x=>{await x.decode();return x.naturalWidth>0;}));await page.locator('#lightboxNext').click();await page.locator('#lightboxPrev').click();await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowLeft');await page.locator('#lightboxClose').focus();await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'lightboxNext');await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'lightboxClose');await page.keyboard.press('Escape');assert.equal(await page.locator('#lightbox').getAttribute('aria-hidden'),'true');assert.equal(await page.locator('.gallery-item').nth(n).evaluate(x=>x===document.activeElement),true);}
    }
    await page.locator('.gallery-item').first().click();await page.locator('#lightbox').click({position:{x:2,y:2}});assert.equal(await page.locator('#lightbox').getAttribute('aria-hidden'),'true');
  });
  await check('Portfolio links survive refresh and open the correct quote request', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [fragment, service, label] of [
      ['portfolio-nightlife', 'Nightlife', 'Book nightlife coverage'],
      ['portfolio-portraits', 'Portraits', 'Book a portrait session'],
      ['portfolio-music', 'Music / Artist Content', 'Book a music shoot'],
      ['portfolio-brand', 'Brand + Lifestyle', 'Book a brand shoot'],
      ['portfolio', null, 'Request a Quote']
    ]) {
      await go('/?source=qa');
      const filter = page.locator(`[data-gallery-fragment="${fragment}"]`);
      await filter.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const position = await page.evaluate(() => [scrollY, history.length]);
      await filter.click();
      assert.deepEqual(await page.evaluate(() => [scrollY, history.length]), position);
      assert.equal(new URL(page.url()).hash, '#' + fragment);
      assert.equal(new URL(page.url()).search, '?source=qa');
      const quote = page.locator('#galleryQuote');
      assert.equal(await quote.textContent(), label);
      const photos = () => page.locator('.gallery-item').evaluateAll(items => items.map(item => item.href));
      const filtered = await photos();
      await page.reload();
      await page.locator('[data-gallery-controls]').waitFor();
      assert.equal(await filter.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await photos(), filtered);
      assert.equal(await quote.textContent(), label);
      await quote.click();
      assert.equal(new URL(page.url()).pathname, '/booking.html');
      assert.equal(new URL(page.url()).searchParams.get('service'), service);
      await page.locator('#bookingPanel').waitFor();
      assert.equal(await page.locator('.booking-step.active').getAttribute('data-booking-step'), service ? 'schedule' : 'service');
      if (service) assert.equal(await page.locator('input[name="service"]:checked').inputValue(), service);
    }
  });
  await check('Mobile portfolio distinguishes swipes from vertical drags and pinches', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/');
    await page.evaluate(() => { location.hash = 'portfolio-nightlife'; });
    await page.locator('[data-gallery-filter="Nightlife"][aria-pressed="true"]').waitFor();
    const skyline = page.locator('.gallery-item[href$="/p1.webp"]');
    await skyline.click();
    const photo = () => page.locator('#lightboxImage').getAttribute('src');
    const gesture = (x, y, pinch = false) => page.locator('#lightboxImage').evaluate((target, {x, y, pinch}) => {
      const point = (clientX, clientY, identifier = 1) => new Touch({ identifier, target, clientX, clientY });
      const start = [point(230, 300)];
      if (pinch) start.push(point(320, 400, 2));
      target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: start }));
      target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [point(x, y)] }));
    }, { x, y, pinch });
    const first = await photo();
    await gesture(170, 500);
    assert.equal(await photo(), first);
    await gesture(80, 305, true);
    assert.equal(await photo(), first);
    await gesture(80, 305);
    assert.match(await photo(), /\/p5\.webp$/);
    assert.match(await page.locator('#lightboxCaption').textContent(), /^Nightlife/);
    await gesture(300, 310);
    assert.equal(await photo(), first);
    await page.keyboard.press('Escape');
    assert.equal(await skyline.evaluate(link => document.activeElement === link), true);
  });
  await check('Featured photos work by button and keyboard on desktop and phone, including offline recovery', async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await go('/');
      const selected = id => page.locator('.hero[data-frame="' + id + '"] button[data-frame-id="' + id + '"][aria-pressed="true"]').waitFor();
      const frame = page.locator('.hero-media img');
      await selected('p3');
      await page.locator('.frames [data-step="-1"]').click();
      await selected('p1');
      await page.keyboard.press('ArrowRight');
      await selected('p3');
      await page.locator('.frames [data-step="1"]').click();
      await selected('p5');
      await page.locator('[data-frame-id="p2"]').click();
      await selected('p2');
      assert.match(await frame.getAttribute('alt'), /stage lights/);
      await page.keyboard.press('ArrowLeft');
      await selected('p5');
      assert.equal(await page.locator('[data-frame-id="p5"]').evaluate(button => document.activeElement === button), true);
    }
    await page.setViewportSize({ width: 1280, height: 844 });
    await go('/');
    await page.locator('.frames').waitFor();
    await page.route('**/p2.webp', route => route.abort());
    try {
      await page.locator('[data-frame-id="p2"]').click();
      await page.waitForFunction(() => document.getElementById('frameStatus').textContent.includes('unavailable'));
      assert.equal(await page.locator('.hero').getAttribute('data-frame'), 'p3');
    } finally {
      await page.unroute('**/p2.webp');
    }
    await page.locator('[data-frame-id="p2"]').click();
    await page.locator('.hero[data-frame="p2"]').waitFor();
    assert.equal(await page.locator('#frameStatus').textContent(), '');
  });
  const serviceRoutes={'nightlife-photographer-chicago.html':'Nightlife','portrait-photographer-chicago.html':'Portraits','event-photographer-chicago.html':'Events','music-photographer-chicago.html':'Music / Artist Content','brand-photographer-chicago.html':'Brand + Lifestyle','photo-editing-retouching.html':'Editing Only'};
  for (const [path, service] of Object.entries(serviceRoutes)) {
    for (const width of [1280, 390]) {
      await check(path + ' at ' + width + 'px displays a photo and opens the schedule for ' + service, async () => {
        await page.setViewportSize({ width, height: 844 });
        await go('/' + path);
        const hero = page.locator('.service-hero');
        assert.equal(await hero.evaluate(el => getComputedStyle(el).isolation), 'isolate');
        await hero.locator('img').evaluate(el => el.decode());
        const quote = width === 1280 ? '.nav-links' : '.service-hero';
        await page.locator(quote + ' a[href*="booking.html?service="]').click();
        await page.locator('.booking-step.active[data-booking-step="schedule"]').waitFor();
        assert.equal(await page.locator('input[name="service"]:checked').inputValue(), service);
        assert.equal(await page.evaluate(() => qaSends.length), 0);
      });
    }
  }
  await check('Every mobile homepage menu link navigates and unlocks scrolling',async()=>{await page.setViewportSize({width:390,height:844});await go('/');const hrefs=await page.locator('#mobileNav a').evaluateAll(a=>a.map(x=>x.getAttribute('href')));for(const href of hrefs){await go('/');await page.locator('#navToggle').click();await page.locator('#mobileNav a').evaluateAll((a,h)=>a.find(x=>x.getAttribute('href')===h).click(),href);await page.waitForTimeout(100);assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'),'false');assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');assert.equal(new URL(page.url()).pathname,new URL(href,base).pathname);}});
  await check('Mobile quote shortcut is hidden when a regular quote button is in view', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/');
    const shortcut = page.locator('#mobileBook');
    await shortcut.waitFor({ state: 'hidden' });
    await page.locator('#services').evaluate(section => section.scrollIntoView({ behavior: 'instant' }));
    await shortcut.waitFor({ state: 'visible' });
    const inHeader = await shortcut.evaluate(link => {
      const box = link.getBoundingClientRect();
      const header = document.querySelector('.site-header').getBoundingClientRect();
      return box.bottom <= header.bottom && box.left >= document.querySelector('.brand').getBoundingClientRect().right &&
        box.right <= document.querySelector('#navToggle').getBoundingClientRect().left;
    });
    assert.equal(inHeader, true, 'Quote shortcut should clear the text and fit the navigation');
    await shortcut.click();
    await page.waitForURL('**/booking.html');
    await go('/');
    await page.locator('.cta-band a.button.gold').evaluate(link => link.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shortcut.waitFor({ state: 'hidden' });
  });
  await check('The landscape mobile menu can scroll independently of the page', async () => {
    await page.setViewportSize({ width: 844, height: 390 });
    await go('/');
    await page.evaluate(() => window.scrollTo({ top: 200, behavior: 'instant' }));
    await page.locator('.site-header.scrolled').waitFor();
    await page.locator('#navToggle').click();
    const menu = page.locator('#mobileNav');
    const lastLink = menu.getByRole('link', { name: 'Request a Quote' });
    await lastLink.focus();
    assert.equal(await menu.evaluate(el => el.scrollTop > 0), true);
    assert.equal(await page.evaluate(() => window.scrollY), 200);
    assert.ok((await lastLink.boundingBox()).y < 390);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'navToggle');
    await page.setViewportSize({ width: 390, height: 844 });
  });
  await check('Booking empty service and invalid email focus accessible errors',async()=>{await go('/booking.html');await page.locator('[data-next]').first().click();assert.equal(await page.evaluate(()=>document.activeElement.id),'servicePortraits');assert.equal(await page.locator('#servicePortraits').getAttribute('aria-invalid'),'true');assert.equal(await page.locator('#servicePortraits').getAttribute('aria-describedby'),'serviceError');await page.locator('label[for="serviceNightlife"]').click();await page.locator('.booking-step.active [data-next]').click();await page.locator('#dateRange').fill('November 20');await page.locator('#location').fill('Chicago');await page.locator('.booking-step.active [data-next]').click();await page.locator('.booking-step.active [data-next]').click();await page.locator('#name').fill('Website QA');await page.locator('#email').fill('invalid');await page.locator('.booking-step.active [data-next]').click();assert.equal(await page.evaluate(()=>document.activeElement.id),'email');assert.equal(await page.locator('#email').getAttribute('aria-invalid'),'true');assert.equal(await page.evaluate(()=>qaSends.length),0);});
  await check('Successful simulated booking sends once with all reviewed values',async()=>{await readyForReview();assert.equal(await page.locator('[data-review="budgetNote"]').textContent(),'500 dollars');await page.locator('#submitBooking').click();await page.locator('#successPanel.show').waitFor();assert.equal(await page.locator('#bookingPanel').isVisible(),false);const sends=await page.evaluate(()=>qaSends);assert.equal(sends.length,1);assert.equal(sends[0][2].budget_note,'500 dollars');assert.equal(sends[0][2].reply_to,'qa@example.invalid');assert.ok(sends[0][2].details.includes('https://example.com/moodboard'));assert.equal(await page.evaluate(()=>document.activeElement.tagName),'H2');});
  await check('Failed simulated booking preserves answers and offers copyable email text', async () => {
    await page.setViewportSize({ width: 320, height: 900 });
    await readyForReview();
    const fallback = page.locator('#bookingFallback');
    const message = page.getByLabel('Request text', { exact: true });
    const send = page.locator('#submitBooking');
    const back = page.locator('.booking-step.active [data-back]');
    const next = page.locator('.booking-step.active [data-next]');
    assert.equal(await fallback.isVisible(), true);
    assert.equal(await message.isVisible(), false);
    await page.evaluate(() => qaMode = 'fail');
    await send.click();
    await page.locator('#submitStatus.error').waitFor({ timeout: 3000 });
    const url = new URL(await fallback.locator('a').getAttribute('href'));
    assert.equal(url.protocol, 'mailto:');
    assert.equal(url.pathname, 'hynoe.flicks@gmail.com');
    assert.equal(url.searchParams.get('subject'), 'Booking Request - Hynoe Flicks - Nightlife');
    const body = await message.inputValue();
    assert.equal(url.searchParams.get('body').replace(/\r\n/g, '\n'), body);
    assert.match(body, /Website QA[\s\S]*qa@example\.invalid[\s\S]*Nightlife[\s\S]*November 20[\s\S]*Chicago[\s\S]*500 dollars[\s\S]*https:\/\/example\.com\/moodboard[\s\S]*Private website QA/);
    assert.equal(await message.getAttribute('readonly'), '');
    await message.focus();
    await page.keyboard.press('Control+A');
    assert.equal(await message.evaluate(field => field.selectionEnd - field.selectionStart), body.length);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await send.isEnabled(), true);
    assert.equal(await page.locator('#successPanel').isVisible(), false);
    await back.click();
    assert.equal(await fallback.isVisible(), false);
    assert.equal(await message.inputValue(), '');
    assert.equal(await page.locator('#email').inputValue(), 'qa@example.invalid');
    await page.locator('#name').fill('Updated QA Name');
    await next.click();
    assert.match(await message.inputValue(), /Name: Updated QA Name/);
    await send.click();
    await page.locator('#submitStatus.error').waitFor();
    assert.match(await message.inputValue(), /Name: Updated QA Name/);
    await page.evaluate(() => qaMode = 'success');
    await send.click();
    await page.locator('#successPanel.show').waitFor();
    assert.equal(await fallback.isVisible(), false);
    assert.equal(await page.evaluate(() => qaSends.length), 3);
  });
  await check('A slow provider restores the email draft and blocks repeat site submissions', async () => {
    await readyForReview();
    await page.clock.install();
    await page.evaluate(() => qaMode = 'wait');
    const submit = page.locator('#submitBooking');
    const draft = page.locator('#bookingFallback');
    const message = page.locator('#bookingFallbackText');
    const repeat = () => page.locator('#bookingForm').evaluate(form => form.requestSubmit());
    await submit.click();
    await repeat();
    assert.equal(await page.evaluate(() => qaSends.length), 1);
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await draft.isVisible(), false);
    assert.equal(await page.locator('.booking-step.active [data-back]').isDisabled(), true);
    await page.clock.fastForward(8100);
    assert.equal(await draft.isVisible(), true);
    assert.equal(await message.isVisible(), true);
    assert.match(await message.inputValue(), /Private website QA/);
    const mailto = new URL(await draft.locator('a').getAttribute('href'));
    assert.equal(mailto.pathname, 'hynoe.flicks@gmail.com');
    assert.equal(mailto.searchParams.get('body').replace(/\r\n/g, '\n'), await message.inputValue());
    assert.match(await page.locator('#submitStatus').textContent(), /still|taking longer|waiting/i);
    assert.equal(await submit.isDisabled(), true);
    await repeat();
    assert.equal(await page.evaluate(() => qaSends.length), 1);
    await page.evaluate(() => qaRelease());
    await page.locator('#successPanel.show').waitFor();
    assert.equal(await draft.isVisible(), false);
    assert.equal(await page.evaluate(() => qaSends.length), 1);
  });
  await check('No unhandled browser exceptions',async()=>assert.deepEqual(errors,[]));
}finally{await browser.close();await new Promise(r=>server.close(r));const report={base,checkedAt:new Date().toISOString(),results,pass:results.filter(x=>x.pass).length,fail:results.filter(x=>!x.pass).length,uniqueLinks:links.size,buttonNames:[...buttons],unhandledErrors:errors,provider:'All sends simulated; no emails sent'};await writeFile(resolve(artifactDir,'full-audit-results.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));process.exitCode=report.fail?1:0;}
