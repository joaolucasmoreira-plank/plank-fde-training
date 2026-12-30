"use client";

import {
  ActionProvider,
  createStateStore,
  defineRegistry,
  JSONUIProvider,
  Renderer,
  type Spec,
  useBoundProp,
  useStateStore,
} from "@json-render/react";
import { cn } from "cn";
import NextLink from "next/link";
import {
  Children,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { catalog } from "@/lib/catalog";
import {
  fileFromPage,
  filing,
  type Submission,
} from "@/lib/requests/file-from-page";

// The registry draws each catalog component with the shadcn/ui primitives.
//
// Elements stream in one at a time, and can arrive before the state their
// props read. json-render wraps each element in an error boundary that resets
// only when the element itself changes, so a component that threw on a list
// still missing would stay hidden once the state arrived: every list prop
// defaults to [].

const gaps = { sm: "gap-2", md: "gap-4", lg: "gap-6" } as const;

const columns: Record<number, string> = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-2 lg:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
};

const badgeVariants = {
  neutral: "secondary",
  info: "outline",
  success: "default",
  warning: "outline",
  danger: "destructive",
} as const;

// From dark to light, so the first slices stand out most.
const sliceColors = [
  "var(--chart-5)",
  "var(--chart-3)",
  "var(--chart-2)",
  "var(--chart-4)",
  "var(--chart-1)",
];

type Point = { label: string; value: number };

/** The points a chart can draw: finite numbers, never below zero. */
function points(data: Point[] | null | undefined): Point[] {
  return (data ?? []).map((point) => ({
    label: String(point?.label ?? ""),
    value:
      typeof point?.value === "number" && Number.isFinite(point.value)
        ? Math.max(point.value, 0)
        : 0,
  }));
}

/** What a chart shows, read aloud by screen readers in place of the drawing. */
function describe(title: string | null | undefined, data: Point[]) {
  const values = data.map(({ label, value }) => `${label}: ${value}`);
  return [title, ...values].filter(Boolean).join(", ");
}

function ChartFrame({
  title,
  children,
}: {
  title: string | null | undefined;
  children: ReactNode;
}) {
  return (
    <figure className="flex flex-col gap-3">
      {title ? (
        <figcaption className="text-sm font-medium">{title}</figcaption>
      ) : null}
      {children}
    </figure>
  );
}

/**
 * A field's value: held in the spec's state when the prop is bound with
 * `$bindState`, so actions and visible conditions can read it, and in the
 * component otherwise, so an unbound field still takes typing.
 */
function useField<T>(value: T, path: string | undefined) {
  const [bound, setBound] = useBoundProp<T>(value, path);
  const [local, setLocal] = useState(value);
  // An unbound value the stream changes later replaces what was there.
  const [streamed, setStreamed] = useState(value);
  if (!path && !Object.is(value, streamed)) {
    setStreamed(value);
    setLocal(value);
  }
  return path ? ([bound, setBound] as const) : ([local, setLocal] as const);
}

/** A field's error, under it, as on the request form. */
function FieldError({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return (
    <p id={id} className="text-sm text-destructive">
      {message}
    </p>
  );
}

/** The props that tie a field to its error, when there is one. */
function describedBy(id: string, error: string | null | undefined) {
  return error
    ? { "aria-invalid": true, "aria-describedby": `${id}-error` }
    : {};
}

/**
 * The href when it's a path on this site, or undefined. The model writes it,
 * so it must start with one "/" and hold no backslash, space or control
 * character: browsers read "/\" as "//" and drop tabs and line breaks, which
 * could turn it into a link to another site.
 */
export function sitePath(href: unknown): string | undefined {
  if (typeof href !== "string" || !href.startsWith("/")) return undefined;
  if (href.startsWith("//") || href.includes("\\")) return undefined;
  if ([...href].some((c) => c <= " " || c === "\u007f")) return undefined;
  return href;
}

export const { registry } = defineRegistry(catalog, {
  components: {
    Page: ({ props, children }) => (
      <section className="flex flex-col gap-6">
        {props.title || props.description ? (
          <header className="flex flex-col gap-1">
            {props.title ? (
              <h2 className="text-xl font-semibold tracking-tight">
                {props.title}
              </h2>
            ) : null}
            {props.description ? (
              <p className="text-sm text-muted-foreground">
                {props.description}
              </p>
            ) : null}
          </header>
        ) : null}
        {children}
      </section>
    ),

    Stack: ({ props, children }) => (
      <div
        className={cn(
          "flex",
          props.direction === "horizontal"
            ? "flex-row flex-wrap items-center"
            : "flex-col",
          gaps[props.gap ?? "md"] ?? gaps.md,
        )}
      >
        {children}
      </div>
    ),

    Grid: ({ props, children }) => (
      <div
        className={cn(
          "grid grid-cols-1",
          columns[props.columns] ?? columns[2],
          gaps[props.gap ?? "md"] ?? gaps.md,
        )}
      >
        {children}
      </div>
    ),

    Card: ({ props, children }) => (
      <Card>
        {props.title || props.description ? (
          <CardHeader>
            {props.title ? <CardTitle>{props.title}</CardTitle> : null}
            {props.description ? (
              <CardDescription>{props.description}</CardDescription>
            ) : null}
          </CardHeader>
        ) : null}
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    ),

    Heading: ({ props }) => {
      if (props.level === 3) {
        return <h4 className="text-base font-medium">{props.text}</h4>;
      }
      if (props.level === 2) {
        return <h3 className="text-lg font-semibold">{props.text}</h3>;
      }
      return (
        <h2 className="text-xl font-semibold tracking-tight">{props.text}</h2>
      );
    },

    Text: ({ props }) => (
      <p
        className={cn(
          "text-sm",
          props.tone === "muted" && "text-muted-foreground",
        )}
      >
        {props.text}
      </p>
    ),

    Metric: ({ props }) => (
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{props.label}</p>
        <p className="text-2xl font-semibold tracking-tight tabular-nums">
          {props.value}
        </p>
        {props.detail ? (
          <p className="text-xs text-muted-foreground">{props.detail}</p>
        ) : null}
      </div>
    ),

    Progress: ({ props }) => (
      <Progress
        value={Math.min(Math.max(Number(props.value) || 0, 0), 100)}
        className="w-full"
      >
        <ProgressLabel>{props.label}</ProgressLabel>
        <ProgressValue />
      </Progress>
    ),

    Badge: ({ props }) => (
      <Badge variant={badgeVariants[props.tone] ?? "secondary"}>
        {props.text}
      </Badge>
    ),

    Alert: ({ props }) => (
      <Alert variant={props.tone === "danger" ? "destructive" : "default"}>
        <AlertTitle>{props.title}</AlertTitle>
        {props.description ? (
          <AlertDescription>{props.description}</AlertDescription>
        ) : null}
      </Alert>
    ),

    Link: ({ props }) => {
      const href = sitePath(props.href);
      if (!href) return null;
      return (
        <NextLink
          href={href}
          className="w-fit text-sm font-medium underline underline-offset-4"
        >
          {props.text}
        </NextLink>
      );
    },

    Table: ({ props }) => {
      const headings = props.columns ?? [];
      const rows = props.rows ?? [];
      return (
        <Table>
          {props.caption ? <TableCaption>{props.caption}</TableCaption> : null}
          <TableHeader>
            <TableRow>
              {headings.map((heading, i) => (
                <TableHead key={i}>{heading}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, i) => (
              <TableRow key={i}>
                {(row ?? []).map((cell, j) => (
                  <TableCell
                    key={j}
                    className={cn(typeof cell === "number" && "tabular-nums")}
                  >
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    },

    // Horizontal bars, each as long as its share of the largest value.
    BarChart: ({ props }) => {
      const data = points(props.data);
      const max = Math.max(0, ...data.map((point) => point.value));
      return (
        <ChartFrame title={props.title}>
          <ul className="flex flex-col gap-3">
            {data.map((point, i) => (
              <li
                key={i}
                className="grid grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-3 text-sm"
              >
                <span className="truncate text-muted-foreground">
                  {point.label}
                </span>
                <span className="h-2 rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-primary"
                    style={{
                      width: `${max > 0 ? (point.value / max) * 100 : 0}%`,
                    }}
                  />
                </span>
                <span className="text-right font-medium tabular-nums">
                  {point.value}
                </span>
              </li>
            ))}
          </ul>
        </ChartFrame>
      );
    },

    // A line across the points, from the first label to the last.
    LineChart: ({ props }) => {
      const data = points(props.data);
      const max = Math.max(0, ...data.map((point) => point.value));
      const x = (i: number) =>
        data.length > 1 ? (i / (data.length - 1)) * 100 : 50;
      const y = (value: number) => 38 - (max > 0 ? (value / max) * 36 : 0);
      return (
        <ChartFrame title={props.title}>
          <svg
            viewBox="0 0 100 40"
            preserveAspectRatio="none"
            className="h-32 w-full text-primary"
            role="img"
            aria-label={describe(props.title, data)}
          >
            <line
              x1="0"
              x2="100"
              y1="38"
              y2="38"
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
            />
            {data.length > 0 ? (
              <polyline
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                points={data
                  .map((point, i) => `${x(i)},${y(point.value)}`)
                  .join(" ")}
              />
            ) : null}
          </svg>
          {data.length > 0 ? (
            <div className="flex justify-between gap-2 text-xs text-muted-foreground">
              <span>{data[0].label}</span>
              {data.length > 1 ? <span>{data.at(-1)?.label}</span> : null}
            </div>
          ) : null}
        </ChartFrame>
      );
    },

    // A donut: each slice is a dash of one circle's stroke, with a legend.
    PieChart: ({ props }) => {
      const data = points(props.data);
      const total = data.reduce((sum, point) => sum + point.value, 0);
      let start = 0;
      return (
        <ChartFrame title={props.title}>
          <div className="flex flex-wrap items-center gap-6">
            <svg
              viewBox="0 0 42 42"
              className="size-32 shrink-0 -rotate-90"
              role="img"
              aria-label={describe(props.title, data)}
            >
              <circle
                cx="21"
                cy="21"
                r="15.915"
                fill="none"
                strokeWidth="6"
                className="stroke-muted"
              />
              {total > 0
                ? data.map((point, i) => {
                    const share = (point.value / total) * 100;
                    const offset = -start;
                    start += share;
                    return (
                      <circle
                        key={i}
                        cx="21"
                        cy="21"
                        r="15.915"
                        fill="none"
                        strokeWidth="6"
                        stroke={sliceColors[i % sliceColors.length]}
                        strokeDasharray={`${share} ${100 - share}`}
                        strokeDashoffset={offset}
                      />
                    );
                  })
                : null}
            </svg>
            <ul className="flex flex-col gap-2 text-sm">
              {data.map((point, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{
                      background: sliceColors[i % sliceColors.length],
                    }}
                  />
                  <span className="text-muted-foreground">{point.label}</span>
                  <span className="font-medium tabular-nums">
                    {point.value}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </ChartFrame>
      );
    },

    Timeline: ({ props }) => (
      <ol className="flex flex-col gap-5 border-l pl-5">
        {(props.items ?? []).map((item, i) => (
          <li key={i} className="relative flex flex-col gap-0.5">
            <span
              aria-hidden
              className="absolute top-1.5 -left-[1.5625rem] size-2 rounded-full bg-primary"
            />
            <p className="text-sm font-medium">{item?.title}</p>
            {item?.date ? (
              <p className="text-xs text-muted-foreground">{item.date}</p>
            ) : null}
            {item?.description ? (
              <p className="text-sm text-muted-foreground">
                {item.description}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    ),

    // Controlled: the selected label lives in the spec's state when value is
    // bound, so a visible condition on another element can read it.
    Tabs: ({ props, children, bindings }) => {
      const labels = props.labels ?? [];
      const [selected, select] = useField(props.value ?? null, bindings?.value);
      const panels = Children.toArray(children);
      const value =
        selected && labels.includes(selected) ? selected : (labels[0] ?? "");
      // The tab shown when none, or one that's gone, was selected goes into
      // state too, so visible conditions agree with what's on screen.
      useEffect(() => {
        if (bindings?.value && value && value !== selected) select(value);
      }, [bindings?.value, value, selected, select]);
      return (
        <Tabs
          value={value}
          onValueChange={(next) => select(String(next))}
          className="gap-4"
        >
          <TabsList>
            {labels.map((label) => (
              <TabsTrigger key={label} value={label}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          {labels.map((label, i) => (
            <TabsContent key={label} value={label}>
              {panels[i]}
            </TabsContent>
          ))}
        </Tabs>
      );
    },

    Form: ({ props, children }) => (
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => event.preventDefault()}
      >
        {props.title ? (
          <h3 className="text-lg font-semibold">{props.title}</h3>
        ) : null}
        {children}
      </form>
    ),

    Input: ({ props, bindings }) => {
      const id = useId();
      const [value, setValue] = useField(props.value ?? "", bindings?.value);
      return (
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{props.label}</Label>
          <Input
            id={id}
            value={value ?? ""}
            placeholder={props.placeholder ?? undefined}
            onChange={(event) => setValue(event.target.value)}
            {...describedBy(id, props.error)}
          />
          <FieldError id={`${id}-error`} message={props.error} />
        </div>
      );
    },

    Textarea: ({ props, bindings }) => {
      const id = useId();
      const [value, setValue] = useField(props.value ?? "", bindings?.value);
      return (
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{props.label}</Label>
          <Textarea
            id={id}
            value={value ?? ""}
            placeholder={props.placeholder ?? undefined}
            onChange={(event) => setValue(event.target.value)}
            {...describedBy(id, props.error)}
          />
          <FieldError id={`${id}-error`} message={props.error} />
        </div>
      );
    },

    Select: ({ props, bindings }) => {
      const id = useId();
      const options = props.options ?? [];
      const [value, setValue] = useField(props.value ?? null, bindings?.value);
      return (
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{props.label}</Label>
          <Select
            value={value ?? null}
            onValueChange={(next) =>
              setValue(next == null ? null : String(next))
            }
            items={options.map((option) => ({ value: option, label: option }))}
          >
            <SelectTrigger
              id={id}
              className="w-full"
              {...describedBy(id, props.error)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option} value={option} label={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id={`${id}-error`} message={props.error} />
        </div>
      );
    },

    Checkbox: ({ props, bindings }) => {
      const id = useId();
      const [checked, setChecked] = useField(
        props.checked ?? false,
        bindings?.checked,
      );
      return (
        <div className="flex items-center gap-2">
          <Checkbox
            id={id}
            checked={Boolean(checked)}
            onCheckedChange={(next) => setChecked(next)}
          />
          <Label htmlFor={id}>{props.label}</Label>
        </div>
      );
    },

    Button: ({ props, emit }) => (
      <Button
        type="button"
        variant={props.variant === "secondary" ? "secondary" : "default"}
        className="w-fit"
        onClick={() => emit("press")}
      >
        {props.label}
      </Button>
    ),
  },
  // Actions passes the real handler, which needs the page's store.
  actions: { submit_request: async () => {} },
});

/** JSON Pointer for a top-level state key: `~` and `/` escaped. */
function pointer(key: string) {
  return `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

/** The one action a generated page may run, and only from a Button. */
function pressAction(on: unknown) {
  const press = (on as { press?: unknown } | null)?.press;
  const binding = Array.isArray(press) ? press[0] : press;
  if (
    !binding ||
    typeof binding !== "object" ||
    (binding as { action?: unknown }).action !== "submit_request"
  ) {
    return undefined;
  }
  const { params } = binding as { params?: Record<string, unknown> };
  return { press: { action: "submit_request", ...(params ? { params } : {}) } };
}

/**
 * The spec with only the fields the catalog's prompt teaches: type, props,
 * children, visible and repeat, plus a Button's press. The model writes the
 * spec from request text anyone can type, so json-render features that run
 * actions without a click (watch, a field's on, onSuccess chains) are dropped:
 * filing a request always takes the person pressing a Button.
 */
export function safeSpec(spec: Spec): Spec {
  const held: unknown = spec.elements;
  const entries =
    held && typeof held === "object" && !Array.isArray(held)
      ? Object.entries(held).filter(
          ([, element]) => element && typeof element === "object",
        )
      : [];
  const elements = Object.fromEntries(
    entries.map(([key, element]) => {
      const { type, props, children, visible, repeat, on } =
        element as Spec["elements"][string];
      const press = type === "Button" ? pressAction(on) : undefined;
      return [
        key,
        {
          type,
          props,
          children: children ?? [],
          ...(visible === undefined ? {} : { visible }),
          ...(repeat === undefined ? {} : { repeat }),
          ...(press ? { on: press } : {}),
        },
      ];
    }),
  );
  return { ...spec, elements } as Spec;
}

/**
 * The spec's state as leaf paths and values: objects open up, while arrays
 * and other values are leaves, so a field the model nests in an object
 * (/form/title) is its own path.
 */
function leaves(
  value: unknown,
  path: string,
  into: Map<string, unknown> = new Map(),
) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0 && path) into.set(path, value);
    for (const [key, child] of entries) {
      leaves(child, `${path}${pointer(key)}`, into);
    }
  } else if (path) {
    into.set(path, value);
  }
  return into;
}

/**
 * Whether the page shows what filing a request did: an element that reads
 * /submission/message is drawn, reached from the root through children, with
 * no visible condition on the way but the catalog's own, on the element
 * itself. An element an edit hid or left out of its parent doesn't count, so
 * the result shows above the page instead. Field errors alone don't say a
 * request was filed.
 */
function showsSubmission(spec: Spec) {
  const catalogVisible = JSON.stringify({ $state: "/submission/status" });
  const seen = new Set<string>();
  const shows = (key: string): boolean => {
    const element = spec.elements[key];
    if (!element || seen.has(key)) return false;
    seen.add(key);
    const reads = JSON.stringify(element.props ?? {}).includes(
      '"/submission/message"',
    );
    const visible =
      element.visible === undefined ? null : JSON.stringify(element.visible);
    if (reads) return visible === null || visible === catalogVisible;
    if (visible !== null) return false;
    return (element.children ?? []).some(shows);
  };
  return shows(spec.root);
}

/** The press param that names the Button pressed; the request never gets it. */
const pressedButton = "__button";

/**
 * The spec with each Button that runs submit_request naming itself in its
 * params, so the handler knows which form was filed. It overwrites any value
 * the model put there.
 */
function tagButtons(spec: Spec): Spec {
  const elements = Object.fromEntries(
    Object.entries(spec.elements).map(([key, element]) => {
      const press = (
        element.on as { press?: { params?: Record<string, unknown> } }
      )?.press;
      if (!press) return [key, element];
      return [
        key,
        {
          ...element,
          on: {
            press: {
              ...press,
              params: { ...press.params, [pressedButton]: key },
            },
          },
        },
      ];
    }),
  );
  return { ...spec, elements } as Spec;
}

/** The state paths one Button's submit_request reads: its form's fields. */
function buttonPaths(spec: Spec, button: unknown) {
  const element = typeof button === "string" ? spec.elements[button] : null;
  const params = (
    element?.on as { press?: { params?: Record<string, unknown> } } | undefined
  )?.press?.params;
  const paths: string[] = [];
  for (const value of Object.values(params ?? {})) {
    const ref = value as { $state?: unknown; $bindState?: unknown } | null;
    const path = ref?.$state ?? ref?.$bindState;
    if (typeof path === "string") paths.push(path);
  }
  return paths;
}

/**
 * Builds the page's action handlers. They need the page's store, which only
 * exists inside the provider, so this sits inside it and hands them to its
 * own ActionProvider. submit_request files the request through
 * fileFromPage, writes each step to /submission for the page to show, and
 * resets the pressed form's fields once the request is filed.
 */
function Actions({
  spec,
  assistant,
  onUnshownSubmission,
  children,
}: {
  spec: Spec | null;
  assistant: string;
  onUnshownSubmission?: (submission: Submission) => void;
  children: ReactNode;
}) {
  const store = useStateStore();
  // ActionProvider takes its handlers once, so they read the latest of these.
  const latest = useRef({ store, spec, assistant, onUnshownSubmission });
  useEffect(() => {
    latest.current = { store, spec, assistant, onUnshownSubmission };
  });
  const busy = useRef(false);

  const [handlers] = useState(() => ({
    submit_request: async (params: Record<string, unknown>) => {
      if (busy.current) return;
      busy.current = true;
      const show = (submission: Submission) => {
        const { store, spec, onUnshownSubmission } = latest.current;
        store.set("/submission", submission);
        if (spec && !showsSubmission(spec)) onUnshownSubmission?.(submission);
      };
      const { [pressedButton]: button, ...values } = params;
      // The pressed form's fields and what they held when it was sent.
      const sent = new Map(
        buttonPaths(
          latest.current.spec ?? { root: "", elements: {} },
          button,
        ).map((path) => [path, JSON.stringify(latest.current.store.get(path))]),
      );
      try {
        show(filing);
        const submission = await fileFromPage(values, latest.current.assistant);
        const { store, spec } = latest.current;
        if (submission.status === "filed" && spec) {
          // Only the fields still holding what was sent: text typed while
          // the request was on its way stays.
          const initial = leaves(spec.state ?? {}, "");
          const reset: Record<string, unknown> = {};
          for (const [path, value] of sent) {
            if (JSON.stringify(store.get(path)) !== value) continue;
            const start = initial.get(path);
            reset[path] =
              start === undefined ? undefined : structuredClone(start);
          }
          store.update(reset);
        }
        show(submission);
      } finally {
        busy.current = false;
      }
    },
  }));

  return <ActionProvider handlers={handlers}>{children}</ActionProvider>;
}

/**
 * Draws a generated interface as it streams in. The page's state lives in a
 * store created once. Whenever the spec changes, each state path whose value
 * in the spec changed since the last copy is copied in, cloned: state that
 * arrives after the element reading it still shows, an array the stream
 * changed in place (same identity) still counts as changed, and what the
 * person typed stays until the spec itself changes that path. A form's
 * submit_request files the request and shows what happened in the page;
 * `onUnshownSubmission` gets it too when the page has nothing that shows it.
 */
export function GeneratedUI({
  spec,
  assistant,
  loading = false,
  onUnshownSubmission,
}: {
  spec: Spec | null;
  /** What the assistant is called. */
  assistant: string;
  loading?: boolean;
  onUnshownSubmission?: (submission: Submission) => void;
}) {
  const [store] = useState(() => createStateStore({}));

  // Each path's value, as JSON, when it was last copied in.
  const copied = useRef(new Map<string, string>());
  useEffect(() => {
    if (!spec) return;
    const changed: Record<string, unknown> = {};
    const now = leaves(spec.state ?? {}, "");
    // A path an edit removed or moved is cleared, so nothing shows or files
    // its old value; paths the spec never held, typed in by the person, stay.
    // Clearing comes first, so an empty object that gains fields keeps them.
    for (const path of copied.current.keys()) {
      if (now.has(path)) continue;
      copied.current.delete(path);
      changed[path] = undefined;
    }
    for (const [path, value] of now) {
      const json = JSON.stringify(value);
      if (copied.current.get(path) === json) continue;
      copied.current.set(path, json);
      changed[path] = structuredClone(value);
    }
    if (Object.keys(changed).length > 0) store.update(changed);
  }, [spec, store]);

  const shown = useMemo(
    () => (spec ? tagButtons(safeSpec(spec)) : null),
    [spec],
  );

  return (
    <JSONUIProvider registry={registry} store={store}>
      <Actions
        spec={shown}
        assistant={assistant}
        onUnshownSubmission={onUnshownSubmission}
      >
        <Renderer spec={shown} registry={registry} loading={loading} />
      </Actions>
    </JSONUIProvider>
  );
}
