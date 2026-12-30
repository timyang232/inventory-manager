// Drives the real page in headless Chrome against stand-ins for Claude's `db` and `sample`.
// Set CHROME to the browser's path if it isn't in one of the usual places.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const execFile = require('node:util').promisify(require('node:child_process').execFile);

const chrome = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(p => p && fs.existsSync(p));

// Runs in the page, before its own scripts.
function standIns({ docs = {}, reply, photos = true }) {
  const store = new Map(Object.entries(docs));
  const listeners = new Set();
  const later = () => new Promise(done => setTimeout(done, 1));
  let ids = 0;
  const fake = window.fake = { store, reply, failing: false, prompts: [], notify: () => listeners.forEach(tell => tell()) };
  const metadata = { fromCache: false, hasPendingWrites: false };
  const snapshot = key => ({ id: key.split('/').pop(), exists: store.has(key), data: () => store.get(key), metadata });
  const write = async change => {
    await later();
    if (fake.failing) throw { code: 'unavailable', message: 'stand-in failure' };
    change();
    fake.notify();
  };
  const listen = tell => { listeners.add(tell); setTimeout(tell, 1); return () => listeners.delete(tell); };
  const doc = key => ({
    id: key.split('/').pop(),
    get: async () => { await later(); return snapshot(key); },
    set: data => write(() => store.set(key, JSON.parse(JSON.stringify(data)))),
    update: data => write(() => {
      if (!store.has(key)) throw { code: 'invalid_argument', message: 'no such document' };
      store.set(key, { ...store.get(key), ...JSON.parse(JSON.stringify(data)) });
    }),
    delete: () => write(() => store.delete(key)),
    onSnapshot: next => listen(() => next(snapshot(key))),
  });
  const collection = name => ({
    doc: (id = `new${++ids}`) => doc(`${name}/${id}`),
    add: async data => { const ref = collection(name).doc(); await ref.set(data); return ref; },
    onSnapshot: next => listen(() => next({
      docs: [...store.keys()].filter(key => key.startsWith(`${name}/`)).sort().map(snapshot),
      metadata,
    })),
  });
  const ask = async prompt => {
    fake.prompts.push(prompt);
    await later();
    if (fake.reply?.code) throw fake.reply;
    return fake.reply;
  };
  const sample = Object.assign(async prompt => ({ text: String(await ask(prompt)) }), {
    json: ask,
    limits: async () => (photos ? { images: { mediaTypes: ['image/png'] } } : {}),
  });
  window.claude = { use: async name => ({ db: { doc, collection }, sample })[name] ?? null };
}

// Runs in the page: what the scenarios below use to act and look.
function helpers() {
  const all = selector => [...document.querySelectorAll(selector)].filter(e => e.checkVisibility());
  return {
    all,
    settle: () => new Promise(done => setTimeout(done, 60)),
    day: n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); },
    found: () => all('#found input[aria-label="Item name"]').map(i => i.value),
    names: list => all(`#${list} .name`).map(e => e.textContent),
    press: label => {
      const button = all('button').find(b => b.textContent === label || b.ariaLabel === label);
      if (!button) throw new Error(`no visible button "${label}"`);
      button.click();
    },
    fill: (field, value) => {
      field.value = value;
      for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
    },
    scan: () => {
      const files = new DataTransfer();
      files.items.add(new File(['x'], 'receipt.png', { type: 'image/png' }));
      const input = document.getElementById('photo');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    },
    saved: (prefix = 'items/') => [...window.fake.store].filter(([key]) => key.startsWith(prefix)).map(([, data]) => data),
    text: id => document.getElementById(id).textContent,
  };
}

async function inPage(setup, scenario) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-ui-'));
  try {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('<head>', () =>
      `<head><base href="${pathToFileURL(__dirname)}/"><script>(${standIns})(${JSON.stringify(setup)})</script>`)
      + `<script>addEventListener('load', async () => {
          const page = (${helpers})();
          await page.settle();
          const out = await (${scenario})(page).then(value => ({ value }), error => ({ error: String(error.stack ?? error) }));
          document.body.append(Object.assign(document.createElement('pre'), { id: 'result', textContent: encodeURIComponent(JSON.stringify(out)) }));
        });</script>`;
    fs.writeFileSync(path.join(dir, 'page.html'), html);
    const { stdout } = await execFile(chrome, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${dir}/profile`,
      '--window-size=390,844', '--virtual-time-budget=20000', '--dump-dom', pathToFileURL(path.join(dir, 'page.html')).href],
    { timeout: 45000, maxBuffer: 1e8 });
    const result = stdout.match(/<pre id="result">([^<]*)<\/pre>/);
    assert.ok(result, 'the scenario did not finish');
    const { value, error } = JSON.parse(decodeURIComponent(result[1]));
    assert.equal(error, undefined);
    return value;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const ui = (name, setup, scenario, check) =>
  test(name, { skip: !chrome && 'Chrome not found', concurrency: true }, async () => check(await inPage(setup, scenario)));

test.describe('page', { concurrency: 4 }, () => {
  ui('adding by hand saves the item and clears the form', {}, async p => {
    p.fill(document.getElementById('item-name'), '  <b>Milk</b> ');
    p.press('Add');
    await p.settle();
    return { names: p.names('food'), saved: p.saved(), left: document.getElementById('item-name').value };
  }, r => {
    assert.deepEqual(r.names, ['<b>Milk</b>']);
    assert.equal(r.saved[0].name, '<b>Milk</b>');
    assert.equal(r.left, '');
  });

  ui('a failed save keeps what was typed and says so', {}, async p => {
    window.fake.failing = true;
    p.fill(document.getElementById('item-name'), 'Milk');
    p.press('Add');
    await p.settle();
    return { left: document.getElementById('item-name').value, message: p.text('message'), saved: p.saved() };
  }, r => {
    assert.equal(r.left, 'Milk');
    assert.match(r.message, /Couldn't save Milk/);
    assert.deepEqual(r.saved, []);
  });

  ui('items saved by the first version still show, sort and can be put back',
    { docs: { 'items/a': { name: 'Rice', type: 'food', qty: '1', expires: '' }, 'items/b': { name: 'Soap', type: 'supply', qty: '2', expires: '' }, 'items/c': { name: 'Eggs', type: 'food', qty: '12', expires: '2099-01-01' } } },
    async p => {
      const before = [p.names('food'), p.names('supply')];
      p.press('Used up Eggs');
      await p.settle();
      const gone = p.names('food');
      p.press('Undo');
      await p.settle();
      return { before, gone, after: p.names('food'), eggs: window.fake.store.get('items/c') };
    }, r => {
      assert.deepEqual(r.before, [['Eggs', 'Rice'], ['Soap']]);
      assert.deepEqual(r.gone, ['Rice']);
      assert.deepEqual(r.after, ['Eggs', 'Rice']);
      assert.deepEqual(r.eggs, { name: 'Eggs', type: 'food', qty: '12', expires: '2099-01-01' });
    });

  ui('a scanned receipt is saved only after it is confirmed',
    { reply: { purchased: null, unread: 1, items: [{ name: 'Milk', type: 'food', qty: 1, days: 7 }, { name: 'Dish soap', type: 'supply', qty: 1, days: null }] } },
    async p => {
      p.scan();
      await p.settle();
      const before = { saved: p.saved().length, note: p.text('review-note') };
      p.press('Skip Dish soap');
      p.press('Add 1 item');
      await p.settle();
      return { before, saved: p.saved(), open: p.all('#review').length, week: p.day(7), draft: p.saved('drafts/') };
    }, r => {
      assert.deepEqual(r.draft, []);
      assert.equal(r.before.saved, 0);
      assert.match(r.before.note, /1 line couldn't be read/);
      assert.deepEqual(r.saved.map(i => i.name), ['Milk']);
      assert.equal(r.saved[0].expires, r.week);
      assert.equal(r.open, 0);
    });

  ui('a receipt that fails halfway keeps only the unsaved rows, so a retry adds nothing twice',
    { reply: { items: [{ name: 'Milk', days: 7 }, { name: 'Bread', days: 4 }] } },
    async p => {
      p.scan();
      await p.settle();
      const { store } = window.fake;
      const set = store.set.bind(store);
      store.set = (key, data) => { set(key, data); if (key.startsWith('items/')) window.fake.failing = true; };
      p.press('Add 2 items');
      await p.settle();
      const left = p.found(), message = p.text('message');
      store.set = set;
      window.fake.failing = false;
      p.press('Add 1 item');
      await p.settle();
      return { left, message, saved: p.saved().map(i => i.name).sort() };
    }, r => {
      assert.deepEqual(r.left, ['Bread']);
      assert.match(r.message, /Couldn't save Bread/);
      assert.deepEqual(r.saved, ['Bread', 'Milk']);
    });

  ui('a typical date is filled in for known food, but never over a typed one', {}, async p => {
    const [name, date] = ['item-name', 'item-expires'].map(id => document.getElementById(id));
    p.fill(name, 'Milk');
    const milk = date.value;
    p.press('Add');
    await p.settle();
    const cleared = [date.value, p.text('item-note')];
    p.fill(date, '2099-01-01');
    p.fill(name, 'Milk');
    p.press('Add');
    await p.settle();
    p.fill(name, 'Milk');
    p.fill(name, 'Batteries');
    return { milk, cleared, week: p.day(7), changed: date.value, saved: p.saved().map(i => [i.expires, i.estimated]) };
  }, r => {
    assert.equal(r.milk, r.week);
    assert.deepEqual(r.cleared, ['', '']);
    assert.deepEqual(r.saved, [[r.week, true], ['2099-01-01', false]]);
    assert.equal(r.changed, '');
  });

  ui('freezing, thawing and correcting a date', {}, async p => {
    window.fake.store.set('items/a', { name: 'Chicken breast', type: 'food', qty: '1', expires: p.day(1), estimated: true });
    window.fake.notify();
    await p.settle();
    const badge = () => p.all('#food .badge')[0].textContent;
    const out = [badge()];
    p.press('Froze it');
    await p.settle();
    out.push(badge());
    p.press('Thawed');
    await p.settle();
    out.push(badge());
    const hidden = p.all('#food input').length;
    p.press('Edit Chicken breast');
    p.fill(p.all('#food input[type=date]')[0], p.day(-2));
    await p.settle();
    out.push(badge(), p.all('#food .hint')[0].textContent, p.all('#food button').map(b => b.textContent), hidden);
    return out;
  }, r => {
    assert.deepEqual(r.slice(0, 4), ['about 1 day left', 'frozen, about 270 days left', 'about 1 day left', '2 days past date']);
    assert.match(r[4], /Throw it out\.$/);
    assert.deepEqual(r[5], ['Edit', 'Remove']);
    assert.equal(r[6], 0);
  });

  ui('something used up can go on the shopping list, once', { docs: { 'items/a': { name: 'Milk', type: 'food', qty: '2', expires: '2099-01-01' }, 'shopping/s': { name: 'milk', type: 'food', got: true } } }, async p => {
    const count = p.all('#food .what')[0].textContent;
    p.press('Used up Milk');
    await p.settle();
    p.press('Buy again');
    await p.settle();
    return { count, items: p.saved(), shopping: p.saved('shopping/'), bar: p.all('#bar').length };
  }, r => {
    assert.match(r.count, /^Milk × 2/);
    assert.deepEqual(r.items, []);
    assert.deepEqual(r.shopping, [{ name: 'milk', type: 'food', got: false }]);
    assert.equal(r.bar, 0);
  });

  ui('ticked shopping moves to the inventory with a typical date', {}, async p => {
    for (const name of ['Milk', 'Dish soap', 'Eggs']) {
      p.fill(document.getElementById('shop-name'), name);
      p.press('Add to list');
      await p.settle();
    }
    const listed = p.all('#shop li').map(li => li.textContent);
    for (const i of [0, 2]) { p.all('#shop input')[i].click(); await p.settle(); }
    p.press('Put 2 ticked in my inventory');
    await p.settle();
    return { listed, left: p.saved('shopping/').map(s => s.name), food: p.names('food'), supplies: p.names('supply'), items: p.saved(), week: p.day(7) };
  }, r => {
    assert.deepEqual(r.listed, ['Dish soap', 'Eggs', 'Milk']);
    assert.deepEqual([r.left, r.food, r.supplies], [['Eggs'], ['Milk'], ['Dish soap']]);
    assert.deepEqual(r.items.find(i => i.name === 'Milk'), { name: 'Milk', type: 'food', qty: '1', expires: r.week, estimated: true });
  });

  ui('buying something takes it off the shopping list, whichever way it was added',
    { docs: Object.fromEntries(['cheese', 'butter', 'rice', 'berries', 'eggs'].map(name => [`shopping/${name}`, { name, type: 'food', got: false }])),
      reply: { items: [{ name: 'Cheese, sharp', days: 20 }, { name: 'Peanut butter', days: null }, { name: 'Strawberries', days: 2 }, { name: 'Eggs 12 count', days: 21 }] } },
    async p => {
      p.scan();
      await p.settle();
      p.press('Add 4 items');
      await p.settle();
      p.fill(document.getElementById('item-name'), 'Brown rice');
      p.press('Add');
      await p.settle();
      return p.saved('shopping/').map(s => s.name);
    }, r => assert.deepEqual(r, ['butter', 'berries']));

  ui('a missing ingredient goes on the shopping list from the recipe', { docs: { 'items/a': { name: 'Eggs', type: 'food', qty: '6', expires: '' }, 'items/b': { name: 'Spinach', type: 'food', qty: '1', expires: '' } } }, async p => {
    p.press('Put cheese on shopping list');
    await p.settle();
    return [p.saved('shopping/').map(s => s.name), p.all('#cook button').filter(b => b.textContent === 'Put on shopping list').length, p.text('cook').includes('You still need: cheese')];
  }, r => assert.deepEqual(r, [['cheese'], 0, true]));

  const kitchen = { 'items/a': { name: 'Eggs', type: 'food', qty: '6', expires: '2099-01-01' }, 'items/b': { name: 'Spinach', type: 'food', qty: '1', expires: '2099-01-01' }, 'items/c': { name: 'Feta', type: 'food', qty: '1', expires: '2099-01-01' } };
  const omelette = { meals: [{ name: 'Feta omelette', minutes: 15, uses: ['Eggs', 'Spinach', 'Feta'], missing: ['dill'], how: 'Whisk and fry until set.' }] };

  ui('Claude\'s meal ideas replace the built-in ones and clear what a meal finished', { docs: kitchen, reply: omelette }, async p => {
    const before = p.text('cook').includes('Feta omelette');
    p.press('Ask Claude for meal ideas');
    await p.settle();
    const cards = p.all('#cook strong').map(e => e.textContent);
    const kept = p.saved('drafts/').length;
    p.press('Cooked Feta omelette');
    const ticks = p.all('.finish input').map(i => i.checked);
    p.all('.finish input')[2].click();
    window.fake.notify(); // a sync must not reset the ticks
    await p.settle();
    p.press('Remove ticked');
    await p.settle();
    const left = p.names('food'), bar = p.text('gone');
    p.press('Undo');
    await p.settle();
    return { before, cards, kept, ticks, left, bar, back: p.names('food') };
  }, r => {
    assert.equal(r.before, false);
    assert.deepEqual([r.cards, r.kept], [['Feta omelette'], 1]);
    assert.deepEqual(r.ticks, [false, true, true]); // one of six eggs doesn't finish the eggs
    assert.deepEqual([r.left, r.bar, r.back], [['Eggs', 'Feta'], 'Spinach removed.', ['Eggs', 'Feta', 'Spinach']]);
  });

  ui('several finished ingredients can be put back or bought again together', { docs: { ...kitchen, 'drafts/meals': { date: new Date().toLocaleDateString('sv'), ...omelette } } }, async p => {
    const cook = async () => {
      p.press('Cooked Feta omelette');
      p.press('Remove ticked');
      await p.settle();
    };
    await cook();
    const bar = p.text('gone');
    p.press('Undo');
    await p.settle();
    const back = p.saved().length;
    await cook();
    p.press('Buy again');
    await p.settle();
    return { bar, back, items: p.saved().map(i => i.name), shopping: p.saved('shopping/').map(s => s.name) };
  }, r => assert.deepEqual(r, { bar: '2 items removed.', back: 3, items: ['Eggs'], shopping: ['Spinach', 'Feta'] }));

  ui('a date corrected on a receipt is used the next time', { docs: { 'items/y': { name: 'Yogurt', type: 'food', qty: '1', expires: '2099-01-01' } }, reply: { items: [{ name: 'Yogurt', days: 7 }] } }, async p => {
    p.scan();
    await p.settle();
    const note = p.all('#found .hint')[0].textContent;
    p.fill(p.all('#found input[type=date]')[0], p.day(14));
    p.press('Add 1 item');
    await p.settle();
    p.fill(document.getElementById('item-name'), 'yogurt');
    return { note, saved: Object.keys(p.saved().find(i => i.expires === p.day(14))).sort(), next: document.getElementById('item-expires').value, want: p.day(14) };
  }, r => {
    assert.match(r.note, /Already in your list: Yogurt/);
    assert.deepEqual(r.saved, ['estimated', 'expires', 'name', 'qty', 'type']);
    assert.equal(r.next, r.want);
  });

  ui('everything fits a narrow phone', {
    docs: { ...kitchen, 'drafts/meals': { date: new Date().toLocaleDateString('sv'), ...omelette },
      'items/d': { name: 'Boneless skinless chicken thighs family pack', type: 'food', qty: '2', expires: new Date().toLocaleDateString('sv'), estimated: true },
      'shopping/s': { name: 'Extra virgin olive oil from the market', type: 'food', got: true } },
    reply: { items: [{ name: 'Spinach', days: 3 }] },
  }, async p => {
    document.documentElement.style.width = '360px'; // Chrome's own window can't be this narrow
    p.press('Edit Boneless skinless chicken thighs family pack');
    p.press('Cooked Feta omelette');
    p.press('Used up Eggs');
    p.scan();
    await p.settle();
    return p.all('body *').filter(e => e.getBoundingClientRect().right > 361 && !e.closest('#bar')).map(e => `${e.tagName} ${e.id || e.textContent.slice(0, 30)}`);
  }, wide => assert.deepEqual(wide, []));

  ui('yesterday\'s ideas are not shown today', { docs: { ...kitchen, 'drafts/meals': { date: '2020-01-01', ...omelette } } },
    async p => p.all('#cook strong').map(e => e.textContent), cards => assert.ok(cards.length && !cards.includes('Feta omelette')));

  const scanned = { 'drafts/receipt': { unread: 0, items: [
    { id: 'x1', name: 'Milk', type: 'food', qty: '1', expires: '2099-01-01' }, { id: 'x2', name: 'Bread', type: 'food', qty: '1', expires: '' }] } };

  ui('a scanned receipt is still there after the page was closed', { docs: scanned }, async p => {
    const found = p.found();
    p.fill(p.all('#found input[aria-label="Item name"]')[1], 'Rye bread');
    await p.settle();
    const kept = p.saved('drafts/')[0].items.map(i => i.name);
    p.press('Add 2 items');
    await p.settle();
    return { found, kept, saved: p.saved(), draft: p.saved('drafts/') };
  }, r => {
    assert.deepEqual(r.found, ['Milk', 'Bread']);
    assert.deepEqual(r.kept, ['Milk', 'Rye bread']);
    assert.deepEqual(r.saved, [{ name: 'Milk', type: 'food', qty: '1', expires: '2099-01-01', estimated: false }, { name: 'Rye bread', type: 'food', qty: '1', expires: '', estimated: false }]);
    assert.deepEqual(r.draft, []);
  });

  ui('a receipt added on one device leaves the review on the other', { docs: scanned }, async p => {
    const before = p.found().length;
    window.fake.store.delete('drafts/receipt');
    window.fake.notify();
    await p.settle();
    return [before, p.all('#review').length];
  }, r => assert.deepEqual(r, [2, 0]));

  ui('a row finished on another device goes away even while a row is being edited', { docs: scanned }, async p => {
    const [milk, bread] = p.all('#found input[aria-label="Item name"]');
    bread.focus();
    bread.value = 'Rye bread';
    window.fake.store.set('drafts/receipt', { unread: 0, items: [{ id: 'x2', name: 'Bread', type: 'food', qty: '1', expires: '' }] });
    window.fake.notify();
    await p.settle();
    const during = p.found();
    bread.dispatchEvent(new Event('change', { bubbles: true }));
    bread.blur();
    await p.settle();
    return { during, draft: p.saved('drafts/')[0].items.map(i => i.name), gone: !milk.isConnected };
  }, r => assert.deepEqual(r, { during: ['Rye bread'], draft: ['Rye bread'], gone: true }));

  ui('a receipt whose copy could not be saved stays on screen', { reply: { items: [{ name: 'Milk', days: 7 }] } }, async p => {
    window.fake.failing = true;
    p.scan();
    await p.settle();
    window.fake.notify();
    await p.settle();
    return [p.found(), p.text('message')];
  }, ([found, message]) => {
    assert.deepEqual(found, ['Milk']);
    assert.match(message, /Couldn't save your scanned receipt/);
  });

  ui('undo stays within reach while a receipt waits', { docs: { ...scanned, ...kitchen } }, async p => {
    p.press('Used up Feta');
    await p.settle();
    const bar = document.getElementById('bar').getBoundingClientRect(), add = document.getElementById('save-found').getBoundingClientRect();
    p.press('Undo');
    await p.settle();
    return { apart: bar.bottom <= add.top || bar.top >= add.bottom, seen: bar.top >= 0 && bar.bottom <= innerHeight, names: p.names('food') };
  }, r => assert.deepEqual(r, { apart: true, seen: true, names: ['Eggs', 'Feta', 'Spinach'] }));

  ui('the links on top jump to each list', { docs: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`items/${i}`, { name: `Item ${i}`, type: 'food', qty: '1', expires: '' }])) }, async p => {
    p.press('Food');
    return [Math.round(document.getElementById('food-title').getBoundingClientRect().top), document.activeElement.id];
  }, r => assert.deepEqual(r, [0, 'food-title']));

  ui('typing the next item while the last one is saving loses nothing', {}, async p => {
    const name = document.getElementById('item-name');
    p.fill(name, 'Milk');
    p.press('Add');
    name.value = 'Bread';
    await p.settle();
    return [name.value, p.names('food')];
  }, r => assert.deepEqual(r, ['Bread', ['Milk']]));

  ui('the next item never gets the date of the last one', {}, async p => {
    const name = document.getElementById('item-name'), expires = document.getElementById('item-expires');
    p.fill(name, 'Milk');
    p.fill(expires, p.day(26));
    p.press('Add');
    p.fill(name, 'Chicken breast');
    await p.settle();
    const shown = [name.value, expires.value];
    p.press('Add');
    await p.settle();
    return { shown, saved: p.saved(), tomorrow: p.day(1), milk: p.day(26) };
  }, r => {
    assert.deepEqual(r.shown, ['Chicken breast', r.tomorrow]);
    assert.deepEqual(r.saved.map(i => [i.name, i.expires, i.estimated]), [['Milk', r.milk, false], ['Chicken breast', r.tomorrow, true]]);
  });

  ui('a receipt scanned on the phone survives adding another one on the computer', { docs: scanned }, async p => {
    p.press('Add 2 items');
    window.fake.store.set('drafts/receipt', { unread: 1, items: [...window.fake.store.get('drafts/receipt').items, { id: 'p1', name: 'Pears', type: 'food', qty: '1', expires: '' }] });
    window.fake.notify();
    await p.settle();
    return { saved: p.saved().map(i => i.name), draft: p.saved('drafts/')[0]?.items.map(i => i.name), found: p.found(), note: p.text('review-note') };
  }, r => {
    assert.deepEqual([r.saved, r.draft, r.found], [['Milk', 'Bread'], ['Pears'], ['Pears']]);
    assert.match(r.note, /1 line couldn't be read/);
  });

  ui('a receipt scanned on the phone survives an edit on the computer', { docs: scanned }, async p => {
    const bread = p.all('#found input[aria-label="Item name"]')[1];
    bread.focus();
    window.fake.store.set('drafts/receipt', { unread: 0, items: [...window.fake.store.get('drafts/receipt').items, { id: 'p1', name: 'Pears', type: 'food', qty: '1', expires: '' }] });
    window.fake.notify();
    await p.settle();
    p.fill(bread, 'Rye bread');
    await p.settle();
    const kept = p.saved('drafts/')[0].items.map(i => i.name);
    p.press('Skip Pears');
    await p.settle();
    return { kept, after: p.saved('drafts/')[0].items.map(i => i.name) };
  }, r => assert.deepEqual(r, { kept: ['Milk', 'Rye bread', 'Pears'], after: ['Milk', 'Rye bread'] }));

  ui('meat that went straight to the freezer can be added as frozen', { reply: { items: [{ name: 'Chicken thighs', days: 1 }, { name: 'Bread', days: 4 }] } }, async p => {
    p.scan();
    await p.settle();
    const boxes = p.all('#found input[type=checkbox]'), dates = () => p.all('#found input[type=date]')[0].value;
    const seen = [dates()];
    boxes[0].click();
    seen.push(dates());
    boxes[0].click();
    seen.push(dates());
    boxes[0].click();
    await p.settle();
    const kept = p.saved('drafts/')[0].items.map(i => !!i.frozen);
    p.press('Add 2 items');
    await p.settle();
    return { boxes: boxes.length, seen, want: [p.day(1), p.day(270), p.day(1)], kept, saved: p.saved(), learned: p.saved('drafts/').length };
  }, r => {
    assert.equal(r.boxes, 1); // bread can wait for "Froze it" in the list
    assert.deepEqual(r.seen, r.want);
    assert.deepEqual(r.kept, [true, false]);
    assert.deepEqual(r.saved.map(i => [i.name, i.frozen, i.estimated, i.expires === r.want[1]]), [['Chicken thighs', true, true, true], ['Bread', undefined, true, false]]);
    assert.equal(r.learned, 0);
  });

  ui('the keyboard stays where it was when the lists are redrawn', { docs: { ...kitchen, 'shopping/s': { name: 'Tea', type: 'food', got: false } } }, async p => {
    const at = () => document.activeElement.ariaLabel || document.activeElement.id;
    const cooked = p.all('#cook button').find(b => b.textContent === 'Cooked it');
    cooked.focus();
    const before = at();
    window.fake.notify();
    await p.settle();
    const after = at();
    p.press(before);
    p.all('.finish button')[1].focus();
    p.press('Cancel');
    const cancelled = at();
    p.all('#shop input')[0].focus();
    p.all('#shop input')[0].click();
    await p.settle();
    return { same: before === after && before !== '', cancelled, shop: at() };
  }, r => assert.deepEqual(r, { same: true, cancelled: 'cook-title', shop: 'Tea' }));

  ui('discarding a scanned receipt saves nothing', { docs: scanned }, async p => {
    p.press('Discard');
    await p.settle();
    return [p.all('#review').length, window.fake.store.size];
  }, r => assert.deepEqual(r, [0, 0]));

  ui('the add button stays on screen under a long receipt',
    { reply: { items: Array.from({ length: 40 }, (_, i) => ({ name: `Item ${i}`, days: 5 })) } },
    async p => {
      p.scan();
      await p.settle();
      document.getElementById('review').scrollIntoView();
      const box = document.getElementById('save-found').getBoundingClientRect();
      return { bottom: box.bottom, height: innerHeight, sideways: document.documentElement.scrollWidth - innerWidth };
    }, r => {
      assert.ok(r.bottom <= r.height, `${r.bottom} is below ${r.height}`);
      assert.ok(r.sideways <= 0);
    });

  ui('scanning problems are explained', { reply: { code: 'rate_limited' } }, async p => {
    p.scan();
    await p.settle();
    return p.text('message');
  }, message => assert.match(message, /usage limit/));
});
