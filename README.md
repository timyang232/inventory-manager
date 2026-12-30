# Household inventory

Keeps track of the food and supplies at home, so things get used before they go bad.

<img src="docs/phone.png" width="360" alt="The app on a phone: meal ideas, a shopping list, and food sorted by what goes bad first">

- **Scan a receipt.** Claude reads a photo and lists what you bought with an estimated date for each item. You check the list before anything is added.
- **See what goes bad first.** Food past its date comes with advice on what is still fine and what to throw out.
- **Freeze it in time.** Food that is about to go bad and freezes well gets a "Froze it" button, which sets a new date. Meat and fish on a receipt can be ticked as frozen right away.
- **Decide what to cook.** Built-in recipes and Claude's ideas use what you have, oldest first. "Cooked it" clears the ingredients you finished.
- **Shop once.** Used-up items and missing ingredients go on a shopping list, and come off when you buy them.
- **Dates that learn.** Correct a date and the app uses yours the next time. Meat, fish and dishes it doesn't know keep their cautious dates.

## Running it

The app is a [Claude artifact](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them): Claude hosts the page, stores the list, and reads the receipts. It doesn't work opened as a plain file.

To get your own copy, give this folder to Claude Code and ask it to make a private artifact from `index.html` and `logic.js` with the capabilities `db` and `sample` (with images). Scans and meal ideas count towards your own Claude usage.

## Development

No build step and no dependencies. `logic.js` holds the rules and `index.html` the page.

```bash
node --test
```

The page tests in `ui.test.js` need Google Chrome and are skipped without it.

## Where the dates come from

Storage times are the cautious end of the [FDA's cold storage chart](https://www.fda.gov/media/74435/download), [NDSU Extension's food storage guide](https://www.ndsu.edu/agriculture/sites/default/files/2025-09/fn579.pdf) and the [FoodKeeper brochure](https://communityfoodshare.org/wp-content/uploads/2016/11/FoodKeeper-Reference-Brochure.pdf). They are estimates. A date on the package comes first.
