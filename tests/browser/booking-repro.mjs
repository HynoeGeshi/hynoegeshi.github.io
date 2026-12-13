const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { createServer } from 'node:http';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const artifactDir = resolve(process.env.FLICKS_QA_DIR || resolve(root, '.qa-artifacts'));
await mkdir(artifactDir, { recursive: true });
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.css':'text/css','.svg':'image/svg+xml','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const legacySchedules = ['shoot-only', 'editing'];

// Recreate the two supported older form shapes from current markup, without
// requiring historical Git objects in a shallow CI checkout.
function legacyBookingHtml(html, schedule) {
  assert.match(html, /data-site-send="paused"/);
  html = html.replace(' data-site-send="paused"', '');
  const start = html.indexOf('<div class="booking-fallback"');
  const end = html.indexOf('<div class="booking-actions"', start);
  assert.ok(start >= 0 && end > start);
  const fallback = html.slice(start, end);
  assert.match(fallback, /<details>/);
  const legacyFallback = fallback
    .replace('<details>', '')
    .replace('</details>', '')
    .replace(/<summary>[^<]*<\/summary>/, '')
    .replace(/<button[^>]*id="copyBookingText"[^>]*>[^<]*<\/button>/, '')
    .replace(/<div[^>]*id="copyBookingStatus"[^>]*><\/div>/, '');
  assert.doesNotMatch(legacyFallback, /<details\b|id="copyBookingText"|id="copyBookingStatus"/);
  html = html.slice(0, start) + legacyFallback + html.slice(end);
  assert.match(html, /id="editingSchedule"/);
  if (schedule === 'shoot-only') {
    html = html.replace(/<div class="field" id="editingSchedule" hidden>[\s\S]*?<\/div>/, '');
    assert.doesNotMatch(html, /id="editingSchedule"|name="editingDeadline"/);
  }
  return html;
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const schedule = url.searchParams.get('schedule');
    if (url.pathname === '/booking-legacy.html' && legacySchedules.includes(schedule)) {
      const cached = legacyBookingHtml(await readFile(resolve(root, 'booking.html'), 'utf8'), schedule);
      res.writeHead(200, {'Content-Type':'text/html','Cache-Control':'no-store'});
      res.end(cached);
      return;
    }
    const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    await stat(file);
    res.writeHead(200, {'Content-Type':mime[extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
    const data = await readFile(file);
    const providerMock = url.pathname === '/booking.html' && url.searchParams.get('test-site-send') !== 'paused';
    res.end(providerMock ? data.toString().replace('data-site-send="paused"', 'data-site-send="enabled"') : data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_EXECUTABLE_PATH || undefined, args:['--disable-gpu']});
const page = await browser.newPage({viewport:{width:1280,height:900},serviceWorkers:'block'});
const results = [];
await page.route('**/*', route => new URL(route.request().url()).origin === base && route.request().method() === 'GET' ? route.continue() : route.abort());
await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({contentType:'text/javascript',body:'window.testSdkLoads++;window.emailjs={init(){},async send(...args){window.testSends.push(args);if(window.testReject)throw new Error("Simulated provider rejection");return {status:200}}};'}));
await page.addInitScript(() => {window.testSdkLoads=0;window.testSends=[];window.testEvents=[];window.addEventListener('hynoe:analytics', e=>window.testEvents.push(e.detail));});
async function check(name, fn) {try {await fn(); results.push({name,pass:true});} catch(e) {results.push({name,pass:false,error:e.message});}}
const currentStep = page.locator('.booking-step.active');
const continueStep = () => currentStep.locator('[data-next]').click();
async function start(service = 'Nightlife', mode = 'enabled') {
  const query = new URLSearchParams({ service, 'test-site-send': mode });
  await page.goto(base + '/booking.html?' + query);
  await page.locator('.booking-step.active[data-booking-step="schedule"]').waitFor();
}
async function readyForContact() {await start();await page.locator('#dateRange').fill('November 20');await page.locator('#location').fill('Chicago');await page.getByRole('button',{name:'Continue',exact:true}).click();await page.locator('#details').fill('Website QA, never sent.');await page.locator('#budgetNote').fill('500 dollars');await page.getByRole('button',{name:'Continue',exact:true}).click();await page.locator('#name').fill('Website QA');await page.locator('#email').fill('qa@example.invalid');}
try {
  await check('Mobile requests show the selected service and explain the email handoff before review', async () => {
    await page.setViewportSize({ width: 320, height: 700 });
    try {
      await page.goto(base + '/booking.html?test-site-send=paused');
      const handoff = page.locator('#bookingHandoff');
      assert.equal(await handoff.isVisible(), true);
      assert.match(await handoff.textContent(), /send.*your email app/i);
      for (const service of ['Nightlife', 'Portraits', 'Music / Artist Content', 'Events', 'Brand + Lifestyle', 'Editing Only']) {
        await start(service, 'paused');
        assert.equal(await handoff.isVisible(), true);
        for (const step of ['schedule', 'vision', 'contact']) {
          assert.equal(await currentStep.getAttribute('data-booking-step'), step);
          const context = currentStep.locator('[data-chosen-service]');
          assert.equal(await context.isVisible(), true);
          assert.equal(await context.textContent(), service);
          assert.equal(await currentStep.getByRole('heading').getAttribute('aria-describedby'), await context.getAttribute('id'));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          if (step !== 'contact') await continueStep();
        }
        assert.equal(await page.evaluate(() => testSends.length), 0);
      }
      for (let i = 0; i < 3; i++) await currentStep.locator('[data-back]').click();
      await page.locator('label[for="serviceEvents"]').click();
      await continueStep();
      assert.equal(await currentStep.locator('[data-chosen-service]').textContent(), 'Events');
    } finally {
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });
  await check('Enter advances only the current schedule step', async()=>{await start();await page.locator('#dateRange').fill('November 20');await page.locator('#location').fill('Chicago');await page.locator('#location').press('Enter');assert.equal(await page.locator('.booking-step.active').getAttribute('data-booking-step'),'vision');assert.equal(await page.evaluate(()=>testSends.length),0);});
  await check('Enter on contact reaches review without sending', async()=>{await readyForContact();await page.locator('#email').press('Enter');assert.equal(await page.locator('.booking-step.active').getAttribute('data-booking-step'),'review');assert.equal(await page.evaluate(()=>testSends.length),0);});
  await check('Review includes the budget that will be sent', async()=>{await readyForContact();await page.getByRole('button',{name:'Review Request',exact:true}).click();assert.equal(await page.locator('[data-review="budgetNote"]').count(),1);assert.equal(await page.locator('[data-review="budgetNote"]').textContent(),'500 dollars');});
  await check('Photography requests can send without a date or venue', async () => {
    await start('Events');
    for (const selector of ['#dateRange', '#location']) {
      const input = page.locator(selector);
      const hint = await input.getAttribute('aria-describedby');
      assert.match(await page.locator('#' + hint).textContent(), /blank|optional/i);
      assert.equal(await input.evaluate(el => el.required), false);
    }
    await continueStep();
    await continueStep();
    await page.locator('#name').fill('Website QA');
    await page.locator('#email').fill('qa@example.invalid');
    await continueStep();
    assert.equal(await page.locator('[data-review="dateRange"]').isVisible(), false);
    assert.equal(await page.locator('[data-review="location"]').isVisible(), false);
    const draft = new URL(await page.locator('#bookingFallback a').getAttribute('href'));
    assert.doesNotMatch(draft.searchParams.get('body'), /^(?:Date range|Location):[ \t]*\S/m);
    await page.waitForTimeout(1850);
    await page.locator('#submitBooking').click();
    await page.locator('#successPanel.show').waitFor();
    const sends = await page.evaluate(() => testSends);
    assert.equal(sends.length, 1);
    assert.equal(sends[0][2].date_range, '');
    assert.equal(sends[0][2].location, '');
  });
  await check('Preselected service does not lose start tracking after a schedule change',async()=>{await start();await page.locator('#dateRange').fill('November 20');await page.locator('#location').focus();await page.getByRole('button',{name:'Back',exact:true}).click();await page.locator('label[for="servicePortraits"]').click();assert.equal(await page.evaluate(()=>testEvents.filter(e=>e.name==='booking_start').length),1);});
  await check('Legacy music link selects the current service and Back still changes it', async () => {
    await start('Music + Events');
    assert.equal(await page.locator('[name="service"]:checked').inputValue(), 'Music / Artist Content');
    await currentStep.locator('[data-back]').click();
    assert.equal(await currentStep.getAttribute('data-booking-step'), 'service');
    await page.locator('label[for="servicePortraits"]').click();
    await continueStep();
    const title = currentStep.getByRole('heading');
    assert.equal(await currentStep.getAttribute('data-booking-step'), 'schedule');
    assert.equal(await page.locator('[name="service"]:checked').inputValue(), 'Portraits');
    assert.equal(await title.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'dateRange');
    assert.equal(await page.evaluate(() => testSends.length), 0);
  });
  await check('Project details show different guidance for different services', async () => {
    async function promptFor(service) {
      await start(service);
      await continueStep();
      const field = page.locator('#details');
      const describedBy = await field.getAttribute('aria-describedby');
      return [await page.locator('#' + describedBy).textContent(), await field.getAttribute('placeholder')].join(' ').trim();
    }
    const events = await promptFor('Events');
    const portraits = await promptFor('Portraits');
    assert.match(events, /event|coverage|schedule|moments?/i);
    assert.notEqual(portraits, events);
  });
  await check('Paused production form offers direct email without loading EmailJS', async () => {
    await start('Nightlife', 'paused');
    await continueStep();
    await continueStep();
    await page.locator('#name').fill('Website QA');
    await page.locator('#email').fill('qa@example.invalid');
    await continueStep();
    assert.equal(await page.locator('#bookingForm').getAttribute('data-site-send'), 'paused');
    assert.equal(await page.locator('#submitBooking').isVisible(), false);
    assert.equal(await page.locator('#bookingFallback a').isVisible(), true);
    assert.equal(await page.evaluate(() => testSdkLoads), 0);
    await page.locator('#bookingForm').evaluate(form => form.requestSubmit());
    assert.equal(await page.evaluate(() => testSends.length), 0);
    assert.equal(await page.locator('#bookingFallback a').isVisible(), true);
    assert.equal(await page.locator('#successPanel').isVisible(), false);
  });
  await check('Blocked EmailJS leaves the direct email option available', async () => {
    const sdk = /https:\/\/cdn\.jsdelivr\.net\/npm\/@emailjs\/browser@/;
    const blocked = page.waitForRequest(sdk);
    await page.route(sdk, route => route.abort(), { times: 1 });
    await readyForContact();
    await blocked;
    await continueStep();
    assert.equal(await page.locator('#submitBooking').isVisible(), false);
    assert.equal(await page.locator('#bookingFallback a').isVisible(), true);
    assert.equal(await page.evaluate(() => testSdkLoads), 0);
    assert.equal(await page.evaluate(() => testSends.length), 0);
  });
  await check('Disabled JavaScript and a missing booking module leave one direct email path', async () => {
    const noScript = await browser.newContext({ javaScriptEnabled: false });
    await noScript.route('**/*', route => new URL(route.request().url()).origin === base && route.request().method() === 'GET' ? route.continue() : route.abort());
    const assertFallback = async page => {
      const unavailable = page.locator('#bookingUnavailable');
      assert.equal(await page.locator('#bookingPanel').isVisible(), false);
      assert.equal(await unavailable.isVisible(), true);
      const directEmail = unavailable.locator('a[href^="mailto:"]');
      assert.equal(await directEmail.isVisible(), true);
      assert.equal(new URL(await directEmail.getAttribute('href')).pathname, 'hynoe.flicks@gmail.com');
    };
    try {
      const staticPage = await noScript.newPage();
      await staticPage.goto(base + '/booking.html?test-site-send=paused');
      await assertFallback(staticPage);
    } finally {
      await noScript.close();
    }
    await page.route(/\/assets\/js\/booking\.js(?:\?|$)/, route => route.abort(), { times: 1 });
    await page.goto(base + '/booking.html?test-site-send=paused');
    await assertFallback(page);
  });
  await check('Mobile editing clients can finish without a venue or a deadline', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/photo-editing-retouching.html');
    await page.locator('.service-hero').getByRole('link', { name: 'Start Editing Request', exact: true }).click();
    const next = page.locator('.booking-step.active [data-next]');
    await currentStep.waitFor();
    assert.equal(await currentStep.getAttribute('data-booking-step'), 'schedule');
    assert.equal(await page.locator('#location').isVisible(), false);
    assert.match(await currentStep.getByRole('heading').textContent(), /edited|editing/i);
    assert.match(await page.locator('label[for="editingDeadline"]').textContent(), /deadline.*optional/i);
    await page.locator('#editingDeadline').press('Enter');
    await page.locator('#details').fill('Eight photos for a website. Please match color.');
    await next.click();
    await page.locator('#name').fill('Website QA');
    await page.locator('#email').fill('qa@example.invalid');
    await next.click();
    assert.equal(await page.locator('[data-review="location"]').isVisible(), false);
    assert.equal(await page.locator('[data-review="dateRange"]').textContent(), 'Flexible');
    assert.equal(await page.locator('[data-review="details"]').isVisible(), true);
    assert.equal(await page.locator('[data-review="references"]').isVisible(), false);
    assert.equal(await page.locator('[data-review="budgetNote"]').isVisible(), false);
    const emailOption = page.locator('#bookingFallback');
    assert.equal(await emailOption.isVisible(), true);
    assert.equal(await page.evaluate(() => testSends.length), 0);
    const draftLink = emailOption.getByRole('link', { name: 'Open a prefilled email' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'bookingReviewTitle');
    await page.keyboard.press('Tab');
    assert.equal(await draftLink.evaluate(link => document.activeElement === link), true);
    const draft = new URL(await draftLink.getAttribute('href'));
    assert.equal(draft.pathname, 'hynoe.flicks@gmail.com');
    assert.match(draft.searchParams.get('body'), /Eight photos for a website/);
    const requestText = page.locator('#bookingFallbackText');
    assert.equal(await requestText.isVisible(), false);
    await emailOption.getByText('Show text to copy', { exact: true }).press('Enter');
    assert.equal(await requestText.isVisible(), true);
    assert.match(draft.href, /%0D%0A/);
    assert.equal(await requestText.inputValue(), draft.searchParams.get('body').replace(/\r\n/g, '\n'));
    assert.equal(await page.evaluate(() => testSends.length), 0);
    assert.equal(await page.locator('#successPanel').isVisible(), false);
    await page.waitForTimeout(1850);
    await page.evaluate(() => window.testReject = true);
    await page.locator('#submitBooking').click();
    await page.locator('#submitStatus.error').waitFor();
    const fallback = await page.locator('#bookingFallbackText').inputValue();
    assert.match(fallback, /Delivery deadline: Flexible/);
    assert.match(fallback, /Eight photos for a website/);
    assert.doesNotMatch(fallback, /Location:/);
    await page.evaluate(() => window.testReject = false);
    await page.locator('#submitBooking').click();
    await page.locator('#successPanel.show').waitFor();
    const sends = await page.evaluate(() => testSends);
    assert.equal(sends.length, 2);
    assert.deepEqual(sends[0], sends[1]);
    assert.equal(sends[0][2].service, 'Editing Only');
    assert.equal(sends[0][2].date_range, 'Flexible');
    assert.equal(sends[0][2].location, '');
  });
  await check('Long international project details stay intact and use a short email link', async () => {
    await page.setViewportSize({ width: 320, height: 640 });
    await start('Nightlife', 'paused');
    await continueStep();
    const details = 'Café, Montréal & Chicago + 50%?\n' + '夜の撮影 · موسيقى · 📷🎞️ '.repeat(75) + '\nEnd of the project brief.';
    await page.locator('#details').fill(details);
    await continueStep();
    await page.locator('#name').fill('Website QA');
    await page.locator('#email').fill('qa@example.invalid');
    await continueStep();

    const fullReview = page.locator('details#reviewLongDetails');
    const expanded = fullReview.locator('#reviewExpandedDetails');
    assert.equal(await fullReview.isVisible(), true);
    assert.equal(await fullReview.getAttribute('open'), null);
    assert.equal(await expanded.isVisible(), false);
    assert.equal(await page.locator('[data-review="details"]').isVisible(), false);
    await fullReview.locator('summary').click();
    assert.equal(await expanded.isVisible(), true);
    assert.equal(await expanded.textContent(), details);
    await fullReview.locator('summary').click();

    const fallback = page.locator('#bookingFallback');
    const draft = new URL(await fallback.getByRole('link', { name: 'Open your email app' }).getAttribute('href'));
    const instructions = fallback.locator('#longDraftHint');
    assert.equal(await instructions.isVisible(), true);
    assert.match(await instructions.textContent(), /copy.*paste/i);
    assert.equal(await fallback.evaluate(box => {
      const top = selector => box.querySelector(selector).getBoundingClientRect().top;
      return top('#longDraftHint') < top('#copyBookingText') && top('#copyBookingText') < top('a');
    }), true);
    assert.equal(draft.pathname, 'hynoe.flicks@gmail.com');
    assert.deepEqual([...draft.searchParams.keys()], ['subject']);
    assert.equal(draft.searchParams.get('subject'), 'Booking Request - Hynoe Flicks - Nightlife');
    const text = page.locator('#bookingFallbackText');
    assert.equal(await text.isVisible(), true);
    assert.equal(await text.inputValue(), `Name: Website QA\nEmail: qa@example.invalid\nService: Nightlife\n\nDetails:\n${details}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    // Exercise both Clipboard API outcomes without touching the host clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async value => { window.testClipboard = value; } },
    }));
    const copy = page.getByRole('button', { name: 'Copy request text', exact: true });
    await copy.click();
    await page.waitForFunction(() => document.getElementById('copyBookingStatus').textContent === 'Request copied.');
    assert.equal(await page.evaluate(() => testClipboard), await text.inputValue());

    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
    await copy.click();
    await page.waitForFunction(() => document.getElementById('copyBookingStatus').textContent.startsWith('Request selected.'));
    assert.equal(await text.evaluate(el => document.activeElement === el), true);
    assert.equal(await text.evaluate(el => el.selectionEnd - el.selectionStart), (await text.inputValue()).length);
    assert.equal(await page.evaluate(() => testSends.length), 0);
    await currentStep.locator('[data-back]').click();
    await currentStep.locator('[data-back]').click();
    await page.locator('#details').fill('A shorter request.');
    await continueStep();
    await continueStep();
    assert.equal(await instructions.isVisible(), false);
    assert.equal(await fallback.locator('details').getAttribute('open'), null);
    assert.match(new URL(await fallback.locator('a').getAttribute('href')).searchParams.get('body'), /A shorter request/);
    await page.keyboard.press('Tab');
    assert.equal(await fallback.locator('a').evaluate(link => link === document.activeElement), true);
    assert.equal(await page.locator('#successPanel').isVisible(), false);
  });
  await check('Deferred clipboard results stay attached to the request that was copied', async () => {
    await start('Nightlife', 'paused');
    await continueStep();
    await page.locator('#details').fill('Clipboard recovery regression.');
    await continueStep();
    await page.locator('#name').fill('Original QA');
    await page.locator('#email').fill('qa@example.invalid');
    await continueStep();
    const copy = page.locator('#copyBookingText');
    const message = page.locator('#bookingFallbackText');
    const status = page.locator('#copyBookingStatus');
    const details = page.locator('#bookingFallback details');
    await page.evaluate(() => {
      window.testClipboardWrites = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText(value) {
          window.testClipboardWrites.push(value);
          return new Promise((resolve, reject) => { window.pendingCopy = { resolve, reject }; });
        } },
      });
    });
    async function settle(outcome) {
      await page.evaluate(async result => {
        window.pendingCopy[result]();
        await new Promise(resolve => setTimeout(resolve, 0));
      }, outcome);
    }
    async function changeContact(name) {
      await currentStep.locator('[data-back]').click();
      await page.locator('#name').fill(name);
      await continueStep();
    }
    async function beginCopy() {
      await details.locator('summary').click();
      await copy.click();
    }

    await beginCopy();
    assert.match(await page.evaluate(() => testClipboardWrites[0]), /Name: Original QA/);
    await changeContact('Updated QA');
    await settle('resolve');
    assert.equal(await status.textContent(), '');
    assert.equal(await details.getAttribute('open'), null);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'bookingReviewTitle');
    assert.match(await message.inputValue(), /Name: Updated QA/);

    await beginCopy();
    await settle('resolve');
    assert.equal(await status.textContent(), 'Request copied.');
    assert.equal(await page.evaluate(() => testClipboardWrites[1]), await message.inputValue());

    await copy.click();
    await changeContact('Newest QA');
    await settle('reject');
    assert.equal(await status.textContent(), '');
    assert.equal(await details.getAttribute('open'), null);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'bookingReviewTitle');

    await beginCopy();
    await settle('reject');
    assert.match(await status.textContent(), /^Request selected\./);
    assert.equal(await message.evaluate(el => document.activeElement === el), true);
    assert.equal(await message.evaluate(el => el.selectionEnd - el.selectionStart), (await message.inputValue()).length);
    assert.equal(await page.evaluate(() => testSends.length), 0);
  });
  await check('Cached booking HTML retains all answers in a usable manual email draft', async () => {
    for (const schedule of legacySchedules) {
      await page.goto(base + '/booking-legacy.html?schedule=' + schedule + '&service=Editing%20Only');
      await page.locator('.booking-step.active[data-booking-step="schedule"]').waitFor();
      assert.equal(await page.locator('#bookingForm').getAttribute('data-site-send'), null);
      assert.equal(await page.locator('#bookingFallback details').count(), 0);
      assert.equal(await page.locator('#copyBookingText').count(), 0);
      assert.equal(await page.locator('#editingDeadline').count(), schedule === 'editing' ? 1 : 0);
      assert.equal(await page.locator('#location').isVisible(), schedule === 'shoot-only');
      if (schedule === 'shoot-only') {
        await page.locator('#dateRange').fill('December 10');
        await page.locator('#location').fill('Chicago');
      } else {
        await page.locator('#editingDeadline').fill('December 12');
      }
      await continueStep();
      await page.locator('#details').fill('Cached page regression.');
      await continueStep();
      await page.locator('#name').fill('Legacy QA');
      await page.locator('#email').fill('qa@example.invalid');
      await continueStep();
      const fallback = page.locator('#bookingFallback');
      assert.equal(await fallback.isVisible(), true, schedule);
      assert.equal(await page.locator('#submitBooking').isVisible(), false, schedule);
      const draft = new URL(await fallback.locator('a').getAttribute('href'));
      assert.equal(draft.pathname, 'hynoe.flicks@gmail.com');
      const body = draft.searchParams.get('body').replace(/\r\n/g, '\n');
      assert.equal(body, await page.locator('#bookingFallbackText').inputValue());
      assert.match(body, /Name: Legacy QA[\s\S]*Cached page regression\./);
      if (schedule === 'shoot-only') assert.match(body, /Date range: December 10\nLocation: Chicago/);
      else assert.match(body, /Delivery deadline: December 12/);
      assert.equal(await page.evaluate(() => testSends.length), 0);
    }
  });
  await check('Switching between editing and photography keeps timing answers separate', async () => {
    await start();
    const back = page.locator('.booking-step.active [data-back]');
    const next = page.locator('.booking-step.active [data-next]');
    await page.locator('#dateRange').fill('November 20');
    await page.locator('#location').fill('Chicago');
    await back.click();
    await page.locator('label[for="serviceEditing"]').click();
    await next.click();
    assert.equal(await page.locator('#editingDeadline').inputValue(), '');
    await page.locator('#editingDeadline').fill('November 30');
    await back.click();
    await page.locator('label[for="serviceNightlife"]').click();
    await next.click();
    assert.equal(await page.locator('#dateRange').inputValue(), 'November 20');
    assert.equal(await page.locator('#location').inputValue(), 'Chicago');
    assert.equal(await page.locator('#editingDeadline').isVisible(), false);
    await back.click();
    await page.locator('label[for="serviceEditing"]').click();
    await next.click();
    assert.equal(await page.locator('#editingDeadline').inputValue(), 'November 30');
  });
  await check('Mobile menu closes when returning to desktop width',async()=>{await page.setViewportSize({width:390,height:844});await page.goto(base+'/');await page.locator('#navToggle').click();assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'),'true');await page.setViewportSize({width:1280,height:900});await page.waitForTimeout(100);assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'),'false');});
  await check('Resizing an open photo viewer preserves its scroll lock',async()=>{await page.setViewportSize({width:390,height:844});await page.goto(base+'/');await page.locator('.gallery-item').first().click();assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden');await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await page.locator('#lightbox').getAttribute('aria-hidden'),'false');assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden');await page.keyboard.press('Escape');assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');});
} finally {
  await browser.close();await new Promise(r=>server.close(r));
  await writeFile(resolve(artifactDir,'booking-repro-results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));process.exitCode=results.some(x=>!x.pass)?1:0;
}
