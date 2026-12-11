import { z } from "zod";

import { catalog } from "./catalog.ts";

// What /api/generate takes, kept free of server-only code so the page that
// sends it can check its input with the same schema.

/** The longest prompt /api/generate takes, in characters. */
export const maxPromptLength = 2000;

/**
 * The most elements, and characters of JSON, an interface on screen may
 * have. The whole spec goes to the model with every edit, so these bound what
 * one edit costs; a generated dashboard is a few dozen elements and a few KB.
 */
export const maxSpecElements = 200;
export const maxSpecLength = 64 * 1024;

/**
 * An element of an interface on screen: a component the catalog has, its
 * props, and the keys of its children. Fields json-render adds (visible, on,
 * repeat...) pass through.
 */
const element = z.looseObject({
  type: z.enum(catalog.componentNames as [string, ...string[]]),
  props: z.record(z.string(), z.unknown()),
  children: z.array(z.string()).optional(),
});

/** json-render's spec, for the interface on screen: its root must be one of its elements. */
export const interfaceSpec = z
  .strictObject({
    root: z.string().min(1),
    elements: z
      .record(z.string().min(1).max(100), element)
      .refine((elements) => Object.keys(elements).length <= maxSpecElements, {
        message: `Keep the interface to ${maxSpecElements} elements or fewer`,
      }),
    state: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(({ root, elements }) => Object.hasOwn(elements, root), {
    path: ["root"],
    message: "The root must be one of the elements",
  })
  .refine((spec) => JSON.stringify(spec).length <= maxSpecLength, {
    message: `Keep the interface to ${maxSpecLength / 1024} KB of JSON or less`,
  });
export type InterfaceSpec = z.infer<typeof interfaceSpec>;
