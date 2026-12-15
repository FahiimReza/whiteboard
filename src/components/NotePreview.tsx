import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { wikilinksToMarkdown } from "@/lib/markdown";

/**
 * Live markdown preview (#11/#12): GFM tables, code, and *interactive*
 * task-list checkboxes that write back to the note source. `[[wikilinks]]`
 * are rewritten to `#board:` links and reported via onWikiLink.
 */
export default function NotePreview({
  note,
  onToggleChecklist,
  onWikiLink,
}: {
  note: string;
  onToggleChecklist?: (occurrence: number, checked: boolean) => void;
  onWikiLink?: (boardName: string) => void;
}) {
  let checkboxIndex = 0;
  const source = wikilinksToMarkdown(note);
  return (
    <div className="wb-md flex-1 overflow-auto text-sm">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          input: (props: any) => {
            if (props.type !== "checkbox") return <input {...props} />;
            const occurrence = checkboxIndex++;
            return (
              <input
                {...props}
                checked={Boolean(props.checked)}
                onChange={(e: any) => onToggleChecklist?.(occurrence, e.target.checked)}
                aria-label={`Toggle checklist item ${occurrence + 1}`}
              />
            );
          },
          a: (props: any) => {
            const href: string = props.href ?? "";
            if (href.startsWith("#board:")) {
              const name = decodeURIComponent(href.slice("#board:".length));
              return (
                <a
                  href={href}
                  onClick={(e: any) => {
                    e.preventDefault();
                    onWikiLink?.(name);
                  }}
                  title={`Open board "${name}"`}
                >
                  {props.children}
                </a>
              );
            }
            return <a {...props} target="_blank" rel="noreferrer" />;
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
