import { previewScope, type Preview } from "@/lib/githubPreview";

export function IconExternal() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.2 3.5h6.3v6.3M12.5 3.5 4.2 11.8" />
    </svg>
  );
}

export function PrScope({ preview }: { preview: Preview }) {
  const path = preview.files[preview.index].next;
  return (
    <section className="studio-pr-scope" aria-label="Pull request review scope">
      <span className="studio-pr-scope-file" title={path}>{path.split("/").at(-1)}</span>
      <span className="studio-pr-scope-count" role="status">{previewScope(preview)}</span>
      <a href={`https://github.com/${preview.repo}/pull/${preview.pr}/files`} target="_blank" rel="noopener noreferrer" aria-label="All changed files on GitHub">
        All files <IconExternal />
      </a>
    </section>
  );
}
