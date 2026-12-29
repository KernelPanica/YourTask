/** Historical organization rules, enabled only by profile: "aos-legacy". */
export const aosLegacyProfile = {
  directorate: ["directorate", "рэднек сенситив"],
  production: [
    "roadmap",
    "general",
    "general (feature teams)",
    "game design",
    "narrative design",
    "coding",
    "2d-art",
    "3d-art",
    "sound",
    "smm",
    "локации",
    "локация тюрьма",
    "локация галерея",
    "локация пещера",
    "locations",
    "hypotheses",
    "production",
  ],
  projects: {
    core: { space: "Core", spaceSlug: "core" },
    infra: { space: "Инфраструктура", spaceSlug: "infrastructure" },
  },
  statuses: { "to research": "Backlog", testing: "Test" },
  archivePattern: "^(?:archives?|архивы?)(?:$|\\s|[-_])",
};
