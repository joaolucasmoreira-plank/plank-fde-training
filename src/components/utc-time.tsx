const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

const clockWithSeconds = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});

const dayOf = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/**
 * A time as HH:MM UTC, or HH:MM:SS with `seconds`, with the day first when it
 * isn't today (UTC), and the full time on hover.
 */
export function UtcTime({
  iso,
  seconds = false,
}: {
  iso: string;
  seconds?: boolean;
}) {
  const date = new Date(iso);
  const day = dayOf.format(date);
  const today = day === dayOf.format(new Date());
  const sameYear = date.getUTCFullYear() === new Date().getUTCFullYear();
  return (
    <time dateTime={iso} title={iso}>
      {today && sameYear ? "" : `${day}, `}
      {(seconds ? clockWithSeconds : clock).format(date)} UTC
    </time>
  );
}
