# Space Workspace and Ticket Creation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each YourTask space Jira-like navigation and make ticket creation a fast, contextual action from its ticket list and boards.

**Architecture:** Keep the global shell and existing routes, adding space-scoped tabs that remain visible on space-owned board routes. Reuse current ticket list, board, tree, pinned links, settings, and create APIs; extend board creation only for selecting an existing template.

**Tech Stack:** React, TypeScript, React Router, TanStack Query, existing YourTask contracts/API, global CSS and RU/EN dictionaries.

**Spec:** `docs/superpowers/specs/2026-11-29-space-workspace-and-ticket-create-design.md`

## Global Constraints

- Keep the resizable global sidebar.
- Do not add a Backlog tab or placeholder Timeline/Docs/Forms tabs.
- Keep permission checks server-side and hide create controls when the space lacks `create`.
- Do not change ticket storage or duplicate ticket entities.
- Preserve RU/EN localization and keyboard accessibility.
- Do not add or run automated tests for this request; verify with typecheck/build and local browser interaction.

## Review Focus

- A board ID from another space must not make the wrong space appear active; verify the space header against its board owner.
- Users without create permission must not see the space or board composer; inspect both entry points.
- A create response that does not match the board filter must show the existing off-board notice and a ticket link.
- Narrow viewport tabs must remain reachable without overlapping or pushing the workspace off-screen.
- Switching tabs must preserve the selected space and the board's filter state.

---

### Task 1: Space-scoped navigation and views

**Files:**
- Create: `apps/web/src/components/SpaceWorkspaceNav.tsx`
- Modify: `apps/web/src/components/AppShell.tsx`
- Modify: `apps/web/src/features/spaces/SpacePage.tsx`
- Modify: `apps/web/src/features/tickets/TreePage.tsx` only if needed to preserve active space navigation
- Modify: `apps/web/src/i18n/ru.ts`, `apps/web/src/i18n/en.ts`
- Modify: `apps/web/src/styles/global.css`

**Interfaces:**
- `SpaceWorkspaceNav({ space, activeTab }: { space: Space; activeTab: SpaceTab })` renders Overview, Boards, Tickets, Tree, Links, Settings.
- `SpaceTab = "overview" | "boards" | "tickets" | "tree" | "links" | "settings"`.
- AppShell derives the active space from `/spaces/:slug`, `/spaces/:slug/tree`, and the owner of `/boards/:id`.
- SpacePage selects the visible panel from the `tab` query parameter; unknown values fall back to overview.

- [ ] Add the tab map and localized labels; there is no Backlog tab.
- [ ] Render the same space header/navigation on a space page and its owned board page.
- [ ] Split current SpacePage content into Overview, Boards (space-owned board links), Tickets (existing TicketsPanel), Tree link/view, Links (PinnedLinks), and Settings (rename/subordination/templates).
- [ ] Ensure the board tab routes to a board list when a space has multiple boards and the board route keeps the active space context.
- [ ] Run `pnpm --filter @yourtask/web typecheck` and manually check each tab at desktop and narrow widths.

### Task 2: Compact creation from the space ticket list

**Files:**
- Modify: `apps/web/src/features/tickets/TicketsPanel.tsx`
- Modify: `apps/web/src/i18n/ru.ts`, `apps/web/src/i18n/en.ts`
- Modify: `apps/web/src/styles/global.css`

- [ ] Keep title and type immediately available; move template selection into a clear optional-details disclosure.
- [ ] Focus title when opening the composer, allow Enter submission, preserve loading/error feedback, and keep success in the space context with an open-ticket link.
- [ ] Verify that viewers without `create` permission do not see the composer.
- [ ] Run `pnpm --filter @yourtask/web typecheck` and manually create a ticket with and without a template in the local app.

### Task 3: Inline creation on a board

**Files:**
- Modify: `apps/web/src/features/boards/BoardPage.tsx`
- Modify: `apps/web/src/api/boards.ts`
- Modify: `packages/contracts/src/boards.ts`
- Modify: `apps/api/src/boards/routes.ts`, `apps/api/src/boards/service.ts`
- Modify: `apps/web/src/i18n/ru.ts`, `apps/web/src/i18n/en.ts`
- Modify: `apps/web/src/styles/global.css`

**Interfaces:**
- Extend `BoardCreateTicketInput` with optional `templateId?: string`.
- Preserve the existing `POST /api/v1/boards/:id/tickets` response `{ ticket: Ticket; onBoard: boolean }`.

- [ ] Replace the detached create form with a compact composer in the first board lane, showing title and type and an expandable template selector.
- [ ] Pass a selected template through the board create request; preserve board-filter-derived team, stream, and assignee behavior.
- [ ] Submit with Enter, close/collapse after success, rely on board query invalidation, and retain the existing off-board notice/link.
- [ ] Keep the composer hidden unless the viewer has create rights for the board's space.
- [ ] Run `pnpm --filter @yourtask/contracts typecheck`, `pnpm --filter @yourtask/api typecheck`, and `pnpm --filter @yourtask/web typecheck`; manually check create, filter mismatch, and API error states.

### Task 4: Local visual pass

**Files:** no additional files unless the visual pass finds a scoped layout issue.

- [ ] Open a space and a space-owned board in the local app.
- [ ] Check header/tab alignment, selected-tab state, horizontal tab scrolling, and that the sidebar still resizes.
- [ ] Check creation at desktop and narrow widths; correct only overlapping, clipped, or inaccessible controls within this feature.
- [ ] Run `git diff --check` and report any verification that could not be completed.
