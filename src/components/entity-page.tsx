import { connection } from "next/server";
import { Suspense } from "react";

import { AdminSection } from "@/components/admin-section";
import { EntityForm } from "@/components/entity-form";
import { TableCell, TableRow } from "@/components/ui/table";
import { UtcTime } from "@/components/utc-time";
import { requireUser } from "@/lib/auth";
import { type Entity, levelsOf, maxLengthOf, pagePath } from "@/lib/entity";
import { listRecords } from "@/lib/entity-store";
import { atLeast } from "@/lib/levels";

/** The page of an entity: a form that adds a record, then the latest ones. */
export function EntityPage({ entity }: { entity: Entity }) {
  const content = (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{entity.label}</h1>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <EntityRecords entity={entity} />
      </Suspense>
    </>
  );
  // The admin layout has a main element already.
  if (entity.access === "admin") return content;
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-16">
      {content}
    </main>
  );
}

/** The 100 latest records, with the form for those who may add one. */
export async function EntityRecords({ entity }: { entity: Entity }) {
  // Never prerendered: the list changes with every new record.
  await connection();
  const levels = levelsOf(entity);
  const { level } = await requireUser(pagePath(entity), levels.read);
  const records = await listRecords(entity);
  const { name, plural, fields } = entity;

  return (
    <>
      {atLeast(level, levels.add) && (
        <EntityForm
          plural={plural}
          submitLabel={`Add ${name.replaceAll("-", " ")}`}
          fields={fields.map((field) => ({
            ...field,
            maxLength: maxLengthOf(field),
          }))}
        />
      )}
      <AdminSection
        id="records"
        title="Newest first, up to 100"
        columns={[...fields.map(({ label }) => label), "Added"]}
      >
        {records.length === 0 && (
          <TableRow>
            <TableCell
              colSpan={fields.length + 1}
              className="text-muted-foreground"
            >
              No {plural.replaceAll("-", " ")} yet.
            </TableCell>
          </TableRow>
        )}
        {records.map((record) => (
          <TableRow key={record.id}>
            {fields.map((field, index) => (
              <TableCell
                key={field.name}
                className={
                  field.type === "text"
                    ? `max-w-80 min-w-28 break-words whitespace-pre-line ${index === 0 ? "font-medium" : ""}`
                    : undefined
                }
              >
                {record[field.name] ?? "—"}
              </TableCell>
            ))}
            <TableCell className="text-muted-foreground">
              <UtcTime iso={record.createdAt} />
            </TableCell>
          </TableRow>
        ))}
      </AdminSection>
    </>
  );
}
