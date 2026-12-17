import { Badge } from "@/components/ui/badge";

/** "dueDate" as "Due date". */
export function labelOf(field: string): string {
  const words = field.replace(/([A-Z])/g, " $1").toLowerCase();
  return words[0].toUpperCase() + words.slice(1);
}

/**
 * A value on one line: numbers grouped as 1,551.35 at the precision they were
 * read, objects as "Key: value, …".
 */
export function inline(value: unknown): string {
  if (value === null || value === undefined) return "Not given";
  if (typeof value === "number") {
    return value.toLocaleString("en-US", { maximumFractionDigits: 20 });
  }
  if (Array.isArray(value)) return value.map(inline).join(", ") || "None";
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([key, item]) => `${labelOf(key)}: ${inline(item)}`)
      .join(", ");
  }
  return String(value);
}

/** A field's value: a list as bullets, anything else on one line. */
function Value({ value }: { value: unknown }) {
  if (Array.isArray(value) && value.length > 0) {
    return (
      <ul className="list-disc pl-4">
        {value.map((item, index) => (
          <li key={index}>{inline(item)}</li>
        ))}
      </ul>
    );
  }
  const text = inline(value);
  return (
    <span
      className={
        value === null || (Array.isArray(value) && value.length === 0)
          ? "text-muted-foreground"
          : undefined
      }
    >
      {text}
    </span>
  );
}

/**
 * A record WorkBot read, one labeled row per top-level field, with a Check
 * badge on the fields it was least sure of.
 */
export function DocumentFields({
  data,
  review,
}: {
  data: Record<string, unknown>;
  review: readonly string[];
}) {
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
      {Object.entries(data).map(([field, value]) => (
        <div key={field} className="contents">
          <dt className="flex items-start gap-2 text-muted-foreground">
            {labelOf(field)}
            {review.includes(field) && (
              <Badge
                variant="destructive"
                title="WorkBot wasn't sure of this field"
              >
                Check
              </Badge>
            )}
          </dt>
          <dd className="min-w-0 break-words">
            <Value value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
