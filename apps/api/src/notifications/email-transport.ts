import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { validEmail, type EmailTransport } from "./email.js";

/** A local MTA handles SMTP/TLS credentials; no shell or recipient-provided command arguments. */
export function createSendmailTransport(path: string, timeoutMs = 30_000): EmailTransport {
  if (!isAbsolute(path)) throw new Error("Sendmail path must be absolute");
  return {
    async send(message) {
      if (
        !validEmail(message.from) ||
        !validEmail(message.to) ||
        /[\r\n]/.test(message.subject) ||
        !/^<[a-z0-9]+@[a-z0-9.-]+>$/.test(message.messageId)
      ) {
        throw new Error("Invalid email headers");
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(path, ["-i", "-t"], { stdio: ["pipe", "ignore", "ignore"], shell: false });
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Mail transport timeout"));
        }, timeoutMs);
        timer.unref();
        child.once("error", () => {
          clearTimeout(timer);
          reject(new Error("Mail transport unavailable"));
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error("Mail transport failed"));
        });
        child.stdin.on("error", () => {
          /* Process errors are handled above. */
        });
        const subject = `=?UTF-8?B?${Buffer.from(message.subject).toString("base64")}?=`;
        child.stdin.end(
          [
            `From: ${message.from}`,
            `To: ${message.to}`,
            `Subject: ${subject}`,
            `Message-ID: ${message.messageId}`,
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=UTF-8",
            "Content-Transfer-Encoding: base64",
            "",
            Buffer.from(message.text)
              .toString("base64")
              .match(/.{1,76}/g)
              ?.join("\r\n") ?? "",
            "",
          ].join("\r\n"),
        );
      });
    },
  };
}
