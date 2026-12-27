#!/usr/bin/env node
// Builds Reciple's data from TheMealDB. Needs Node 18+, no packages.
//
//   node fetch-meals.mjs             fetch, clean, download photos, write puzzles.json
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
const RULES = [
  [/coconut (milk|cream)/, 'coconut milk'], [/condensed milk/, 'condensed milk'],
  [/peanut butter/, 'peanut butter'], [/peanut/, 'peanut'],
  [/curry paste/, 'curry paste'], [/curry powder/, 'curry powder'],
  [/stock|broth|bouillon/, 'stock'], [/fish sauce/, 'fish sauce'], [/soy sauce/, 'soy sauce'],
  [/oyster sauce/, 'oyster sauce'], [/worcestershire/, 'worcestershire sauce'],
  [/ketchup/, 'ketchup'], [/vinegar/, 'vinegar'], [/mustard/, 'mustard'],
  [/spring onion|scallion|green onion/, 'spring onion'], [/onion|shallot/, 'onion'],
  [/garlic/, 'garlic'], [/ginger/, 'ginger'],
  [/tomato|passata/, 'tomato'],
  [/pepper flakes|chil+[ie]|jalape|cayenne|scotch bonnet/, 'chilli'],
  [/paprika/, 'paprika'],
  [/(red|green|yellow|orange|bell|sweet) pepper|capsicum/, 'bell pepper'],
  [/coriander|cilantro/, 'coriander'], [/cumin/, 'cumin'], [/turmeric/, 'turmeric'],
  [/basil/, 'basil'], [/parsley/, 'parsley'], [/thyme/, 'thyme'], [/oregano/, 'oregano'],
  [/rosemary/, 'rosemary'], [/\bmint\b/, 'mint'], [/bay lea/, 'bay leaf'], [/cinnamon/, 'cinnamon'],
  [/rice noodle|rice vermicelli|rice stick/, 'rice noodles'], [/noodle/, 'noodles'],
  [/rice (wine|vinegar|flour)/, null], [/\brice\b/, 'rice'],
  [/spaghetti|penne|linguine|fettuccine|tagliatelle|macaroni|lasagne|farfalle|rigatoni|fusilli|\bpasta\b/, 'pasta'],
  [/parmesan|parmigiano/, 'parmesan'], [/mozzarella/, 'mozzarella'], [/cheddar/, 'cheddar'],
  [/feta/, 'feta'], [/cream cheese/, 'cream cheese'],
  [/sour(ed)? cream|creme fraiche|crème fraîche/, 'sour cream'],
  [/butternut|\bbutter bean/, null], [/buttermilk/, 'buttermilk'], [/\bbutter\b|ghee/, 'butter'],
  [/ice cream|cream of tartar/, null], [/\bcream\b/, 'cream'],
  [/yogh?urt/, 'yoghurt'], [/\bmilk\b/, 'milk'],
  [/egg ?plant|aubergine/, 'aubergine'], [/\beggs?\b/, 'egg'],
  [/flour/, 'flour'], [/sugar/, 'sugar'], [/honey/, 'honey'], [/yeast/, 'yeast'],
  [/chicken/, 'chicken'], [/beef|\bsteak\b/, 'beef'], [/lamb/, 'lamb'],
  [/bacon|pancetta|lardon/, 'bacon'], [/chorizo/, 'chorizo'], [/pork/, 'pork'],
  [/prawn|shrimp/, 'prawn'], [/salmon/, 'salmon'], [/\bcod\b|haddock|white fish/, 'white fish'],
  [/sweet potato/, 'sweet potato'], [/potato/, 'potato'], [/carrot/, 'carrot'], [/celery/, 'celery'],
  [/courgette|zucchini/, 'courgette'], [/mushroom/, 'mushroom'], [/spinach/, 'spinach'],
  [/chick ?peas?|garbanzo/, 'chickpea'], [/lentil/, 'lentil'], [/\bpeas?\b/, 'pea'],
  [/lemon ?grass/, 'lemongrass'], [/lemon/, 'lemon'], [/lime/, 'lime'], [/olive/, 'olive'],
  [/baking powder/, 'baking powder'], [/(bicarbonate|baking) .*soda|baking soda/, 'baking soda'],
  [/vanilla/, 'vanilla'], [/chocolate/, 'chocolate'], [/cocoa/, 'cocoa'], [/almond/, 'almond'],
  [/bread ?crumb/, 'breadcrumbs'],
];
const FLUFF = /\b(fresh(ly)?|dried|chopped|minced|ground|grated|sliced|diced|large|small|medium|free-range|organic|unsalted|salted|frozen|whole|extra|raw|cooked|boneless|skinless|finely|crushed)\b/g;

export function clean(raw) {
  const s = raw.toLowerCase().trim().replace(/\s+/g, ' ');
  if (!s || STAPLE.test(s)) return null;
  for (const [re, to] of RULES) if (re.test(s)) { if (to) return to; break; }
  let t = s.replace(FLUFF, '').replace(/\s+/g, ' ').trim() || s;
  if (STAPLE.test(t)) return null;
  // simple plurals: "berries" > "berry", "capers" > "caper"
  t = t.replace(/ies$/, 'y').replace(/(?<=(ch|sh|x|to))es$/, '').replace(/(?<![su'])s$/, '');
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
  const plateOk = id => by.get(id).i.length >= 4 && by.get(id).i.length <= 9;
  const dishOk = id => by.get(id).i.length >= 5;

  // Pairs that share 2 to 5 things but aren't nearly the same dish.
  const freq = {};
  for (const m of meals) for (const x of m.i) freq[x] = (freq[x] || 0) + 1;
  const pairs = [];
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const A = by.get(ids[a]).i, B = by.get(ids[b]).i;
    const both = A.filter(x => B.includes(x));
    if (both.length < 2 || both.length > 5 || both.length / Math.min(A.length, B.length) > 0.75) continue;
    // Prefer pairs whose link is something rarer than onion and garlic.
    pairs.push({ p: [ids[a], ids[b]], w: Math.max(...both.map(x => Math.log(meals.length / freq[x]))) });
  }
  pairs.sort((x, y) => y.w - x.w || (hash(x.p.join()) < hash(y.p.join()) ? -1 : 1));

  const usedPlate = new Set(), usedDish = new Set(), usedPair = {};
  const usedPairs = new Set();
  const valid = d => d && [d.plate, d.dish, ...d.pair].every(id => by.has(id)) &&
    by.get(d.pair[0]).i.some(x => by.get(d.pair[1]).i.includes(x));
  const note = d => { usedPlate.add(d.plate); usedDish.add(d.dish); usedPairs.add(d.pair.join());
    for (const p of d.pair) usedPair[p] = (usedPair[p] || 0) + 1; };
  const out = days.map(d => valid(d) ? d : null);
  out.filter(Boolean).forEach(note);

  const plates = shuffle(ids.filter(plateOk), 'plate'), dishes = shuffle(ids.filter(dishOk), 'dish');
  const next = () => {
    const plate = plates.find(id => !usedPlate.has(id));
    if (!plate) return null;
    const near = new Set(out.slice(-6).filter(Boolean).flatMap(d => [d.plate, d.dish, ...d.pair]));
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

const reviewHtml = (meals, skip) => `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">
<title>Reciple photo review</title><style>body{font:14px system-ui;margin:16px}main{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
label{display:block}img{width:100%;aspect-ratio:1;object-fit:cover}input{width:22px;height:22px;vertical-align:middle}textarea{width:100%;height:70px}
aside{position:sticky;top:0;background:#fff;padding:8px 0}:has(>:checked){opacity:.35}.gone b{text-decoration:line-through}</style>
<h1>Tick the photos to drop</h1><p>Copy the ids into the Fetch meals Action on GitHub, or into exclude.txt before running fetch-meals.mjs again. Ticks are remembered in this browser. ${HEAD}</p>
<aside><textarea readonly aria-label="Ids to drop"></textarea></aside><main>
${meals.map((m, k) => `<label${skip.has(m.id) ? ' class="gone"' : ''}><img loading="lazy" src="${esc(m.img)}" alt=""><input type="checkbox" value="${esc(m.id)}"${skip.has(m.id) ? ' checked disabled' : ''}> ${k + 1}. <b>${esc(m.n)}</b><br>${esc(m.i.join(', '))}</label>`).join('\n')}
</main><script>{const K='reciple.review',all=[...document.querySelectorAll('input:not(:disabled)')];let kept=[];try{kept=JSON.parse(localStorage.getItem(K))||[]}catch{}
for(const e of all)e.checked=kept.includes(e.value);
const show=()=>{const v=all.filter(e=>e.checked).map(e=>e.value);document.querySelector('textarea').value=v.join(' ');try{localStorage.setItem(K,JSON.stringify(v))}catch{}};onchange=show;show()}</script>`;

// Pages GitHub can show: review/README.md links to review/1.md, 2.md ...
const PER = 100;
export async function writeReview(meals, skip) {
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
    return `<tr><td><img src="../${esc(m.img)}" width="160" alt=""></td><td>${skip.has(id) ? `<del>${name}</del> dropped` : name}<br><code>${esc(id)}</code><br>${esc(m.i.join(', '))}</td></tr>`;
  };
  const pages = Math.ceil(order.length / PER);
  const range = p => `${p * PER + 1} to ${Math.min(order.length, (p + 1) * PER)}`;
  for (let p = 0; p < pages; p++) {
    const nav = [p ? `[Previous](${p}.md)` : '', '[All pages](README.md)', p < pages - 1 ? `[Next](${p + 2}.md)` : ''].filter(Boolean).join(' · ');
    await writeFile(`review/${p + 1}.md`, `# Meals ${range(p)}\n\n${nav}\n\n<table>\n${order.slice(p * PER, (p + 1) * PER).map((id, k) => row(id, p * PER + k)).join('\n')}\n</table>\n\n${nav}\n`);
  }
  await writeFile('review/README.md', `# Photo review\n\n${HEAD}\n\nTo drop a meal, copy the number under its name into "Meal ids to drop" when you run the Fetch meals Action, or add it to [exclude.txt](../exclude.txt). To bring one back, delete it from that file and run the Action again.\n\n${Array.from({ length: pages }, (_, p) => `- [Meals ${range(p)}](${p + 1}.md)`).join('\n')}\n`);
  await writeFile('review.html', reviewHtml(order.filter(id => by.has(id)).map(id => by.get(id)), skip));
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
  meals = all.filter(m => !skip.has(m.id));

  // Commonest ingredient first, so "Name the dish" starts vague and gets specific.
  const freq = {};
  for (const m of meals) for (const x of m.i) freq[x] = (freq[x] || 0) + 1;
  for (const m of meals) m.i.sort((a, b) => freq[b] - freq[a] || (a < b ? -1 : 1));

  const old = REBUILD ? null : JSON.parse(await readFile('puzzles.json', 'utf8').catch(() => 'null'));
  const days = schedule(meals, old?.days || []);
  if (!days.length) throw new Error('Not enough usable meals to make a single day.');

  const out = { source: 'TheMealDB', days, meals: Object.fromEntries(meals.map(m =>
    [m.id, { n: m.n, a: m.a, c: m.c, img: m.img, i: m.i, full: m.full, url: `https://www.themealdb.com/meal/${m.id}` }])) };
  await writeFile('puzzles.json', JSON.stringify(out));
  await writeReview(all, skip);

  console.log(`\nDone: ${meals.length} meals, ${days.length} days of puzzles${failed ? `, ${failed} photos failed (run again to retry)` : ''}.`);
  console.log('Open review.html, or the review folder on GitHub, to weed out bad photos.');
  const rare = Object.keys(freq).filter(x => freq[x] === 1).sort();
  console.log(`${rare.length} ingredients appear only once. Worth a look for missed variants:\n  ${rare.slice(0, 60).join(', ')}`);
}

if (process.argv[1]?.endsWith('fetch-meals.mjs')) main().catch(e => { console.error(e.message); process.exit(1); });
