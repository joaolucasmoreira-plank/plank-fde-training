# Entities

An entity is a kind of record WorkBot keeps, such as vendors. A person describes it in a short file, and `pnpm generate` writes its table, API, page, link and test. Vendors and locations are made this way. Their records can be added and listed, not edited or deleted.

To add one, follow [the guide](config.md#add-an-entity), which has the settings and the types of field.

## Change one

Edit the description, never a generated file, and run `pnpm generate` again. The records already saved stay:

- **A new field** adds a column. Older records show "—" there, even when the field is required.
- **A removed field** leaves its column and its data in the table. Nothing shows them, and adding the field again does.
- **A renamed field** is a new one: what was saved under the old name stops showing.
- **A removed option** still shows on the records that have it, and new ones can't choose it.
- **A new `access`** moves the page and the API. The old addresses stop working.
- **A removed description** removes the generated files. The table stays, with its records, until someone drops it by hand. Keep its row on [the security page](security.md#data) until then.

## What is generated, and what isn't

The generated files hold only what is particular to one entity, and start with a line that names their description. `pnpm generate` overwrites or removes only files with that line, and stops when a hand-written one is in the way. `pnpm generate --check` runs first in `pnpm check`, and fails when a generated file was edited, is missing or has no description.

| Generated                           | What it holds                                         |
| ----------------------------------- | ----------------------------------------------------- |
| `src/lib/entities/<plural>.ts`      | The description, for the code                         |
| `src/lib/entities/<plural>.test.ts` | A test that saves a record and one that is refused    |
| `src/app/…/<plural>/page.tsx`       | The page                                              |
| `src/app/api/…/<plural>/route.ts`   | `GET`, the 100 latest, and `POST`, which adds one     |
| `src/lib/entities.ts`               | Every entity, which `schema.ts` makes the tables from |
| `src/lib/entity-links.ts`           | The links for the navigation and the sign-in redirect |

The behavior is in code written by hand, the same for every entity, so a fix there needs no `pnpm generate`:

- [`entity.ts`](../src/lib/entity.ts): what a description can say, the SQL of its table and the check on each new record.
- [`entity-store.ts`](../src/lib/entity-store.ts): saving, listing and the limit of 30 records per person every 10 minutes, for all entities together.
- [`entity-route.ts`](../src/lib/entity-route.ts), [`entity-actions.ts`](../src/lib/entity-actions.ts), [`entity-page.tsx`](../src/components/entity-page.tsx) and [`entity-form.tsx`](../src/components/entity-form.tsx): the API, the form's action, the page and the form.
- [`cli/generator.ts`](../cli/generator.ts): what is written.

The database holds plain text columns with no checks of its own, so save records only through `createRecord` or `addRecord`. [D29](../brain/architecture/decisions.md#d29-entities-are-generated-from-a-description) says why.
