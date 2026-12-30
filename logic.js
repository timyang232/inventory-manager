// Plain script, not a module, so both index.html and the Node tests can load it.

// `needs` lists main ingredients only; oil, salt, pepper and basic spices are assumed.
const RECIPES = [
  { name: 'Spinach omelette', needs: ['egg', 'spinach', 'cheese'], how: 'Wilt the spinach, pour over beaten eggs, add cheese and fold.' },
  { name: 'Egg fried rice', needs: ['rice', 'egg', 'onion', 'soy sauce'], how: 'Fry onion, scramble in the egg, add cooked cold rice and soy sauce.' },
  { name: 'Tomato pasta', needs: ['pasta', 'tomato', 'garlic'], how: 'Soften garlic, simmer the tomatoes 15 minutes, toss with pasta.' },
  { name: 'Creamy mushroom pasta', needs: ['pasta', 'mushroom', 'cream'], how: 'Brown the mushrooms, stir in cream, toss with pasta.' },
  { name: 'Chicken stir-fry', needs: ['chicken', 'pepper', 'onion', 'rice'], how: 'Cook the chicken through, add sliced vegetables, serve on rice.' },
  { name: 'Roast chicken and potatoes', needs: ['chicken', 'potato', 'carrot'], how: 'Roast everything at 200°C / 400°F until the chicken is cooked through.' },
  { name: 'Beef tacos', needs: ['beef', 'tortilla', 'cheese', 'tomato'], how: 'Brown the beef with spices, fill tortillas, top with cheese and tomato.' },
  { name: 'Bolognese', needs: ['beef', 'pasta', 'tomato', 'onion'], how: 'Brown beef and onion, simmer with tomatoes 30 minutes, serve on pasta.' },
  { name: 'Bean quesadillas', needs: ['tortilla', 'bean', 'cheese'], how: 'Fill tortillas with beans and cheese, crisp in a dry pan.' },
  { name: 'Lentil soup', needs: ['lentil', 'carrot', 'onion'], how: 'Soften onion and carrot, add lentils and water, simmer 30 minutes.' },
  { name: 'Potato hash with eggs', needs: ['potato', 'egg', 'onion'], how: 'Fry diced potato and onion until crisp, top with fried eggs.' },
  { name: 'Baked salmon and broccoli', needs: ['salmon', 'broccoli'], how: 'Bake both at 200°C / 400°F for 12 to 15 minutes.' },
  { name: 'Grilled cheese', needs: ['bread', 'cheese'], how: 'Butter the outside of the bread, fill with cheese, fry until golden.' },
  { name: 'Tuna salad sandwich', needs: ['tuna', 'bread', 'mayo'], how: 'Mix tuna with mayo, pile onto bread.' },
  { name: 'Banana pancakes', needs: ['banana', 'egg', 'flour', 'milk'], how: 'Mash banana, whisk in the rest, fry small pancakes.' },
  { name: 'Yogurt fruit bowl', needs: ['yogurt', 'berry'], how: 'Top the yogurt with berries.' },
];

const SOON_DAYS = 3;

const daysLeft = (item, today) =>
  item.expires ? (Date.parse(item.expires) - Date.parse(today)) / 864e5 : Infinity;

// Same day, or both undated (Infinity - Infinity is NaN): sort by name.
const byExpiry = today => (a, b) =>
  daysLeft(a, today) - daysLeft(b, today) || a.name.localeCompare(b.name);

const status = days => (days < 0 ? 'expired' : days <= SOON_DAYS ? 'soon' : 'ok');

function label(days) {
  if (days === Infinity) return 'no date';
  const n = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
  if (days < 0) return `expired ${n} ago`;
  return days === 0 ? 'use today' : `${n} left`;
}

const words = text =>
  (text.toLowerCase().match(/\p{L}+/gu) ?? []).map(w =>
    w.replace(/ies$/, 'y').replace(/(o|sh|ch)es$/, '$1').replace(/s$/, ''));

// shortcut: whole-word match, so "peanut butter" counts as "butter"; add per-recipe exclusions if that misleads.
const matches = (itemName, need) => {
  const have = words(itemName);
  return words(need).every(w => have.includes(w));
};

// Expired food is never suggested for cooking.
const usableFood = (items, today) =>
  items.filter(i => i.type === 'food' && daysLeft(i, today) >= 0).sort(byExpiry(today));

// Fewest missing ingredients first, then whichever uses the food closest to expiring.
function suggest(items, today) {
  const food = usableFood(items, today);
  return RECIPES.map(recipe => {
    const uses = [], missing = [];
    for (const need of recipe.needs) {
      const item = food.find(i => matches(i.name, need));
      if (item) uses.push(item); else missing.push(need);
    }
    return { ...recipe, uses, missing, soonest: Math.min(...uses.map(i => daysLeft(i, today))) };
  })
    .filter(r => r.uses.length > r.missing.length)
    .sort((a, b) => a.missing.length - b.missing.length || a.soonest - b.soonest)
    .slice(0, 5);
}

const RECEIPT_PROMPT = `These photos show one shopping receipt, possibly in overlapping parts. List the food and household supplies that were bought.

Reply with only JSON in this shape:
{"purchased": "2026-01-31", "unread": 0, "items": [{"name": "Baby spinach", "type": "food", "qty": 1, "days": 5}]}

- purchased: the date printed on the receipt as YYYY-MM-DD, or null if you cannot read it.
- unread: how many item lines you could not read. Leave those lines out of items; never guess what they say.
- name: a short everyday name with abbreviations spelled out, so "ORG BBY SPNCH" is "Baby spinach". No prices or product codes.
- type: "food" for anything eaten or drunk, "supply" for other household goods.
- qty: how many packages were bought. Use 1 for anything sold by weight.
- days: how many days after purchase it is usually best used by, unopened and stored the normal way. Choose the cautious end. Use null for supplies and for anything that keeps longer than a year.

List each product once, adding up repeated lines. Skip totals, tax, discounts, deposits, voided or refunded lines, and things that are not food or household supplies. If this is not a receipt, reply with an empty items list.`;

const addDays = (date, days) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);

// Claude's reading can be wrong or malformed, so keep only what fits the app's own item shape.
function fromReceipt(reply, today) {
  const age = -daysLeft({ expires: reply?.purchased }, today);
  const bought = age >= 0 && age <= 30 ? reply.purchased : today; // anything else is likely a misread date
  const items = (Array.isArray(reply?.items) ? reply.items : []).map(i => ({
    name: String(i?.name ?? '').trim().slice(0, 80),
    type: i?.type === 'supply' ? 'supply' : 'food',
    qty: String(Math.max(1, Math.round(i?.qty) || 1)),
    expires: Number.isFinite(i?.days) && i.days >= 0 && i.days <= 3650 ? addDays(bought, Math.round(i.days)) : '',
  })).filter(i => i.name);
  return { items, unread: Number.isInteger(reply?.unread) ? reply.unread : 0 };
}

if (typeof module !== 'undefined') module.exports = { daysLeft, status, label, matches, usableFood, suggest, fromReceipt };
