# Space workspace and ticket creation

## Intent

Make a space feel like a cohesive project workspace, using Jira's clear project header and navigation. Make ticket creation fast from both the space and its board, borrowing the inline board composer pattern visible in Jira/Kaiten.

## Goals

- Keep the global YourTask navigation and add space-scoped navigation for the active space.
- Use tabs for **Overview**, **Board**, **Tickets**, **Tree**, **Links**, and **Settings**. There is deliberately no separate Backlog tab.
- Keep current space capabilities reachable: board(s), ticket list, tree, pinned links, settings, and templates.
- Let users start a ticket inline with title and type, reveal optional fields when needed, submit with the keyboard, and see the new ticket in context.
- Preserve server-side permissions and existing ticket creation APIs.

## Non-goals

- Rebuild Jira's full project feature set (timeline, sprints, forms, reports, or issue navigator).
- Change ticket data model, permissions, or board semantics.
- Add a separate backlog concept or duplicate tickets between views.

## Approaches

1. **Selected: Jira-style space navigation over existing YourTask views.** Add a project header and tabs in the active space context. Reuse the current board, ticket list, tree, pinned links, and settings. The Board tab opens a space-owned board; Tickets is the flat ticket list, not a backlog.
2. Keep the current space page and only restyle its creation form. This is smaller but leaves boards, tree, and links feeling detached from the space.
3. Rebuild the application shell to match Jira wholesale. This adds unrelated global-navigation churn and implies features YourTask does not have.

## Ticket creation

- On a board, the Create action inserts a compact composer into the current board context rather than a detached dialog.
- Start with a focused title field and visible type control; keep template and other supported fields available as optional details.
- Enter submits; successful creation immediately updates the board/list and gives a link to open the ticket. Errors stay beside the composer.
- Space-level creation uses the same compact pattern and asks for a type when one cannot be inferred from a board.

## Constraints and implementation calls

- Use existing routes and APIs where possible; retain the resizable global sidebar.
- Tabs must only advertise views that exist. Do not add placeholder Timeline/Docs/Forms tabs; Links points to the existing pinned-link capability.
- Keep narrow screens usable by allowing the tab row to scroll horizontally.
- This is a UI change; no persistence schema or authorization change is planned.

## Acceptance checks

- Space navigation remains visible when moving between the space overview and its board, and the active tab is clear.
- There is no Backlog tab; the existing ticket list is labelled Tickets.
- A user with create permission can create a ticket from the space or a space board without first opening a full ticket form.
- A user without create permission sees no creation control.
- Keyboard submission, loading, and API errors are clear; after success the ticket is visible/openable.
