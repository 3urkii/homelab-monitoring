/* Run against `PORT=3107 npm run dev` with Playwright installed separately.
 * PLAYWRIGHT_MODULE may point to an existing installation. No runtime dependency.
 * All interactions use mock APIs. Never point this script at a live control server.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseURL = 'http://localhost:3107';
const output = path.resolve(process.env.RESPONSIVE_OUTPUT || 'artifacts/responsive');
const sizes = [
  [320,568], [382,580], [466,678], [626,890], [768,720], [890,626],
  [1024,768], [1440,900], [740,320], [390,320], [890,280],
];
const pages = [
  ['landing','/'], ['monitoring','/monitoring'], ['lights','/lights'],
  ['chat','/chat'], ['trainer','/espanol'], ['plan','/plan/vanilla'],
  ['oura','/oura#sleep'], ['oura-activity','/oura#activity'],
];
const results = [];
const errors = [];
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(100);
}
async function geometry(page, label) {
  const result = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const outside = [...document.querySelectorAll('main *, .page-chrome *, dialog[open] *')].filter(el => {
      const rect = el.getBoundingClientRect();
      if (el.classList.contains('sr-only') || !rect.width || !rect.height || (rect.left >= -1 && rect.right <= width + 1)) return false;
      // Offscreen descendants are intentional only inside a horizontal scroller.
      let parent = el.parentElement;
      while (parent && parent !== document.body) {
        const style = getComputedStyle(parent);
        if (['auto','scroll'].includes(style.overflowX) && parent.scrollWidth > parent.clientWidth) return false;
        parent = parent.parentElement;
      }
      return true;
    }).map(el => `${el.tagName}.${el.className}`).slice(0,10);
    const tiny = [...document.querySelectorAll('button, .back-btn, .es-btn, .server-nav a, .autospeak, .room-card-info')].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (r.width < 43 || r.height < 43);
    }).map(el => { const r = el.getBoundingClientRect(); return `${el.tagName}.${el.className} ${Math.round(r.width)}x${Math.round(r.height)}`; }).slice(0,10);
    return { viewport:[innerWidth,innerHeight], width, scrollWidth:document.documentElement.scrollWidth, outside, tiny };
  });
  assert(result.scrollWidth <= result.width + 1, `${label}: document overflow ${JSON.stringify(result)}`);
  assert.deepEqual(result.outside, [], `${label}: overflowing content`);
  assert.deepEqual(result.tiny, [], `${label}: small touch targets`);
  results.push({label,...result});
}
async function shot(page, name, fullPage=false) {
  if (!fullPage) return page.screenshot({path:path.join(output, name+'.png')});
  // A full-page capture permanently drops touch emulation on the page it runs in
  // (Playwright 1.59), so take it from a disposable copy of the current view.
  const copy = await page.context().newPage();
  await copy.setViewportSize(page.viewportSize());
  await copy.goto(page.url());
  await copy.evaluate(() => document.fonts.ready);
  await settle(copy);
  await copy.screenshot({path:path.join(output, name+'.png'),fullPage:true});
  await copy.close();
}
(async () => {
  fs.mkdirSync(output,{recursive:true});
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({viewport:{width:382,height:580},hasTouch:true,isMobile:true,colorScheme:'dark'});
    // These features are absent from dev.js; fixture them at the browser boundary.
    await context.route('**/espanol', route => route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(__dirname,'../public/espanol.html'),'utf8')}));
    let historyRequests = 0;
    await context.route('**/api/history?*', route => {
      historyRequests++;
      const url = new URL(route.request().url());
      const end = Date.now();
      const span = ({'1h':3600,'24h':86400,'7d':604800,'30d':2592000}[url.searchParams.get('range')] || 86400) * 1000;
      const series = fn => Array.from({length:144}, (_,i) => [end-span+i*span/143, fn(i)]);
      route.fulfill({json:{metrics:{cpu:series(i=>30+20*Math.sin(i/9)),memUsed:series(i=>4e9+i*1e6),memTotal:series(()=>16e9),diskUsed:series(i=>2e11+i*1e8),diskTotal:series(()=>5e11),netRx:series(i=>1e6+i*1000),netTx:series(i=>5e5+i*1000)}}});
    });
    await context.route('**/api/espanol/config', route => route.fulfill({json:{voice:'es-ES'}}));
    await context.route('**/api/espanol', async route => {
      await new Promise(resolve => setTimeout(resolve, 250));
      await route.fulfill({json:{reply:'¡Muy bien! Podemos practicar juntos. ¿Qué te gustaría pedir?',correction:'Usa «me gustaría» para pedir con cortesía.',translation:'Very good! We can practice together. What would you like to order?'}});
    });
    await context.route('**/api/landing-config', route => route.fulfill({json:{network:{url:'/monitoring',label:'unifi controller',gateway:'192.0.2.1'},tv:{available:true,shortcuts:[{id:'plex',label:'plex',icon:'plex.svg'}]}}}));
    await context.route('**/api/tv', route => route.fulfill({json:{connected:true,power:{on:true},volume:{muted:false},shortcuts:[]}}));
    await context.route('**/api/tv/stream', route => route.fulfill({contentType:'text/event-stream',body:'event: snapshot\ndata: {"connected":true,"power":{"on":true},"volume":{"muted":false},"shortcuts":[]}\n\n'}));
    const page = await context.newPage();
    page.on('pageerror', err => { errors.push(err.message); console.error('Browser error:',err.message); });
    for (const [name,url] of pages) {
      await page.setViewportSize({width:382,height:580});
      await page.goto(baseURL+url);
      await page.evaluate(() => document.fonts.ready);
      if (name==='monitoring') { await page.waitForSelector('.card'); await page.locator('details.guests').first().evaluate(el=>el.open=true); }
      if (name==='lights') await page.waitForSelector('.room-card');
      if (name.startsWith('oura')) await page.waitForFunction(() => !document.getElementById('viewTabs').hidden || !document.getElementById('noData').hidden);
      if (name==='plan') await page.waitForFunction(() => typeof unifiedChart !== 'undefined' && unifiedChart);
      if (name==='chat' || name==='trainer') {
        assert.notEqual(await page.locator('#input').evaluate(el => document.activeElement === el),true,'touch arrival must not focus composer');
        await page.locator('#input').fill(name==='trainer'?'Quiero practicar español.':'What is the temperature in the kitchen?');
        await page.locator('#sendBtn').click();
        await page.waitForSelector('.msg.assistant:not(:has(.typing))');
        await page.waitForFunction(() => !document.getElementById('sendBtn').disabled);
        await page.locator('#input').fill('Draft survives folding, rotation and keyboard changes. '.repeat(3));
        await page.locator('#input').evaluate(el => { el.focus(); el.setSelectionRange(6,18); });
        if (name==='trainer') await page.locator('#autoSpeak').check();
      }
      const before = await page.evaluate(() => ({
        href:location.href, session:document.querySelector('#convIdLabel')?.textContent,
        transcript:document.querySelector('#transcript')?.textContent, draft:document.querySelector('#input')?.value,
        selection:document.querySelector('#input') ? [input.selectionStart,input.selectionEnd] : null,
        expanded:[...document.querySelectorAll('details')].map(el=>el.open),
      }));
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await settle(page);
        await geometry(page, `${name} ${width}x${height}`);
        const after=await page.evaluate(() => ({
          href:location.href, session:document.querySelector('#convIdLabel')?.textContent,
          transcript:document.querySelector('#transcript')?.textContent, draft:document.querySelector('#input')?.value,
          selection:document.querySelector('#input') ? [input.selectionStart,input.selectionEnd] : null,
        expanded:[...document.querySelectorAll('details')].map(el=>el.open),
        }));
        assert.deepEqual(after,before,`${name}: application state changed on resize`);
        if (name==='chat' || name==='trainer') {
          const rect=await page.locator('.composer').boundingBox();
          const inputRect=await page.locator('#input').boundingBox();
          if (!(rect.y>=0 && rect.y+rect.height<=height+1)) { await shot(page,`${name}-clipped`); console.log(await page.evaluate(()=>({vv:[visualViewport.height,visualViewport.offsetTop,visualViewport.scale],body:document.body.getBoundingClientRect().toJSON(),main:document.querySelector('main').getBoundingClientRect().toJSON(),chrome:document.querySelector('.page-chrome').getBoundingClientRect().toJSON()}))); }
          assert(rect.y>=0 && rect.y+rect.height<=height+1,`${name}: composer clipped at ${width}x${height}: ${JSON.stringify(rect)}`);
          assert(inputRect.height>=35,`${name}: textarea unusable`);
        }
        if (width===382 || width===890 && height===626) await shot(page,`${name}-${width}`);
      }
      // Inject asymmetric safe areas to exercise CSS arithmetic. This is not a native inset test.
      await page.setViewportSize({width:740,height:320});
      await page.evaluate(() => {const s=document.documentElement.style;s.setProperty('--safe-left','44px');s.setProperty('--safe-right','24px');s.setProperty('--safe-top','20px');s.setProperty('--safe-bottom','20px');});
      await settle(page);
      await geometry(page,`${name} synthetic safe areas`);
      await page.evaluate(() => ['left','right','top','bottom'].forEach(edge => document.documentElement.style.removeProperty('--safe-'+edge)));
    }

    // Monitoring: actual uPlot, zoom + range + selected series + modal remain in place.
    await page.goto(baseURL+'/monitoring');
    await page.waitForSelector('.chart-btn');
    await page.locator('.chart-btn').first().click();
    await page.waitForFunction(() => typeof chartInstance !== 'undefined' && chartInstance);
    await page.locator('[data-range="7d"]').click();
    await page.waitForFunction(() => chartInstance && document.querySelector('#chartCanvas .uplot'));
    await page.evaluate(() => { window.savedPlot=chartInstance; const x=chartInstance.data[0];chartInstance.setScale('x',{min:x[1],max:x[x.length-2]}); chartInstance.setSeries(2,{show:false}); });
    const historyBeforeResize=historyRequests;
    const monitoringState=await page.evaluate(() => ({range:chartRange,entity:chartEntity,x:[chartInstance.scales.x.min,chartInstance.scales.x.max]}));
    for (const [width,height] of [[382,580],[890,626],[626,890],[740,320],[320,568],[1440,900]]) {
      await page.setViewportSize({width,height});await settle(page);
      const state=await page.evaluate(() => ({range:chartRange,entity:chartEntity,x:[chartInstance.scales.x.min,chartInstance.scales.x.max]}));
      assert.deepEqual(state,monitoringState);
      assert(await page.evaluate(() => savedPlot===chartInstance && chartInstance.series[2].show===false && !chartModal.hidden));
      const box=await page.locator('.chart-modal-content').boundingBox();
      assert(box.y>=-1 && box.y+box.height<=height+1,'monitoring dialog out of viewport');
      assert(await page.evaluate(() => chartInstance.width===HomelabLayout.chartSize(chartCanvas).width),'monitoring chart failed to resize');
      if (width===382 || width===890 || width===740) await shot(page,`monitoring-dialog-${width}`);
    }
    assert.equal(historyRequests,historyBeforeResize,'resize must not refetch chart data');
    // A container-only change must resize, without requiring a window event.
    await page.locator('.chart-modal-content').evaluate(el => el.style.width='70%'); await settle(page);
    assert(await page.evaluate(() => chartInstance.width===HomelabLayout.chartSize(chartCanvas).width));

    await page.goto(baseURL+'/plan/vanilla');
    await page.waitForFunction(() => typeof unifiedChart !== 'undefined' && unifiedChart);
    await page.locator('[data-range="7d"]').click();
    await page.locator('[data-preset="players"]').click();
    await settle(page);
    await page.evaluate(() => {window.savedPlot=unifiedChart; const x=unifiedChart.data[0];unifiedChart.setScale('x',{min:x[2],max:x[x.length-3]});unifiedChart.setSeries(1,{show:false});});
    const planState=await page.evaluate(() => ({range:chartRange,preset:activePreset,x:[unifiedChart.scales.x.min,unifiedChart.scales.x.max],url:location.pathname}));
    for (const [width,height] of [[382,580],[890,626],[1440,900],[740,320]]) {
      await page.setViewportSize({width,height}); await settle(page);
      assert.deepEqual(await page.evaluate(() => ({range:chartRange,preset:activePreset,x:[unifiedChart.scales.x.min,unifiedChart.scales.x.max],url:location.pathname})),planState);
      assert(await page.evaluate(() => savedPlot===unifiedChart && unifiedChart.series[1].show===false));
      assert(await page.evaluate(() => unifiedChart.width===HomelabLayout.chartSize(unifiedChart.root.parentElement).width));
    }
    await page.setViewportSize({width:382,height:580});
    const table=page.locator('.table-wrapper');
    await table.evaluate(el=>el.scrollLeft=el.scrollWidth);
    assert(await table.evaluate(el=>el.scrollLeft>0),'player table must scroll independently');
    for (const preset of ['perf','players','all','world']) {
      await page.setViewportSize({width:320,height:568});
      await page.locator(`[data-preset="${preset}"]`).click(); await settle(page);
      assert(await page.evaluate(()=>unifiedChart.bbox.width>100),'compact chart must retain a readable plot area: '+preset);
      await geometry(page,'compact chart preset '+preset);
    }
    await page.setViewportSize({width:382,height:580});await settle(page);
    await page.locator('.chart-panel').scrollIntoViewIfNeeded(); await shot(page,'plan-activity-382');
    await shot(page,'plan-full',true);

    // Room controls reflow within the dialog, preserving its selected room.
    await page.goto(baseURL+'/lights');
    await page.locator('[data-room-open]').first().click();
    const room=await page.evaluate(()=>sheetRoomId);
    for (const [width,height] of [[320,568],[382,580],[890,626],[740,320]]) {
      await page.setViewportSize({width,height}); await settle(page);
      assert.equal(await page.evaluate(()=>sheetRoomId),room);
      assert(await page.locator('#roomSheet').evaluate(el=>el.open));
      await geometry(page,`lights dialog ${width}x${height}`);
      const rect=await page.locator('#roomSheet').boundingBox();
      assert(rect.y>=-1 && rect.y+rect.height<=height+1,'room dialog out of viewport');
      if(width===382 || width===740) await shot(page,`lights-dialog-${width}`);
    }
    await page.locator('[data-sheet-close]').click();

    // The shared TV dialog also remains reachable in short landscape windows.
    await page.goto(baseURL+'/');await page.locator('#tvChip').click();
    await page.setViewportSize({width:740,height:320});await settle(page);
    await geometry(page,'TV dialog short landscape');
    const tvBox=await page.locator('#tvRemote').boundingBox();
    assert(tvBox.y>=0 && tvBox.y+tvBox.height<=321);
    await shot(page,'tv-dialog-landscape');await page.locator('[data-tv-close]').click();

    // A reply arriving during a resize keeps the active request and session.
    await page.goto(baseURL+'/chat');
    await page.locator('#input').fill('What is the temperature in the kitchen?');
    await page.locator('#sendBtn').click();
    await page.setViewportSize({width:382,height:580});
    await page.locator('.back-btn').focus();
    await page.waitForFunction(()=>!document.getElementById('sendBtn').disabled);
    assert.equal(await page.locator('.msg.user').count(),1);
    assert.equal(await page.locator('.msg.assistant').count(),1);
    assert((await page.locator('#convIdLabel').textContent()).startsWith('session '));
    assert(await page.locator('.back-btn').evaluate(el=>document.activeElement===el),'async response must not reclaim focus');

    // VisualViewport-only keyboard change: keep layout viewport unchanged.
    for(const [name,url] of pages.filter(([n])=>n==='chat'||n==='trainer')) {
      await page.setViewportSize({width:390,height:740});
      await page.goto(baseURL+url);
      await page.locator('#input').fill('Typing while the software keyboard is open.');
      await page.locator('#input').focus();
      await page.evaluate(() => {
        window.testViewportHeight=300;
        Object.defineProperty(visualViewport,'height',{configurable:true,get:()=>testViewportHeight});
        Object.defineProperty(visualViewport,'offsetTop',{configurable:true,get:()=>40});
        visualViewport.dispatchEvent(new Event('resize'));
      });
      await settle(page);
      const box=await page.locator('.composer').boundingBox();
      assert(box.y>=40 && box.y+box.height<=341,'visual viewport composer clipped');
      assert.equal(await page.locator('#input').inputValue(),'Typing while the software keyboard is open.');
      await shot(page,`${name}-keyboard`);
      // IME confirmation must not submit; Shift+Enter still inserts a newline.
      const count=await page.locator('.msg').count();
      await page.locator('#input').evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})));
      assert.equal(await page.locator('.msg').count(),count,'IME Enter submitted a message');
      await page.locator('#input').press('Shift+Enter');
      assert((await page.locator('#input').inputValue()).includes('\n'));
      await page.evaluate(()=>{delete visualViewport.height;delete visualViewport.offsetTop;visualViewport.dispatchEvent(new Event('resize'));});
    }

    // Both existing themes in the touch-emulated context.
    await page.emulateMedia({colorScheme:'light'});
    await page.setViewportSize({width:890,height:626});
    await page.goto(baseURL+'/');await settle(page);await shot(page,'landing-light');
    await geometry(page,'light theme');
    // Preserve the existing fine-pointer desktop sizing and keyboard workflow.
    const desktop=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'});
    const desktopPage=await desktop.newPage();
    desktopPage.on('pageerror',err=>errors.push(err.message));
    await desktopPage.goto(baseURL+'/plan/vanilla');
    await desktopPage.waitForFunction(()=>typeof unifiedChart!=='undefined'&&unifiedChart);
    assert.equal(await desktopPage.locator('.back-btn').evaluate(el=>el.getBoundingClientRect().width),32);
    assert(await desktopPage.evaluate(()=>document.documentElement.scrollWidth===innerWidth));
    await shot(desktopPage,'plan-desktop');
    await desktopPage.goto(baseURL+'/chat');
    assert(await desktopPage.locator('#input').evaluate(el=>document.activeElement===el));
    await desktop.close();
    assert.deepEqual(errors,[],'browser runtime errors');
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({browser:browser.version(),kind:'Chromium viewport and touch emulation, mock APIs; not Safari or actual iPhone Duo',results,errors},null,2));
    console.log(`PASS: ${results.length} layout checks; state, zoom, dialogs, scrolling, IME and synthetic keyboard checks. Screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
