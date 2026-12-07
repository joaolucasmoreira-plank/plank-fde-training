import Markdown, { type Components, type ExtraProps } from "react-markdown";

/** Drops the syntax-tree `node` react-markdown passes, so it isn't rendered as an attribute. */
function domProps<P extends ExtraProps>(props: P): Omit<P, "node"> {
  const { node, ...rest } = props;
  void node;
  return rest;
}

// The page's <h1> is the policy's title, so a # heading in the body is shown
// as a section heading, like ##.
const sectionHeading: Components["h2"] = (props) => (
  <h2
    className="mt-6 text-xl font-semibold tracking-tight text-foreground"
    {...domProps(props)}
  />
);

const components: Components = {
  h1: sectionHeading,
  h2: sectionHeading,
  h3: (props) => (
    <h3
      className="mt-4 text-lg font-semibold tracking-tight text-foreground"
      {...domProps(props)}
    />
  ),
  ul: (props) => (
    <ul
      className="flex list-disc flex-col gap-1.5 pl-6 marker:text-muted-foreground"
      {...domProps(props)}
    />
  ),
  ol: (props) => (
    <ol
      className="flex list-decimal flex-col gap-1.5 pl-6 marker:text-muted-foreground"
      {...domProps(props)}
    />
  ),
  li: (props) => <li className="pl-1" {...domProps(props)} />,
  strong: (props) => (
    <strong className="font-semibold text-foreground" {...domProps(props)} />
  ),
  a: (props) => (
    <a
      className="font-medium text-foreground underline underline-offset-4"
      {...domProps(props)}
    />
  ),
};

/** A policy's Markdown body. Raw HTML in the file is dropped, not rendered. */
export function PolicyBody({ markdown }: { markdown: string }) {
  return (
    <div className="flex flex-col gap-4 leading-7 text-foreground/90">
      <Markdown components={components} skipHtml>
        {markdown}
      </Markdown>
    </div>
  );
}
