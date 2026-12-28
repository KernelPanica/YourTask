import type { FileKind } from "@yourtask/contracts";

/**
 * Тип файла по содержимому (R-2.24): первые байты сверяются с сигнатурами. Расширение должно совпасть
 * с найденным типом, иначе файл отклоняется — «картинка.png», которая на деле HTML, не пройдёт.
 */
const starts = (head: Buffer, bytes: number[], at = 0) => bytes.every((byte, index) => head[at + index] === byte);
const ascii = (head: Buffer, text: string, at = 0) => head.subarray(at, at + text.length).toString("latin1") === text;

export function isTextAttachment(kind: string) {
  return kind === "txt" || kind === "md" || kind === "csv";
}

/** Не обрезаем данные вслепую. Декодер переносит незавершённый символ
 * в следующий блок и отклоняет его, если байтов не хватило в конце файла. */
export function textInspector() {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let suffix = "";
  return (bytes?: Buffer): boolean => {
    let text: string;
    try {
      text = decoder.decode(bytes, { stream: bytes !== undefined });
    } catch {
      return false;
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return false;
    // Keep a possible tag prefix across the read boundary without buffering the file.
    const normalized = (suffix + text).replace(/<\s+/g, "<");
    if (/<(?:script|html|svg|iframe)/i.test(normalized)) return false;
    suffix = normalized.slice(-7);
    return true;
  };
}

export function validTextBytes(bytes: Buffer): boolean {
  const valid = textInspector();
  for (let at = 0; at < bytes.length; at += 65536) {
    if (!valid(bytes.subarray(at, at + 65536))) return false;
  }
  return valid();
}

/** Какие типы подходят под содержимое (у текста и zip-контейнеров их несколько). */
export function sniff(head: Buffer, isComplete = true): FileKind[] {
  if (starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return ["png"];
  if (starts(head, [0xff, 0xd8, 0xff])) return ["jpg"];
  if (ascii(head, "GIF87a") || ascii(head, "GIF89a")) return ["gif"];
  if (ascii(head, "RIFF") && ascii(head, "WEBP", 8)) return ["webp"];
  if (ascii(head, "ftyp", 4)) return ascii(head, "qt  ", 8) ? ["mov", "mp4"] : ["mp4", "mov"];
  if (starts(head, [0x1a, 0x45, 0xdf, 0xa3])) return ["webm"];
  if (ascii(head, "%PDF-")) return ["pdf"];
  // Документы Office — zip-контейнеры; отдельный zip тоже.
  if (starts(head, [0x50, 0x4b, 0x03, 0x04]) || starts(head, [0x50, 0x4b, 0x05, 0x06]))
    return ["docx", "xlsx", "pptx", "zip"];
  // Текст, в котором есть разметка HTML, текстом не считаем: браузер мог бы его исполнить.
  const valid = textInspector();
  if (valid(head) && (!isComplete || valid())) return ["txt", "md", "csv"];
  return [];
}
