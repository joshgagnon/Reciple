#!/usr/bin/env node
// Builds Reciple's data from TheMealDB. Needs Node 18+, no packages.
//
//   node fetch-meals.mjs             fetch, clean, download photos, write puzzles.json
//   (familiar.txt lists the dishes the game uses)
//   node fetch-meals.mjs --rebuild   throw away the existing day order and start again
//
// Run it in the folder that holds index.html. It writes:
//   puzzles.json   what the game loads
//   images/        one photo per meal (the names don't give the answer away)
//   review.html    contact sheet: tick bad photos, paste the ids into exclude.txt, run again
//   review/        the same as Markdown pages, which GitHub can show
//   .cache/        raw API answers, so later runs are quick (delete it to refresh)
//
// Days already in puzzles.json keep their place, so running this again never
// changes a puzzle people have played. New meals are added as later days.
//
// Settings (environment): MEALDB_KEY (default "1", the public test key), MEALDB_API

import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const KEY = process.env.MEALDB_KEY || '1';
const API = process.env.MEALDB_API || `https://www.themealdb.com/api/json/v1/${KEY}`;
const REBUILD = process.argv.includes('--rebuild');
const PAUSE = 250; // ms between requests, to be polite

// ---------- ingredient clean-up: edit these to taste ----------

// Never counted, in either direction.
const STAPLE = /^(salt|sea salt|kosher salt|pepper|black pepper|white pepper|salt and pepper|(cold |hot |warm |boiling )?water|ice|.*\boil|cooking spray)$/;

// First match wins, so specific things come before general ones.
// [pattern, name], or [pattern, null] for things that are never counted.
const RULES = [
  // too vague, or not something anyone would guess
  [/colou?ring|^(mixed )?(seasoning|seed|fruit|vegetables?|grain)s?$|all.purpose seasoning|(fruit|seafood|bread) mix$|roasted vegetables?|stir.fry vegetables?|shredded meat|ice cubes?|meat tenderi/, null],
  [/^(coarse|kosher|sea|celery|garlic|onion|table|himalayan|flaky|fine) salt/, null], [/peppercorns?$|kampot pepper/, null],

  // names that contain another ingredient's name
  [/breadfruit/, 'breadfruit'], [/enchilada sauce/, 'enchilada sauce'], [/tortilla|taco shell/, 'tortilla'],
  [/bean paste|doubanjiang|gochujang|miso/, 'bean paste'], [/fermented .*bean/, 'black bean'],
  [/coconut (milk|cream)/, 'coconut milk'], [/coconut (sugar)/, 'sugar'], [/coconut/, 'coconut'],
  [/condensed milk/, 'condensed milk'], [/evaporated milk/, 'evaporated milk'],
  [/chocolate|mars bar|cacao nib/, 'chocolate'], [/cocoa|cacao/, 'cocoa'],
  [/ice cream/, 'ice cream'], [/meringue/, 'meringue'], [/ginger cordial/, null], [/cream of tartar/, 'cream of tartar'], [/creamed corn/, 'sweetcorn'],
  [/toffee popcorn/, 'popcorn'], [/caramel/, 'caramel'], [/dulce de leche/, 'dulce de leche'],
  [/biscuits?\b|cookies?\b|graham cracker|speculaas(?! spice)/, 'biscuit'],
  [/peanut butter/, 'peanut butter'], [/peanut/, 'peanut'], [/butternut|squash/, 'squash'],
  [/water ?chestnut/, 'water chestnut'], [/chestnut mushroom/, 'mushroom'],
  [/butter bean|lima bean/, 'butter bean'], [/buttermilk/, 'buttermilk'],
  [/curry paste|madras paste/, 'curry paste'], [/curry powder/, 'curry powder'], [/curry lea/, 'curry leaf'],
  [/gravy/, 'gravy'], [/stock|broth|bouillon/, 'stock'],
  [/fish sauce/, 'fish sauce'], [/soy sauce|tamari\b/, 'soy sauce'], [/oyster sauce/, 'oyster sauce'],
  [/hoisin/, 'hoisin sauce'], [/plum sauce|duck sauce/, 'plum sauce'], [/barbe[cq]ue sauce|bbq sauce/, 'barbecue sauce'],
  [/worcestershire/, 'worcestershire sauce'], [/ketchup/, 'ketchup'], [/teriyaki/, 'teriyaki sauce'],
  [/hot ?sauce|sriracha|t[ao]bb?asco|chil+[iy] (sauce|jam)|salsa lizano/, 'hot sauce'], [/harissa/, 'harissa'],
  [/shrimp paste|prahok/, 'shrimp paste'],
  [/rice (wine )?vinegar|vinegar/, 'vinegar'], [/rice wine|sha[ox]+ing|cooking wine/, 'rice wine'],
  [/white wine/, 'white wine'], [/wine jelly|redcurrant jelly/, 'jam'], [/red wine/, 'red wine'],
  [/mustard/, 'mustard'], [/mayonn?aise|\bmayo\b/, 'mayonnaise'], [/a[iï]oli/, 'mayonnaise'],
  [/tahini/, 'tahini'], [/hum+us/, 'hummus'], [/salsa|pico de gallo/, 'salsa'],
  [/\bjam\b/, 'jam'], [/custard/, 'custard'], [/marzipan|almond paste/, 'marzipan'],

  // starches and baking
  [/corn ?(starch|flour)/, 'cornflour'], [/potato starch|^starch$/, 'potato starch'], [/tapioca/, 'tapioca'],
  [/almond (flour|meal|extract|essence)/, 'almond'],
  [/floury potato/, 'potato'], [/rice flour/, 'rice flour'], [/cornmeal|masarepa|polenta|masa harina/, 'cornmeal'],
  [/semolina/, 'semolina'], [/flour(?!less)/, 'flour'],
  [/baking powder/, 'baking powder'], [/bicarb|baking soda/, 'baking soda'], [/yeast/, 'yeast'],
  [/gelatin/, 'gelatine'], [/suet/, 'suet'], [/lard\b/, 'lard'], [/shortening/, 'shortening'],
  [/puff pastry/, 'puff pastry'], [/shortcrust/, 'shortcrust pastry'], [/filo|phyllo/, 'filo pastry'],
  [/egg roll wrapper|won ?ton/, 'wonton wrapper'],
  [/bread ?crumb/, 'breadcrumbs'], [/pita/, 'pita bread'], [/naan/, 'naan bread'],
  [/sweetbread/, 'sweetbread'], [/gingerbread spice|mixed spice|pumpkin spice|speculaas spice/, 'mixed spice'],
  [/five.?spice/, 'five spice'], [/\bbuns?\b/, 'bun'], [/bread|baguette|ciabatta|\btoast\b|english muffin|brioche/, 'bread'],
  [/rice paper/, 'rice paper'], [/rice (krispies|cereal)/, 'puffed rice'],
  [/rice noodle|rice vermicelli|rice stick/, 'rice noodles'], [/noodle/, 'noodles'],
  [/spaghetti|penne|linguine|fettuc+ine|tagliatelle|mac+aroni|lasagne|farfalle|rigatoni|fusilli|paccheri|vermicelli|\bpasta\b/, 'pasta'],
  [/\brice\b/, 'rice'], [/\boat(s|meal)?\b/, 'oat'], [/bulgh?ur|cracked wheat/, 'bulgur wheat'],

  // sweet
  [/sugar snap/, 'sugar snap pea'], [/sugar|jaggery/, 'sugar'], [/maple syrup/, 'maple syrup'],
  [/golden syrup/, 'golden syrup'], [/molasses|treacle/, 'treacle'], [/honey/, 'honey'], [/vanilla/, 'vanilla'],
  [/marshmallow/, 'marshmallow'], [/raisin|sultana/, 'raisin'], [/\bdates?\b/, 'date'], [/mixed peel|candied peel/, 'candied peel'],

  // alliums, vegetables, pulses
  [/spring onion|scallion|green onion/, 'spring onion'], [/onion|shallot|challot/, 'onion'],
  [/garlic/, 'garlic'], [/ginger/, 'ginger'],
  [/sun.?dried tomato|tomato|passata/, 'tomato'],
  [/peppadew|romano pepper|roasted pepper|mixed pepper|pepper (paste|sauce)/, 'bell pepper'],
  [/pepper flakes|chil+(i|y|e|ies|is|es)\b|jalape|cayenne|scotch bonnet|habanero|banana pepper|pul biber|birds?.eye/, 'chilli'],
  [/paprika/, 'paprika'], [/sichuan|sz?echuan/, 'sichuan pepper'],
  [/(red|green|yellow|orange|bell|sweet) pepper|capsicum/, 'bell pepper'],
  [/sweet potato/, 'sweet potato'], [/potato|^(french )?fr(y|ies)$/, 'potato'], [/carrot/, 'carrot'],
  [/celeriac/, 'celeriac'], [/celery/, 'celery'], [/courgette|zucchini/, 'courgette'],
  [/mushroom/, 'mushroom'], [/spinach/, 'spinach'], [/egg ?plant|aubergine/, 'aubergine'],
  [/chick ?peas?|garbanzo/, 'chickpea'], [/lentil|\bdal\b/, 'lentil'], [/black.eyed (pea|bean)/, 'black-eyed bean'],
  [/split pea/, 'split pea'], [/snow pea|mange ?tout/, 'mangetout'], [/petits? poi|\bpeas?\b/, 'pea'],
  [/bean ?sprout/, 'bean sprout'], [/green bean|runner bean|french bean|long bean/, 'green bean'],
  [/kidney bean/, 'kidney bean'], [/black bean/, 'black bean'], [/broad bean/, 'broad bean'], [/pinto|refried/, 'pinto bean'],
  [/soya bean|edamame/, 'soya bean'], [/(cannell?ini|white|navy|haricot|great northern|baked|canned|borlotti) .*bean/, 'white bean'],
  [/(chinese|napa) (cabbage|lea)/, 'chinese cabbage'], [/pak choi|bok cho/, 'pak choi'], [/sauerkraut/, 'sauerkraut'],
  [/cabbage/, 'cabbage'], [/chinese broccoli/, 'chinese broccoli'], [/broccoli/, 'broccoli'], [/brussels? sprout/, 'brussels sprout'],
  [/(dill|pickle)d? (pickle|juice)|gherkin/, 'gherkin'], [/lettuce/, 'lettuce'], [/horse ?radish/, 'horseradish'], [/radish|daikon/, 'radish'], [/fennel seed/, 'fennel seed'],
  [/fennel(?! sausage)/, 'fennel'], [/beet/, 'beetroot'], [/corn on the cob|sweetcorn|white corn/, 'sweetcorn'],
  [/pumpkin/, 'pumpkin'], [/cassava|cassaba|casabe|yuc+a/, 'cassava'], [/(grape|vine) lea/, 'vine leaf'],

  // herbs and spices
  [/coriander|cilantro/, 'coriander'], [/cumin/, 'cumin'], [/turmeric/, 'turmeric'], [/basil/, 'basil'],
  [/parsley/, 'parsley'], [/thyme/, 'thyme'], [/oregano/, 'oregano'], [/rosemary/, 'rosemary'], [/\bmint\b/, 'mint'],
  [/bay lea/, 'bay leaf'], [/cinnamon/, 'cinnamon'], [/card[ao]mom/, 'cardamom'], [/allspice/, 'allspice'], [/clove/, 'clove'],
  [/nutmeg/, 'nutmeg'], [/tarragon/, 'tarragon'], [/dill/, 'dill'], [/savoury/, 'savoury'], [/galangal/, 'galangal'],
  [/tamarind/, 'tamarind'], [/lemon ?grass/, 'lemongrass'], [/lime lea/, 'lime leaf'], [/saffron|azafran/, 'saffron'],

  // cheese and dairy
  [/monterey jack|colby|mexican cheese|cheddar|liquid cheese/, 'cheddar'], [/emment|swiss cheese|gruy/, 'gruyere'],
  [/parmesan|parmigiano/, 'parmesan'], [/mozz?arella/, 'mozzarella'], [/feta/, 'feta'], [/stilton|blue cheese/, 'blue cheese'],
  [/goat'?s? cheese/, 'goats cheese'], [/cream cheese/, 'cream cheese'], [/gouda/, 'gouda'],
  [/(cottage|farmer'?s).*cheese/, 'cottage cheese'], [/cheese curd/, 'cheese'],
  [/sour(ed)? cream|creme fraiche/, 'sour cream'], [/\bbutter\b|ghee/, 'butter'], [/\bcream\b/, 'cream'],
  [/yogh?urt/, 'yoghurt'], [/\bmil+k\b/, 'milk'], [/\beggs?\b/, 'egg'],

  // meat and fish
  [/liver/, 'liver'], [/kidney/, 'kidney'], [/(goose|duck|lamb) fat/, 'animal fat'],
  [/bacon|pancetta|lardon/, 'bacon'], [/chorizo/, 'chorizo'],
  [/sausage|kielbasa|kaban|morcilla|black pudding/, 'sausage'],
  [/prosciutto|jam[oó]n|\bham\b/, 'ham'], [/turkey/, 'turkey'], [/chicken/, 'chicken'], [/duck/, 'duck'],
  [/beef|\bsteak\b|chuck roast|hind shank/, 'beef'], [/lamb|doner/, 'lamb'], [/pork|pigs? trotter/, 'pork'],
  [/prawn|shrimp/, 'prawn'], [/crab/, 'crab'], [/squid|calamari/, 'squid'], [/anchov/, 'anchovy'],
  [/salmon/, 'salmon'], [/trout/, 'trout'], [/oyster/, 'oyster'],
  [/\bcod(fish)?\b|haddock|white fish|fish fillet|\bhake\b|barramundi|sea bass|snapper|monkfish/, 'white fish'],

  // fruit, nuts, drinks
  [/lemon/, 'lemon'], [/limes?\b/, 'lime'], [/orange blossom/, 'orange blossom water'], [/grand marnier/, 'orange liqueur'], [/orange/, 'orange'],
  [/pineapple/, 'pineapple'], [/apple/, 'apple'], [/pomegranate/, 'pomegranate'], [/peach/, 'peach'], [/cherr(y|ies)/, 'cherry'],
  [/plantain|banana lea/, 'plantain'], [/banana/, 'banana'], [/passion ?fruit/, 'passion fruit'], [/blackcurrant|redcurrant|^currants?$/, 'currant'],
  [/almond/, 'almond'], [/hazel ?(nut|enut)|hazlenut/, 'hazelnut'], [/cashew/, 'cashew'], [/pecan/, 'pecan'], [/walnut/, 'walnut'], [/pistachio/, 'pistachio'],
  [/olive/, 'olive'], [/sherry/, 'sherry'], [/\bbeer|stout|\bale\b/, 'beer'], [/\brum\b/, 'rum'],
  [/sesame seed/, 'sesame seed'], [/tofu/, 'tofu'],
];
// Things you can't see in a photo. "On the plate" and "In common" accept them, but never ask for them.
const HIDDEN = new Set(['baking powder', 'baking soda', 'yeast', 'stock', 'cornflour', 'potato starch', 'vanilla', 'vinegar', 'bay leaf',
  'cumin', 'turmeric', 'paprika', 'nutmeg', 'allspice', 'clove', 'cardamom', 'mixed spice', 'garam masala', 'curry powder', 'curry paste', 'five spice',
  'cinnamon', 'oregano', 'thyme', 'marjoram', 'savoury', 'fennel seed', 'caraway seed', 'saffron', 'star anise', 'sichuan pepper', 'cajun', 'italian seasoning', 'fajita seasoning',
  'worcestershire sauce', 'fish sauce', 'oyster sauce', 'rice wine', 'white wine', 'red wine', 'sherry', 'brandy', 'rum', 'orange liqueur', 'beer',
  'lard', 'shortening', 'suet', 'animal fat', 'gelatine', 'cream of tartar', 'buttermilk', 'mustard', 'golden syrup', 'treacle', 'tapioca', 'bouquet garni', 'gravy']);
// Sugar is fair to ask for in a pudding, but not in a stew.
const SAVOURY = ['onion', 'garlic', 'tomato', 'chicken', 'soy sauce', 'potato'];
const visible = m => m.i.filter(x => !HIDDEN.has(x) && !(x === 'sugar' && m.i.some(y => SAVOURY.includes(y))));

const FLUFF = /\b(fresh(ly)?|dried|chopped|minced|ground|grated|sliced|diced|large|small|medium|free-range|organic|unsalted|salted|frozen|whole|extra|raw|cooked|boneless|skinless|finely|crushed)\b/g;

export function clean(raw) {
  const s = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
  if (!s || STAPLE.test(s)) return null;
  for (const [re, to] of RULES) if (re.test(s)) return to;
  let t = s.replace(FLUFF, '').replace(/\s+/g, ' ').trim() || s;
  if (STAPLE.test(t)) return null;
  // simple plurals: "berries" > "berry", "leaves" > "leaf", "capers" > "caper"
  t = t.replace(/leaves$/, 'leaf').replace(/ies$/, 'y').replace(/(?<=(ch|sh|x|to))es$/, '').replace(/(?<![suai'])s$/, '');
  return t;
}

// ---------- helpers ----------

const exists = p => access(p).then(() => true, () => false);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hash = s => createHash('sha256').update(s).digest('hex');
// Fixed shuffle: the same meals always come out in the same order.
const shuffle = (ids, salt) => [...ids].sort((a, b) => hash(salt + a) < hash(salt + b) ? -1 : 1);

async function get(url, as) {
  for (let n = 0; ; n++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (r.ok) { await sleep(PAUSE); return as === 'json' ? await r.json() : Buffer.from(await r.arrayBuffer()); }
      const e = new Error(`HTTP ${r.status} for ${url}`);
      e.final = r.status !== 429 && r.status < 500;
      throw e;
    } catch (e) {
      if (e.final || n === 3) throw e;
      await sleep(1000 * 2 ** n);
    }
  }
}
async function api(path) {
  const file = `.cache/${hash(path).slice(0, 16)}.json`;
  if (await exists(file)) return JSON.parse(await readFile(file, 'utf8'));
  const data = await get(`${API}/${path}`, 'json');
  await writeFile(file, JSON.stringify(data));
  return data;
}
const list = x => Array.isArray(x) ? x : []; // the API answers null (or a string) for "none"

// ---------- fetch ----------

async function fetchMeals() {
  const all = new Map();
  for (const c of 'abcdefghijklmnopqrstuvwxyz')
    for (const m of list((await api(`search.php?f=${c}`)).meals)) all.set(m.idMeal, m);
  console.log(`${all.size} meals by letter`);
  // Categories catch anything the letter search leaves out.
  for (const { strCategory } of list((await api('list.php?c=list')).meals))
    for (const { idMeal } of list((await api(`filter.php?c=${encodeURIComponent(strCategory)}`)).meals))
      if (!all.has(idMeal)) {
        const m = list((await api(`lookup.php?i=${encodeURIComponent(idMeal)}`)).meals)[0];
        if (m) all.set(idMeal, m);
      }
  console.log(`${all.size} meals in total`);
  return [...all.values()];
}

function tidy(m) {
  const full = [], items = new Set();
  for (let k = 1; k <= 20; k++) {
    const name = (m[`strIngredient${k}`] || '').trim();
    if (!name) continue;
    full.push(`${(m[`strMeasure${k}`] || '').trim()} ${name}`.trim());
    const c = clean(name);
    if (c) items.add(c);
  }
  return { id: String(m.idMeal), n: m.strMeal.trim(), a: m.strArea || '', c: m.strCategory || '',
    thumb: m.strMealThumb, full, i: [...items] };
}

// ---------- schedule ----------

export function schedule(meals, days) {
  const by = new Map(meals.map(m => [m.id, m]));
  const ids = [...by.keys()].sort();
  const see = new Map(meals.map(m => [m.id, visible(m)]));
  const count = id => see.get(id).length;
  const freq = {};
  for (const m of meals) for (const x of m.i) freq[x] = (freq[x] || 0) + 1;

  // Pairs that share 2 to 4 visible, fairly common things but aren't nearly the same dish.
  const pairs = [], words = id => new Set(by.get(id).n.toLowerCase().match(/[a-z]{4,}/g));
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const A = see.get(ids[a]), B = see.get(ids[b]);
    const both = A.filter(x => B.includes(x));
    if (both.length < 2 || both.length > 4 || both.length / Math.min(A.length, B.length) > 0.75) continue;
    if (both.some(x => freq[x] < 4)) continue; // nothing obscure to find
    const wa = words(ids[a]);
    if ([...words(ids[b])].some(w => wa.has(w))) continue; // "Chicken pie" with "Chicken soup" is dull
    // Best when the link is more than onion and garlic, without needing the rarest things.
    const fun = both.filter(x => freq[x] < meals.length * 0.25).length;
    pairs.push({ p: [ids[a], ids[b]], w: Math.min(fun, 2), h: hash(ids[a] + ',' + ids[b]) });
  }
  pairs.sort((x, y) => y.w - x.w || (x.h < y.h ? -1 : 1));

  const usedPlate = new Set(), usedDish = new Set(), usedPair = {};
  const usedPairs = new Set();
  const valid = d => d && [d.plate, d.dish, ...d.pair].every(id => by.has(id)) &&
    count(d.plate) > 0 && see.get(d.pair[0]).some(x => see.get(d.pair[1]).includes(x));
  const note = d => { usedPlate.add(d.plate); usedDish.add(d.dish); usedPairs.add(d.pair.join());
    for (const p of d.pair) usedPair[p] = (usedPair[p] || 0) + 1; };
  const out = days.map(d => valid(d) ? d : null);
  out.filter(Boolean).forEach(note);

  // "On the plate": dishes with 3 to 6 things to find come first, then up to 8.
  const plates = shuffle(ids.filter(id => count(id) >= 3 && count(id) <= 8), 'plate').sort((a, b) => (count(a) > 6) - (count(b) > 6));
  const dishes = shuffle(ids.filter(id => by.get(id).i.length >= 4), 'dish');
  const next = () => {
    // Keep a dish from turning up again within ten days, where possible.
    const near = new Set(out.slice(-10).filter(Boolean).flatMap(d => [d.plate, d.dish, ...d.pair]));
    const plate = plates.find(id => !usedPlate.has(id) && !near.has(id)) || plates.find(id => !usedPlate.has(id));
    if (!plate) return null;
    near.add(plate);
    const dish = dishes.find(id => !usedDish.has(id) && !near.has(id)) || dishes.find(id => !usedDish.has(id) && id !== plate);
    if (!dish) return null;
    const free = (x, max, close) => !usedPairs.has(x.p.join()) &&
      x.p.every(id => id !== plate && id !== dish && (usedPair[id] || 0) < max && !(close && near.has(id)));
    const pair = pairs.find(x => free(x, 2, true)) || pairs.find(x => free(x, 5, false));
    if (!pair) return null;
    const d = { plate, pair: pair.p, dish };
    note(d);
    return d;
  };
  // Holes left by excluded meals are filled in place, so other days don't move.
  for (let k = 0; k < out.length; k++) if (!out[k]) out[k] = next();
  for (let d; (d = next());) out.push(d);
  // No spare meals left: fill the hole with the last day rather than shifting them all.
  for (let k = 0; k < out.length; k++) while (k < out.length && !out[k]) { const last = out.pop(); if (k < out.length) out[k] = last; }
  return out;
}

// ---------- main ----------

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const HEAD = 'Every answer is on these pages. Meals keep their place between runs: dropped ones stay, crossed out, and new ones go at the end.';

const reviewHtml = (meals, skip, used) => `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">
<title>Reciple photo review</title><style>body{font:14px system-ui;margin:16px}main{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
label{display:block}img{width:100%;aspect-ratio:1;object-fit:cover}input{width:22px;height:22px;vertical-align:middle}textarea{width:100%;height:70px}
aside{position:sticky;top:0;background:#fff;padding:8px 0}:has(>:checked){opacity:.35}.gone b{text-decoration:line-through}body:has(#only:checked) .spare{display:none}p label{opacity:1!important}</style>
<h1>Tick the photos to drop</h1><p>Copy the ids into the Fetch meals Action on GitHub, or into exclude.txt before running fetch-meals.mjs again. Ticks are remembered in this browser. ${HEAD}</p>
<p><label><input type="checkbox" id="only" checked> Only show the ${used.size} dishes the game uses</label></p>
<aside><textarea readonly aria-label="Ids to drop"></textarea></aside><main>
${meals.map((m, k) => `<label class="${skip.has(m.id) ? 'gone' : ''}${used.has(m.id) ? '' : ' spare'}"><img loading="lazy" src="${esc(m.img)}" alt=""><input type="checkbox" value="${esc(m.id)}"${skip.has(m.id) ? ' checked disabled' : ''}> ${k + 1}. <b>${esc(m.n)}</b><br>${esc(m.i.join(', '))}</label>`).join('\n')}
</main><script>{const K='reciple.review',all=[...document.querySelectorAll('main input:not(:disabled)')];let kept=[];try{kept=JSON.parse(localStorage.getItem(K))||[]}catch{}
for(const e of all)e.checked=kept.includes(e.value);
const show=()=>{const v=all.filter(e=>e.checked).map(e=>e.value);document.querySelector('textarea').value=v.join(' ');try{localStorage.setItem(K,JSON.stringify(v))}catch{}};onchange=show;show()}</script>`;

// Pages GitHub can show: review/README.md links to review/1.md, 2.md ...
const PER = 100;
export async function writeReview(meals, skip, used) {
  await mkdir('review', { recursive: true });
  const by = new Map(meals.map(m => [m.id, m]));
  const order = JSON.parse(await readFile('review/order.json', 'utf8').catch(() => '[]'));
  const known = new Set(order);
  order.push(...[...by.keys()].filter(id => !known.has(id)).sort((a, b) => a - b));
  await writeFile('review/order.json', JSON.stringify(order));

  // A meal that has left TheMealDB keeps its number too.
  const row = (id, k) => {
    const m = by.get(id);
    if (!m) return `<tr><td></td><td>${k + 1}. No longer available<br><code>${esc(id)}</code></td></tr>`;
    const name = `${k + 1}. <b>${esc(m.n)}</b>`;
    return `<tr><td><img src="../${esc(m.img)}" width="160" alt=""></td><td>${skip.has(id) ? `<del>${name}</del> dropped` : name}${used.has(id) ? ' (in use)' : ''}<br><code>${esc(id)}</code><br>${esc(m.i.join(', '))}</td></tr>`;
  };
  const pages = Math.ceil(order.length / PER);
  const range = p => `${p * PER + 1} to ${Math.min(order.length, (p + 1) * PER)}`;
  for (let p = 0; p < pages; p++) {
    const nav = [p ? `[Previous](${p}.md)` : '', '[All pages](README.md)', p < pages - 1 ? `[Next](${p + 2}.md)` : ''].filter(Boolean).join(' · ');
    await writeFile(`review/${p + 1}.md`, `# Meals ${range(p)}\n\n${nav}\n\n<table>\n${order.slice(p * PER, (p + 1) * PER).map((id, k) => row(id, p * PER + k)).join('\n')}\n</table>\n\n${nav}\n`);
  }
  await writeFile('review/in-use.md', `# Dishes in use\n\n[All pages](README.md)\n\n<table>\n${order.map((id, k) => used.has(id) ? row(id, k) : '').filter(Boolean).join('\n')}\n</table>\n`);
  await writeFile('review/README.md', `# Photo review\n\n**[The ${used.size} dishes the game uses](in-use.md)** are the ones worth checking. They're listed in [familiar.txt](../familiar.txt).\n\n${HEAD}\n\nTo drop a meal, copy the number under its name into "Meal ids to drop" when you run the Fetch meals Action, or add it to [exclude.txt](../exclude.txt). To bring one back, delete it from that file and run the Action again.\n\n${Array.from({ length: pages }, (_, p) => `- [Meals ${range(p)}](${p + 1}.md)`).join('\n')}\n`);
  await writeFile('review.html', reviewHtml(order.filter(id => by.has(id)).map(id => by.get(id)), skip, used));
}

async function main() {
  await mkdir('.cache', { recursive: true });
  await mkdir('images', { recursive: true });
  const skip = new Set((await readFile('exclude.txt', 'utf8').catch(() => '')).split(/\s+/).filter(Boolean));

  let meals = (await fetchMeals()).map(tidy).filter(m => m.thumb && m.i.length >= 3);

  let done = 0, failed = 0;
  for (const m of meals) {
    const file = `images/${hash('reciple' + m.id).slice(0, 12)}.jpg`;
    if (!(await exists(file))) {
      try {
        // The API offers a smaller version; fall back to the original.
        const data = await get(`${m.thumb}/medium`).catch(() => get(m.thumb));
        await writeFile(file, data);
      } catch (e) { console.warn(`No photo for ${m.n}: ${e.message}`); failed++; continue; }
      if (++done % 25 === 0) console.log(`${done} photos downloaded`);
    }
    m.img = file;
  }
  const all = meals.filter(m => m.img); // dropped ones included, for the review pages
  // familiar.txt picks the dishes the game uses. Without any ids in it, everything is used.
  const familiar = new Set((await readFile('familiar.txt', 'utf8').catch(() => '')).match(/^\d+/gm) || []);
  meals = all.filter(m => !skip.has(m.id) && (!familiar.size || familiar.has(m.id)));
  const used = new Set(meals.map(m => m.id));

  // Commonest ingredient first, so "Name the dish" starts vague and gets specific.
  const freq = {};
  for (const m of meals) for (const x of m.i) freq[x] = (freq[x] || 0) + 1;
  for (const m of meals) m.i.sort((a, b) => freq[b] - freq[a] || (a < b ? -1 : 1));

  const old = REBUILD ? null : JSON.parse(await readFile('puzzles.json', 'utf8').catch(() => 'null'));
  const days = schedule(meals, old?.days || []);
  if (!days.length) throw new Error('Not enough usable meals to make a single day.');

  const out = { source: 'TheMealDB', days, meals: Object.fromEntries(meals.map(m =>
    [m.id, { n: m.n, a: m.a, c: m.c, img: m.img, i: m.i, p: visible(m), full: m.full, url: `https://www.themealdb.com/meal/${m.id}` }])) };
  await writeFile('puzzles.json', JSON.stringify(out));
  await writeReview(all, skip, used);

  console.log(`\nDone: ${meals.length} meals, ${days.length} days of puzzles${failed ? `, ${failed} photos failed (run again to retry)` : ''}.`);
  console.log('Open review.html, or the review folder on GitHub, to weed out bad photos.');
  const rare = Object.keys(freq).filter(x => freq[x] === 1).sort();
  console.log(`${rare.length} ingredients appear only once. Worth a look for missed variants:\n  ${rare.slice(0, 60).join(', ')}`);
}

if (process.argv[1]?.endsWith('fetch-meals.mjs')) main().catch(e => { console.error(e.message); process.exit(1); });
