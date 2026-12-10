"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";

import { Button } from "@/components/ui/button";

/**
 * A code block with a Copy button. It copies the block's textContent, so the
 * clipboard gets the code, not the highlighting markup around it.
 */
export function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const text = pre.current?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // The browser refused the clipboard (no permission, not HTTPS): the
      // code is still there to select by hand.
    }
  }

  return (
    <div className="relative">
      <pre
        ref={pre}
        // Code without a language has no hljs class, so the inline-code chip
        // styles reach it: undo them inside a block.
        className="overflow-x-auto rounded-lg border bg-muted/50 p-3 pr-16 font-mono text-[0.8125rem] leading-6 [&_code]:rounded-none [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[length:inherit]"
        {...props}
      >
        {children}
      </pre>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="absolute top-2 right-2"
        onClick={copy}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
