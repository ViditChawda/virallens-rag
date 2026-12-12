"use client";

// Shows the cited page(s) of the ORIGINAL PDF with the claim's key words highlighted.
// Loaded lazily (next/dynamic, ssr: false): pdf.js is large and needs the browser.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import { Loader2 } from "lucide-react";
import { highlightHtml } from "@/lib/highlight";

// Must be set in the same module that renders <Document>/<Page> (react-pdf docs).
// Served from our own bundle, not a CDN.
pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

export default function PdfPageView({ url, pageStart, pageEnd, pattern }: {
  url: string;
  pageStart: number;
  pageEnd: number;
  pattern: RegExp | null;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const scrolled = useRef(false);

  // render pages at the panel's width
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // same object every render, or react-pdf reloads the file; send the session cookie
  const file = useMemo(() => ({ url, withCredentials: true }), [url]);

  const renderText = useCallback(({ str }: { str: string }) => highlightHtml(str, pattern), [pattern]);

  // bring the first highlight into view once its page's text layer exists
  const onTextLayer = useCallback(() => {
    if (scrolled.current) return;
    const mark = boxRef.current?.querySelector("mark");
    if (mark) {
      scrolled.current = true;
      mark.scrollIntoView({ block: "center" });
    }
  }, []);

  const last = numPages ? Math.min(pageEnd, numPages) : pageEnd;
  const pages = Array.from({ length: Math.max(1, last - pageStart + 1) }, (_, i) => pageStart + i);

  return (
    <div ref={boxRef} className="pdf-view w-full">
      <Document
        file={file}
        onLoadSuccess={(doc) => setNumPages(doc.numPages)}
        loading={<Status><Loader2 className="size-4 animate-spin" /> Loading the original PDF…</Status>}
        error={<Status>Couldn&apos;t open the original file. It may have been deleted.</Status>}
      >
        {width > 0 &&
          pages.map((p) => (
            <div key={p} className="mb-3">
              <p className="mb-1 text-xs text-muted-foreground">Page {p}</p>
              <Page
                pageNumber={p}
                width={width}
                renderAnnotationLayer={false}
                customTextRenderer={renderText}
                onRenderTextLayerSuccess={onTextLayer}
                loading={<Status><Loader2 className="size-4 animate-spin" /> Rendering page {p}…</Status>}
                className="overflow-hidden rounded-md border shadow-sm"
              />
            </div>
          ))}
      </Document>
    </div>
  );
}

function Status({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">{children}</div>;
}
