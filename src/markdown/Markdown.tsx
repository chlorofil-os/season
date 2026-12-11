import { Fragment, useMemo, type ReactNode } from "react";
import { Check } from "lucide-react";
import { parseMarkdown, plainText, type Block, type Inline, type ListItem } from "./parse";

/**
 * Renders Season's markdown subset (`parse.ts`, LLD §6.8) as React elements. Text is always a React
 * text child, never HTML, so markup in the source shows as typed. Links open in a new tab with
 * `rel="noopener noreferrer"`; the parser has already dropped every target but http, https and
 * mailto. Headings start at `<h3>`: the stage owns `<h1>` and the task view's sections `<h2>`.
 *
 * A task item's box is a `role="checkbox"` button, not an `<input>`, so Ctrl/Cmd+Z right after a
 * click still reaches the workspace undo (the shell ignores keys typed into inputs). `onToggleTask`
 * gets the item's 0-based source line and its new state; without it the boxes are disabled.
 */
export function Markdown({
  source,
  onToggleTask,
  disabledHint,
  className = "",
}: {
  readonly source: string;
  readonly onToggleTask?: ((line: number, checked: boolean) => void) | undefined;
  /** Tooltip on a disabled box (the lock reason). */
  readonly disabledHint?: string | undefined;
  readonly className?: string;
}) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div data-season-markdown="" className={`min-w-0 space-y-3 break-words text-sm leading-relaxed text-foreground ${className}`}>
      {renderBlocks(blocks, { onToggleTask, disabledHint })}
    </div>
  );
}

interface RenderOptions {
  readonly onToggleTask: ((line: number, checked: boolean) => void) | undefined;
  readonly disabledHint: string | undefined;
}

const HEADING_CLASS = [
  "text-lg font-semibold",
  "text-base font-semibold",
  "text-sm font-semibold",
  "text-sm font-semibold text-muted-foreground",
] as const;

function renderBlocks(blocks: readonly Block[], opts: RenderOptions): ReactNode {
  return blocks.map((block, i) => <Fragment key={i}>{renderBlock(block, opts)}</Fragment>);
}

function renderBlock(block: Block, opts: RenderOptions): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return <p>{renderInlines(block.children)}</p>;
    case "heading": {
      const rank = Math.min(block.level, 4) - 1;
      const Tag = (["h3", "h4", "h5", "h6"] as const)[rank]!;
      return <Tag className={`${HEADING_CLASS[rank]} pt-1`}>{renderInlines(block.children)}</Tag>;
    }
    case "code":
      return (
        <pre className="overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs leading-normal text-foreground">
          <code data-lang={block.lang || undefined}>{block.text}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote className="space-y-3 border-l-2 border-primary/40 pl-3 text-muted-foreground">
          {renderBlocks(block.children, opts)}
        </blockquote>
      );
    case "hr":
      return <hr className="border-border" />;
    case "list": {
      const isTaskList = block.items.some((item) => item.task !== null);
      const listClass = isTaskList ? "space-y-1" : `space-y-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`;
      const items = block.items.map((item, i) => <Fragment key={i}>{renderItem(item, isTaskList, opts)}</Fragment>);
      return block.ordered ? (
        <ol className={listClass} start={block.start === 1 ? undefined : block.start}>
          {items}
        </ol>
      ) : (
        <ul className={listClass}>{items}</ul>
      );
    }
  }
}

function renderItem(item: ListItem, isTaskList: boolean, opts: RenderOptions): ReactNode {
  if (item.task === null) {
    return (
      <li className={isTaskList ? "ml-5 list-disc" : undefined}>
        <div className="min-w-0 space-y-1">{renderBlocks(item.children, opts)}</div>
      </li>
    );
  }
  const { line, checked } = item.task;
  const first = item.children[0];
  const label = first && (first.kind === "paragraph" || first.kind === "heading") ? plainText(first.children) : "";
  const toggle = opts.onToggleTask;
  return (
    <li data-task-line={line} className="flex list-none items-start gap-2">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={label || undefined}
        disabled={toggle === undefined}
        title={toggle === undefined ? opts.disabledHint : undefined}
        onClick={() => toggle?.(line, !checked)}
        className={`mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 ${
          checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:border-primary"
        }`}
      >
        {checked && <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />}
      </button>
      <div
        className={`min-w-0 flex-1 space-y-1 ${
          checked ? "[&>p:first-child]:text-muted-foreground [&>p:first-child]:line-through" : ""
        }`}
      >
        {renderBlocks(item.children, opts)}
      </div>
    </li>
  );
}

function renderInlines(nodes: readonly Inline[]): ReactNode {
  return nodes.map((node, i) => <Fragment key={i}>{renderInline(node)}</Fragment>);
}

function renderInline(node: Inline): ReactNode {
  switch (node.kind) {
    case "text":
      return node.text;
    case "break":
      return <br />;
    case "strong":
      return <strong className="font-semibold">{renderInlines(node.children)}</strong>;
    case "em":
      return <em>{renderInlines(node.children)}</em>;
    case "del":
      return <del className="text-muted-foreground">{renderInlines(node.children)}</del>;
    case "code":
      return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{node.text}</code>;
    case "link":
      return (
        <a
          href={node.href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
        >
          {renderInlines(node.children)}
        </a>
      );
  }
}
