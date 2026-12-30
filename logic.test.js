const test = require('node:test');
const assert = require('node:assert');
const { daysLeft, status, label, matches, usableFood, suggest, fromReceipt, estimate, isRisky, canFreeze, freeze, thaw, hint, guessType, atHand, mealsPrompt, fromMeals, lesson } = require('./logic.js');

const today = '2026-12-29';
const food = (name, expires = '') => ({ name, expires, type: 'food', qty: 1 });

test('expiry counts whole days across a year end', () => {
  assert.equal(daysLeft(food('milk', '2027-01-01'), today), 3);
  assert.equal(daysLeft(food('milk', '2026-12-28'), today), -1);
  assert.equal(daysLeft(food('salt'), today), Infinity);
});

test('status and label at the boundaries', () => {
  assert.deepEqual([-1, 0, 3, 4, Infinity].map(status), ['expired', 'soon', 'soon', 'ok', 'ok']);
  const dates = ['2026-12-28', today, '2026-12-30', '2027-01-02', ''];
  assert.deepEqual(dates.map(d => label(food('x', d), today)), ['1 day past date', 'use today', '1 day left', '4 days left', 'no date']);
  assert.equal(label({ ...food('x', '2027-01-02'), estimated: true }, today), 'about 4 days left');
  assert.equal(label({ ...food('x', '2027-01-02'), estimated: true, frozen: true }, today), 'frozen, about 4 days left');
});

test('a date is suggested only for food whose name ends in something the table knows', () => {
  assert.equal(estimate('Whole milk 1 gallon', today), '2027-01-05');
  assert.equal(estimate('Chicken breasts, boneless', today), '2026-12-30');
  assert.equal(estimate('Cherry tomatoes', today), '2027-01-05'); // tomatoes, not cherries
  assert.equal(estimate('Turkey bacon', today), '2027-01-05'); // bacon, not turkey
  assert.equal(estimate('Rotisserie chicken', today), '2027-01-01'); // cooked, not raw
  assert.equal(estimate('Eggs 12 count', today), '2027-01-19');
  for (const name of ['Peanut butter', 'Almond milk', 'Chicken broth', 'Blueberry muffins', 'Frozen berries', 'Eggplant', 'Bananas', 'Whole', '']) {
    assert.equal(estimate(name, today), '', name);
  }
});

test('meat past its date is never called fine, other food is not called dangerous', () => {
  const past = '2026-12-27';
  assert.ok(isRisky(food('Ground beef')) && isRisky(food('Leftover chili')) && !isRisky(food('Milk')));
  assert.match(hint(food('Salmon fillets', past), today), /Throw it out\.$/);
  assert.match(hint({ ...food('Salmon', past), estimated: true }, today), /unless the package shows a later date/);
  assert.match(hint(food('Bread', past), today), /^Often still fine/);
  for (const name of ['Ham', 'Smoked salmon', 'Chicken salad', 'Meatballs']) assert.match(hint(food(name, past), today), /^If it has meat, fish/, name);
  assert.match(hint(food('Chicken thighs family pack', past), today), /Throw it out\.$/);
  assert.match(hint(food('Frozen shrimp', past), today), /stays safe/);
  for (const name of ['Leftover frozen pizza', 'Cooked frozen shrimp']) assert.match(hint(food(name, past), today), /Throw it out\.$/, name);
  for (const name of ['Thawed frozen chicken', 'Chicken and potatoes', 'Beef and broccoli', 'Shrimp with peppers', 'Ham and cheese']) {
    assert.match(hint(food(name, past), today), /^If it has meat, fish/, name);
  }
  assert.match(hint({ ...food('Salmon', past), frozen: true }, today), /stays safe/);
  assert.equal(hint(food('Salmon', today), today), '');
  assert.equal(hint({ ...food('Batteries', past), type: 'supply' }, today), '');
});

test('freezing is offered only in time, and thawed food gets a short date again', () => {
  assert.ok(canFreeze(food('Chicken', today), today));
  assert.ok(!canFreeze(food('Chicken', '2026-12-28'), today)); // too late
  assert.ok(!canFreeze(food('Milk', '2027-01-20'), today)); // no hurry
  assert.ok(!canFreeze(food('Lettuce', today), today)); // doesn't freeze well
  assert.ok(!canFreeze({ ...food('Chicken', today), frozen: true }, today));
  const frozen = { ...food('Chicken', today), ...freeze(food('Chicken'), today) };
  assert.deepEqual([frozen.frozen, frozen.estimated, daysLeft(frozen, today)], [true, true, 270]);
  assert.deepEqual(thaw(frozen, today), { frozen: false, estimated: true, expires: '2026-12-30' });
  assert.equal(thaw(food('Mystery stew'), today).expires, '2026-12-30');
});

test('ingredients match whole words, ignoring plurals', () => {
  assert.ok(matches('Large Eggs', 'egg'));
  assert.ok(matches('Cherry tomatoes', 'tomato'));
  assert.ok(matches('Frozen berries', 'berry'));
  assert.ok(!matches('Eggplant', 'egg'));
  assert.ok(!matches('Hot sauce', 'soy sauce'));
  assert.ok(matches('Soy sauce', 'soy sauce'));
  assert.ok(!matches('Peanut butter', 'butter') && !matches('Oat milk', 'milk'));
  assert.ok(matches('Peanut butter', 'peanut butter'));
  assert.ok(!matches('Milk', '7')); // nothing to look for matches nothing
  for (const [item, need] of [['Ice cream', 'cream'], ['Chicken broth', 'chicken'], ['Egg noodles', 'eggs'], ['Chocolate milk', 'milk']]) {
    assert.ok(!matches(item, need), item);
  }
  for (const [item, need] of [['Boneless chicken thighs, family pack', 'chicken'], ['Tomatoes, canned', 'tomato'], ['Spaghetti', 'pasta'], ['Sharp cheddar', 'cheese'], ['Chicken breast', 'chicken breast'], ['Large eggs', 'Eggs, large']]) {
    assert.ok(matches(item, need), item);
  }
});

test('things for the house are told from food', () => {
  assert.deepEqual(['Dish soap', 'Paper towels', 'AA batteries', 'Milk', 'Chicken wings'].map(guessType), ['supply', 'supply', 'supply', 'food', 'food']);
});

test('expired food and supplies are never cooked with', () => {
  const items = [food('bread', '2026-12-28'), { ...food('cheese'), type: 'supply' }, food('egg', today)];
  assert.deepEqual(usableFood(items, today).map(i => i.name), ['egg']);
});

test('complete recipes come first, then the soonest to expire', () => {
  const items = [
    food('bread', '2027-01-20'), food('cheese', '2027-01-20'),
    food('salmon', '2026-12-30'), food('broccoli'),
    food('egg', today), food('potatoes', today),
  ];
  const result = suggest(items, today);
  assert.deepEqual(result.slice(0, 2).map(r => r.name), ['Baked salmon and broccoli', 'Grilled cheese']);
  const hash = result.find(r => r.name === 'Potato hash with eggs');
  assert.deepEqual(hash.missing, ['onion']);
  assert.deepEqual(suggest([], today), []);
});

test('ties and undated food sort by name', () => {
  const items = [food('salt'), food('flour'), food('milk', today), food('egg', today)];
  assert.deepEqual(usableFood(items, today).map(i => i.name), ['egg', 'milk', 'flour', 'salt']);
});

test('receipt items count shelf life from the purchase date', () => {
  const { items, unread } = fromReceipt({ purchased: '2026-12-27', unread: 2, items: [
    { name: ' Baby spinach ', type: 'food', qty: 2, days: 5 },
    { name: 'Dish soap', type: 'supply', qty: 1, days: null },
  ] }, today);
  assert.deepEqual(items, [
    { name: 'Baby spinach', type: 'food', qty: '2', expires: '2027-01-01', estimated: true },
    { name: 'Dish soap', type: 'supply', qty: '1', expires: '', estimated: false },
  ]);
  assert.equal(unread, 2);
});

test('an unreadable, future or long-past purchase date falls back to today', () => {
  for (const purchased of [null, undefined, 'smudged', '2027-02-01', '2025-12-27']) {
    const { items } = fromReceipt({ purchased, items: [{ name: 'Milk', days: 7 }] }, today);
    assert.equal(items[0].expires, '2027-01-05', String(purchased));
  }
});

test('a corrected date is remembered, but never for risky food', () => {
  const learned = lesson(food('Greek Yogurts', '2027-01-12'), '2027-01-05', today);
  assert.deepEqual(learned, { 'greek yogurt': 14 });
  assert.equal(estimate('greek yogurt', today, learned), '2027-01-12');
  assert.equal(estimate('Yogurt', today, learned), '2027-01-05');
  const { items } = fromReceipt({ purchased: '2026-12-28', items: [{ name: 'Greek yogurt', days: 7 }] }, today, learned);
  assert.equal(items[0].expires, '2027-01-11');
  for (const [item, suggested] of [[food('Chicken breast', '2027-01-12'), ''], [food('Milk', '2027-01-05'), '2027-01-05'], [food('Milk'), '2027-01-05'],
    [food('Milk', '2026-12-01'), ''], [food('Milk', '2062-01-01'), ''], [{ ...food('Tape', '2027-01-12'), type: 'supply' }, ''],
    ...['Ham', 'Beef brisket', 'Ground veal', 'Sushi', 'Chicken and potatoes'].map(name => [food(name, '2027-01-12'), '2026-12-31']),
    [{ ...food('Bread', '2027-03-28'), frozen: true }, '']]) {
    assert.equal(lesson(item, suggested, today), undefined, `${item.name} ${item.expires}`);
  }
});

test('Claude is told only about food that can still be eaten', () => {
  const prompt = mealsPrompt([food('Milk', '2027-01-01'), food('Old ham', '2026-12-01'), { ...food('Bleach'), type: 'supply' }, food('Rice')], today);
  assert.match(prompt, /"Milk","qty":1,"daysLeft":3/);
  assert.match(prompt, /"Rice","qty":1,"daysLeft":null/);
  assert.doesNotMatch(prompt, /Old ham|Bleach/);
});

test('meal ideas follow what is really in the house', () => {
  const [meal, ...rest] = fromMeals({ meals: [
    { name: 'Omelette', minutes: 15, uses: ['Large eggs', 'Eggs'], missing: ['cheese'], how: 'Fry.' },
    { name: 'No steps', uses: ['Eggs'] }, null, { name: 'Nothing used', how: 'x', uses: 'Eggs' }] });
  assert.deepEqual(rest, []);
  assert.deepEqual(meal.needs, ['Large eggs', 'Eggs', 'cheese']);
  const now = atHand(meal, [food('Large eggs', today), food('Eggs'), food('cheese', '2026-12-01')], today);
  assert.deepEqual([now.uses.map(i => i.name), now.missing], [['Large eggs', 'Eggs'], ['cheese']]);
  for (const reply of [null, [], {}, { meals: 'x' }, { meals: [{}] }]) assert.deepEqual(fromMeals(reply), []);
});

test('malformed receipt replies never throw or produce bad items', () => {
  for (const reply of [null, [], 'no', {}, { items: 'x' }, { items: [null, {}, { name: '  ' }] }]) {
    assert.deepEqual(fromReceipt(reply, today), { items: [], unread: 0 });
  }
  const odd = { items: [{ name: 'x'.repeat(200), type: 'gadget', qty: -3, days: 1e12 }, { name: 'Rice', qty: 'two', days: '9' }] };
  assert.deepEqual(fromReceipt(odd, today).items, [
    { name: 'x'.repeat(80), type: 'food', qty: '1', expires: '', estimated: false },
    { name: 'Rice', type: 'food', qty: '1', expires: '', estimated: false },
  ]);
});
