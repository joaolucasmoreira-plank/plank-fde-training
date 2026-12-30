# Entities

An entity is a kind of record WorkBot keeps, such as vendors. A person describes it in a short file, and `pnpm generate` writes its table, API, page, link and test. Vendors and locations are made this way. Their records can be added and listed, not edited or deleted.

## Add an entity

1. Write `content/entities/<name>.json`, as below.
2. Run `pnpm generate`. It prints each file it writes.
3. Run `pnpm check`, and commit the description with the generated files.

The table is made the next time the database opens. Every customer gets every entity.

```json
{
  "name": "location",
  "plural": "locations",
  "label": "Locations",
  "access": "admin",
  "fields": [
    { "name": "name", "label": "Name", "type": "text", "required": true },
    {
      "name": "kind",
      "label": "Kind",
      "type": "choice",
      "options": ["Warehouse", "Office", "Store"],
      "default": "Warehouse"
    }
  ]
}
```

| Setting  | What it is                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `name`   | One record, in lowercase words joined by hyphens. The file has the same name, and the button says "Add location"                      |
| `plural` | Several. It names the table and the addresses                                                                                         |
| `label`  | The page's title and its link                                                                                                         |
| `access` | `admin`: at `/admin/<plural>` and `/api/admin/<plural>`, for admins. `user`: at `/<plural>` and `/api/<plural>`, for anyone signed in |
| `fields` | In the order of the form and the table, at least one of them required                                                                 |

Every field has a `name` in camelCase, a `label` and a `type`, and can be `required`:

| Type     | What it takes                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `text`   | Up to `maxLength` characters: 200 when it isn't given, or 2,000 with `multiline`, which gives it several lines and the form's full width |
| `email`  | An email address                                                                                                                         |
| `phone`  | 7 to 15 digits, with spaces, `-`, `.`, `/` and brackets between them, and a `+` only at the start. It's saved as typed                   |
| `choice` | One of `options`, which are saved as they're written. `default` is what an empty one gets, so a required one can't have it               |

A description is refused, with its file and the problem, when it breaks one of these rules or takes a name that WorkBot or Postgres already uses. No two fields can share a label, and none can be labeled "Added", the table's last column.

## Change one

Edit the description, never a generated file, and run `pnpm generate` again. The records already saved stay:

- **A new field** adds a column. Older records show "—" there, even when the field is required.
- **A removed field** leaves its column and its data in the table. Nothing shows them, and adding the field again does.
- **A renamed field** is a new one: what was saved under the old name stops showing.
- **A removed option** still shows on the records that have it, and new ones can't choose it.
- **A new `access`** moves the page and the API. The old addresses stop working.
- **A removed description** removes the generated files. The table stays, with its records, until someone drops it by hand.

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
