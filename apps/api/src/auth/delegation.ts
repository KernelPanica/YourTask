import { activityReport } from "@yourworkspace/client/activity-report";
import { createPublicKey, verify, type KeyObject } from "node:crypto";

export const YOURDASH_PEOPLE_ASSERTION = {
  issuer: "yourdash",
  audience: "urn:yourtask:yourdash:people",
  scope: "people:read",
} as const;

export const YOURDASH_WORK_ASSERTION = {
  issuer: "yourdash",
  audience: "urn:yourtask:yourdash:work",
  scope: "work:read",
} as const;

export const YOURDASH_WRITE_ASSERTION = {
  issuer: "yourdash",
  audience: "urn:yourtask:yourdash:work-write",
  scope: "work:write",
} as const;

export function yourDashWriteViewerSubject(authorization: unknown, key: KeyObject): string | null {
  return delegationViewerSubject(authorization, key, YOURDASH_WRITE_ASSERTION);
}

export const YOURSPACE_PROFILE_ORG_ASSERTION = {
  issuer: "yourspace",
  audience: "urn:yourtask:yourspace:profile-org",
  scope: "profile-org:read",
} as const;

const ASSERTION_TYPE = "yourtask-delegation+jwt";
const LIFETIME_SECONDS = 60;
const CLOCK_SKEW_SECONDS = 5;

export function readDelegationPublicKey(encoded: string): KeyObject {
  const der = Buffer.from(encoded, "base64");
  if (der.length !== 44 || der.toString("base64") !== encoded) {
    throw new Error("An Ed25519 public key in base64 DER SPKI format is required");
  }
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("An Ed25519 public key is required");
  return key;
}

function decodeObject(encoded: string): Record<string, unknown> | null {
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) return null;
  const parsed: unknown = JSON.parse(bytes.toString("utf8"));
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

/** Returns the authenticated viewer subject, never a caller-supplied role or requested subject. */
export function yourDashViewerSubject(authorization: unknown, key: KeyObject): string | null {
  return delegationViewerSubject(authorization, key, YOURDASH_PEOPLE_ASSERTION);
}

export function yourDashWorkViewerSubject(authorization: unknown, key: KeyObject): string | null {
  return delegationViewerSubject(authorization, key, YOURDASH_WORK_ASSERTION);
}

/** Reports require the roster and work scope together, issued for one viewer. */
export function yourDashReportViewerSubject(authorization: unknown, key: KeyObject): string | null {
  return delegationViewerSubject(authorization, key, {
    issuer: "yourdash",
    audience: activityReport.audience,
    scope: activityReport.scope,
  });
}

/** The signed target must match the requested profile, independently of the real viewer. */
export function yourSpaceProfileViewerSubject(authorization: unknown, key: KeyObject, subject: string): string | null {
  return delegationViewerSubject(authorization, key, YOURSPACE_PROFILE_ORG_ASSERTION, subject);
}

/** Only a verified Dash assertion for this exact viewer and operation carries its site decision. */
export function delegatedReportExport(
  authorization: unknown,
  key: KeyObject | null | undefined,
  subject: string | null,
  write: boolean,
) {
  if (!key || !subject) return false;
  return (
    delegationViewerSubject(
      authorization,
      key,
      write ? YOURDASH_WRITE_ASSERTION : YOURDASH_WORK_ASSERTION,
      undefined,
      true,
    ) === subject
  );
}

function delegationViewerSubject(
  authorization: unknown,
  key: KeyObject,
  purpose: { issuer: string; audience: string; scope: string },
  targetSubject?: string,
  requireExport = false,
): string | null {
  if (typeof authorization !== "string" || authorization.length > 2048) return null;
  const compact = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(authorization);
  if (!compact) return null;
  const [, encodedHeader = "", encodedClaims = "", encodedSignature = ""] = compact;
  try {
    const header = decodeObject(encodedHeader);
    if (header?.alg !== "EdDSA" || header.typ !== ASSERTION_TYPE || Object.keys(header).length !== 2) return null;

    const signature = Buffer.from(encodedSignature, "base64url");
    if (
      signature.length !== 64 ||
      signature.toString("base64url") !== encodedSignature ||
      !verify(null, Buffer.from(`${encodedHeader}.${encodedClaims}`), key, signature)
    )
      return null;

    const claims = decodeObject(encodedClaims);
    if (!claims || (requireExport && claims.report_export !== true)) return null;
    const { iss, aud, scope, sub, iat, exp } = claims;
    const now = Math.floor(Date.now() / 1000);
    if (
      iss !== purpose.issuer ||
      aud !== purpose.audience ||
      scope !== purpose.scope ||
      (targetSubject !== undefined && claims.subject !== targetSubject) ||
      typeof sub !== "string" ||
      !/^[!-~]{1,255}$/.test(sub) ||
      typeof iat !== "number" ||
      !Number.isSafeInteger(iat) ||
      iat > now + CLOCK_SKEW_SECONDS ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(exp) ||
      exp <= now ||
      exp <= iat ||
      exp - iat > LIFETIME_SECONDS
    )
      return null;
    return sub;
  } catch {
    return null;
  }
}
