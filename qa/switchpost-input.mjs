// Exercise the shipped settings UI with Chromium keyboard events and a synthetic Gamepad API device.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {serveRoots} from './http.mjs';
const {chromium} = createRequire(new URL('../tools/package.json', import.meta.url))('playwright-core');
const site = await serveRoots({game:resolve(process.argv[2] || 'examples/switchpost/dist')});
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  for (const [renderer, expectedBackend] of [['webgl2', 'Gl'], ['webgpu', 'BrowserWebGpu']]) {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.testPad = {axes:[0,0], buttons:Array.from({length:8}, () => ({pressed:false}))};
      Object.defineProperty(navigator, 'getGamepads', {value:() => [null, window.testPad]});
    });
    await page.goto('http://127.0.0.1:' + site.port + '/game/?renderer=' + renderer);
    await page.getByRole('button', {name:'Пауза'}).click();
    await page.locator('.bindings summary').click();
    await page.getByLabel('interact keyboard').selectOption('KeyF');
    await page.getByLabel('down gamepad').selectOption('Button5');
    await page.reload();
    await page.waitForFunction(() => window.engine);
    assert.equal(await page.evaluate(() => engine.backend()), expectedBackend);
    assert.deepEqual(await page.evaluate(() => engine.getBindings().interact.keyboard), ['KeyF']);
    await page.keyboard.press('e');
    const first = await page.evaluate(() => engine.state().tick);
    await page.waitForFunction(t => engine.state().tick > t + 15, first);
    assert.equal(await page.evaluate(() => engine.state().hud.values.closed), false);
    await page.keyboard.press('f');
    await page.waitForFunction(() => engine.state().hud.values.closed);
    await page.evaluate(() => {window.testPad.buttons[5].pressed = true;});
    await page.waitForFunction(() => engine.state().hud.values.selected === 'lev');
    await page.evaluate(() => {window.testPad.buttons[5].pressed = false;});
    await page.getByRole('button', {name:'Пауза'}).click();
    await page.locator('.bindings summary').click();
    await page.getByRole('button', {name:'Restore default controls'}).click();
    assert.deepEqual(await page.evaluate(() => engine.getBindings().interact.keyboard), ['Space','KeyE']);
    console.log(expectedBackend + ' Switchpost: persisted F toggles gate, gamepad button 5 selects Lev, defaults restored.');
    await page.close();
  }
} finally {
  await browser?.close(); site.server.close();
}
