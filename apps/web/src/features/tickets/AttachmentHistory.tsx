import { useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Attachment } from "@yourtask/contracts";
import { useI18n } from "../../i18n";
import { Button } from "../../components/ui";
import { api } from "../../api/client";

/** The shareable link always points at the current revision. Render exactly
 * the revision named on the card, even when another person has just uploaded. */
export function revisionUrl(file: Attachment) {
  return file.revision && !file.url.includes("?") ? file.url + "?version=" + file.revision : file.url;
}

const previewBytes = 65536;
async function previewText(file: Attachment, signal: AbortSignal) {
  if (!file.size) return "";
  const response = await fetch(revisionUrl(file), {
    signal,
    mode: "same-origin",
    cache: "no-store",
    headers: { Range: "bytes=0-" + (previewBytes - 1) },
  });
  const expected = Math.min(previewBytes, file.size);
  if (!response.ok || Number(response.headers.get("content-length")) !== expected) {
    await response.body?.cancel();
    throw new Error("Cannot preview attachment");
  }
  const bytes = await response.arrayBuffer();
  // A range can end between two bytes of a UTF-8 character.
  return new TextDecoder().decode(bytes, { stream: file.size > previewBytes });
}

function TextContents({ file }: { file: Attachment }) {
  const ru = useI18n().locale === "ru";
  const result = useQuery({
    queryKey: ["attachment-preview", file.id, file.revision],
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => previewText(file, signal),
  });
  if (result.isError) return <span role="alert">{ru ? "Предпросмотр недоступен" : "Preview unavailable"}</span>;
  if (result.isPending) return <span role="status">{ru ? "Загрузка…" : "Loading…"}</span>;
  return (
    <>
      <pre tabIndex={0}>{result.data}</pre>
      {file.size > previewBytes && (
        <small>
          {ru
            ? "Показано начало файла. Скачайте файл, чтобы прочитать целиком."
            : "Preview truncated. Download the file to read the rest."}
        </small>
      )}
    </>
  );
}

export function DocumentPreview({ file }: { file: Attachment }) {
  const ru = useI18n().locale === "ru";
  const [open, setOpen] = useState(false);
  if (file.kind === "pdf")
    return (
      <a className="attachment-open" href={revisionUrl(file)} target="_blank" rel="noopener noreferrer">
        {ru ? "Открыть PDF" : "Open PDF"}
      </a>
    );
  if (!["md", "txt", "csv"].includes(file.kind)) return null;
  return (
    <details className="attachment-text" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{ru ? "Предпросмотр" : "Preview"}</summary>
      {open && <TextContents file={file} />}
    </details>
  );
}
export function VersionActions({ item, replace }: { item: Attachment; replace: (file: File) => void }) {
  const ru = useI18n().locale === "ru";
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const versions = useQuery({
    queryKey: ["attachment-versions", item.id, item.revision],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => api<{ items: Attachment[] }>(item.url + "/versions", { signal }),
  });
  return (
    <details className="attachment-versions" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {ru ? "Версии" : "Versions"} · {item.revision ?? 1}
      </summary>
      {item.canReplace && (
        <>
          <Button variant="secondary" type="button" size="sm" onClick={() => input.current?.click()}>
            {ru ? "Загрузить новую версию" : "Upload a new version"}
          </Button>
          <input
            ref={input}
            hidden
            type="file"
            aria-label={ru ? "Новая версия " + item.name : "New version of " + item.name}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) replace(file);
              event.target.value = "";
            }}
          />
        </>
      )}
      {versions.isError ? (
        <span role="alert">{ru ? "Не удалось загрузить версии" : "Cannot load versions"}</span>
      ) : (
        <ol>
          {versions.data?.items.map((file) => (
            <li key={file.revision}>
              <a href={file.url} target="_blank" rel="noopener noreferrer">
                v{file.revision} · {file.name}
              </a>{" "}
              <span>
                {new Date(file.createdAt).toLocaleString(ru ? "ru" : "en")} · {file.uploadedBy?.name ?? "—"}
              </span>
              {file.revision !== item.revision && <DocumentPreview file={file} />}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
