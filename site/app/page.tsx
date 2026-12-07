const capabilities = [
  {
    title: "One place to ask",
    body: "Anyone can submit a request in a minute. WorkBot routes it to the right team with a priority, so nothing gets lost in chat or email.",
  },
  {
    title: "Every request, tracked",
    body: "Each request moves from open to done in plain sight. Teams change its status as they work, and everyone can see where it stands.",
  },
  {
    title: "Policies at hand",
    body: "Company policies live next to the work they govern, each with an owner and a date, so people follow the current rules.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-16 px-6 py-24 sm:py-32">
      <section className="flex max-w-3xl flex-col gap-6">
        <p className="text-sm font-medium tracking-wide text-muted uppercase">
          WorkBot
        </p>
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          WorkBot runs the repetitive work between your people and systems, from
          the first request to the final handoff.
        </h1>
      </section>

      <section aria-labelledby="capabilities" className="flex flex-col gap-8">
        <h2 id="capabilities" className="text-xl font-semibold tracking-tight">
          What it does
        </h2>
        <ul className="grid gap-6 sm:grid-cols-3">
          {capabilities.map(({ title, body }) => (
            <li
              key={title}
              className="flex flex-col gap-2 rounded-xl border border-border p-6"
            >
              <h3 className="font-semibold">{title}</h3>
              <p className="leading-7 text-muted">{body}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
