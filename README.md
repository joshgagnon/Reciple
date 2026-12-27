# Reciple

A daily food guessing game with three rounds:

- **On the plate:** name the ingredients in the pictured dish. Five misses allowed.
- **In common:** find the ingredients two dishes share. Four misses allowed.
- **Name the dish:** work out the dish from its ingredients in five guesses.

The set changes at midnight local time and is the same for everyone on that date. Salt, pepper, water and oil never count. Progress is saved in the browser with `localStorage`.

## Run it

The game is all in `index.html`, with no build step. Serve the folder (`npx serve`) and open it. Without `puzzles.json` it uses 10 built-in sample meals with drawings.

## Get real meals and photos

**On GitHub, no computer needed:** open the Actions tab, choose **Fetch meals**, then **Run workflow**. It commits the meals and photos and rebuilds the site. To drop bad photos, open `/review.html` on the site, tick them, and paste the ids into the "Meal ids to drop" box on the next run. That page is public and shows every answer.

**On your computer:** needs Node 18 or later, no packages.

```sh
node fetch-meals.mjs
```

This fetches meals from [TheMealDB](https://www.themealdb.com) and writes `puzzles.json` and `images/`. Commit both. Check TheMealDB's terms before publishing; set `MEALDB_KEY` to use your own key instead of the public test key.

To drop bad photos this way, open `review.html`, tick them, add the ids into `exclude.txt` and run the script again.

Running it again keeps existing days in place and adds new meals as later days. Only days that used an excluded meal are replaced. `--rebuild` starts the order again.

## Change the ingredients

- `RULES` and `STAPLE` in `fetch-meals.mjs` decide how raw ingredient names are merged and which never count.
- `ALSO` in `index.html` lists other names players can type, such as "capsicum" for bell pepper.
