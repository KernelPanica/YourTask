import type { Space } from "@yourtask/contracts";

/** A related ticket may live in a different space. The user must choose that destination explicitly. */
export function creationSpaces(spaces: readonly Space[] = []) {
  return spaces.filter((space) => space.rights.includes("create"));
}
