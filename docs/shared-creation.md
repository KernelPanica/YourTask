# Shared ticket creation controls

YourTask consumes `@yourworkspace/ui` 1.3.0 from its checked-in SDK archive. General creation in spaces, board columns, the command palette and parent/child creation uses `CreateRecordForm`; the specialized bug report, shared-work parts and clone flows use the same form container. API mutations, permission checks, absence periods, templates, parent suggestions, board status/outcome rules and idempotent cloning remain product responsibilities.

All single-choice creation controls use the SDK `OptionPicker`. `TicketTypeSelect` is a thin product adapter that supplies configured type icons and names. Multi-choice team selection remains a checkbox picker because several teams may be selected together. Editing and board filtering keep their existing controls.

The application imports SDK styles in `main.tsx`. Creation forms map SDK semantic colors to the active YourTask theme. Type and space controls therefore share their neutral background, border, radius, height, font and chevron alignment in light and dark themes. The board form stacks fields at narrow widths; expanded lists scroll inside the form.

## Пользовательская инструкция

Откройте создание тикета из пространства, колонки доски, командной строки или блока связей. Введите название и выберите нужные значения. Тип виден с настроенной иконкой как в закрытом поле, так и в списке. В фиксированном пространстве повторный выбор пространства не требуется.

С клавиатуры: Tab переводит фокус, Enter или пробел открывает список, стрелки выбирают строку, Enter подтверждает. Home/End переходят к началу/концу списка; можно искать вводом первых букв. Esc закрывает список без изменения выбранного значения. При ошибке создания введённые данные остаются на месте: исправьте причину ошибки и нажмите создание повторно.

## User guide

Start creation from a space, board column, command palette, or ticket relation. Enter the title and select the required values. The configured type icon appears in both the closed field and expanded list. A space-specific form already knows its space.

Use Tab to focus a field, Enter or Space to open its list, arrows to move, and Enter to confirm. Home/End reach the first/last choice; typing searches by label. Escape closes the list without changing the saved selection. If creation fails, the draft stays in place. Resolve the error and submit again.

## Verification

The web unit suite covers domain-specific creation, keyboard selection, error/retry draft preservation, and locking expanded pickers while pending. `e2e/sdk-board.spec.ts` exercises the real isolated API at 360px and 1440px: keyboard creation, identical type/space control styling in both themes, icon-bearing options, Escape/focus, failure followed by retry, responsive bounds, navigation and private board access. It writes closed, expanded and retry screenshots in dark mode.
