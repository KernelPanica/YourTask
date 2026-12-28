import { usePackageSelection } from "../consolidation/package-selection";
import { PackageSelectionBar } from "../consolidation/PackageSelectionBar";
import { boardSelectionQuery } from "../boards/selection-query";
import { creationSpaces } from "./creation-spaces";
import { StudioIcon } from "../../components/StudioIcon";
import { TicketTypeSelect } from "./TicketTypeSelect";
import { MechanicHint, useOnboardingCopy } from "../onboarding/MechanicHint";
import { DotsSixVertical, LockSimple, Plus, Target } from "@phosphor-icons/react";
import { useMemo, useState, type CSSProperties, type DragEvent, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { checkTql, type TicketTree, type TreeNode } from "@yourtask/contracts";
import {
  useVocabulary,
  useMoveTickets,
  useSpace,
  useSpaces,
  useTicketTypes,
  useTree,
  useWrapTickets,
} from "../../api/hooks";
import { Badge, Button, Input } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { Notice, PageHeader, useErrorText } from "../directory/shared";
import { TypeMark } from "../setup/shared";
import { BulkActions, useBulkSelection } from "./BulkActions";
import { QuickLinkCreate } from "./TicketRelations";
import "./tree.css";

type Drop = { key: string; parentKey: string | null; where: "before" | "inside" } | null;

/**
 * «Дерево» (R-2.8; YT-09): раскрытие и сворачивание, перетаскивание для порядка и смены родителя,
 * множественный выбор. Общий тикет показан под каждым родителем, со второго раза — с пометкой «тот же тикет».
 * Недоступный узел — строка «Связанный тикет недоступен» (R-2.17).
 */
export function TreePage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const root = params.get("root") ?? undefined;
  const q = params.get("q") ?? "";
  const queryScope = params.get("queryScope") === "filter" ? ("filter" as const) : undefined;
  const { t } = useI18n();
  const text = useOnboardingCopy();
  const space = useSpace(slug);
  const vocabulary = useVocabulary();
  const packageQuery = (() => {
    try {
      const checked = q ? checkTql(q) : null;
      if (
        queryScope === "filter" ||
        (checked?.ok && checked.query.where?.kind === "pred" && checked.query.where.name === "boardSelection")
      )
        return q;
      return boardSelectionQuery(
        root ? `branch(${JSON.stringify(root)})` : `space = ${JSON.stringify(space.data?.id ?? "")}`,
        q,
        vocabulary.data?.customFields.map((field) => field.key) ?? [],
      );
    } catch {
      return undefined;
    }
  })();
  const tree = useTree(root ? { rootKey: root, q } : { spaceId: space.data?.id ?? "", q, queryScope });
  return (
    <section className="page studio-tree-page">
      <PageHeader
        back={root ? `/tickets/${root}` : `/spaces/${slug}?tab=tickets${q ? `&q=${encodeURIComponent(q)}` : ""}`}
        description={t("tree.lead")}
        title={root ? t("tree.branchOf", { key: root }) : t("tree.title", { space: space.data?.name ?? "" })}
      />
      {tree.isPending ? <Loading /> : null}
      {tree.isError ? <ErrorState error={tree.error} /> : null}
      {tree.data ? (
        <>
          <MechanicHint compact id="tree" />
          <TreeView tree={tree.data} query={packageQuery} />
          {!tree.data.roots.length ? (
            <div className="form-stack">
              <p className="ui-field__hint">{text.treeEmpty}</p>
              <Link
                className="link-action"
                data-testid="onboarding-tree-start"
                to={root ? `/tickets/${root}` : `/spaces/${slug}?tab=tickets`}
              >
                {root ? text.treeTicket : text.treeStart}
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function TreeView({ tree, query }: { tree: TicketTree; query?: string | undefined }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const allowed = creationSpaces(useSpaces().data?.items);
  const move = useMoveTickets();
  const wrap = useWrapTickets();
  const types = useTicketTypes();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Map<string, string | null>>(new Map());
  const [drag, setDrag] = useState<{ key: string; parentKey: string | null } | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [wrapTitle, setWrapTitle] = useState("");
  const [wrapType, setWrapType] = useState("");
  const [target, setTarget] = useState("");

  /** Первое появление каждого общего тикета при обходе — остальные помечаются «тот же тикет». */
  const firstSeen = useMemo(() => {
    const seen = new Map<string, string>();
    const walk = (id: string, path: string) => {
      if (!seen.has(id)) seen.set(id, path);
      for (const child of tree.children[id] ?? []) walk(child, `${path}/${child}`);
    };
    for (const rootId of tree.roots) walk(rootId, rootId);
    return seen;
  }, [tree]);

  const packageSelection = usePackageSelection(query ?? tree.roots.join(","), query);
  const selectedKeys = packageSelection.keys;
  const occurrenceKnown = selectedKeys.every((key) => selected.has(key));
  const selection = useBulkSelection(selectedKeys);
  const parents = new Set([...selected].filter(([key]) => selectedKeys.includes(key)).map(([, parent]) => parent));
  const commonParent = parents.size === 1 ? ([...parents][0] ?? null) : null;
  const error = move.error ?? wrap.error;

  const onDrop = (event: DragEvent, node: TreeNode, parentKey: string | null) => {
    event.preventDefault();
    const where = drop?.where ?? "inside";
    setDrop(null);
    if (!drag || !node.key || drag.key === node.key) return;
    move.mutate(
      where === "inside"
        ? { keys: [drag.key], fromParentKey: drag.parentKey, toParentKey: node.key }
        : { keys: [drag.key], fromParentKey: drag.parentKey, toParentKey: parentKey, beforeKey: node.key },
    );
    setDrag(null);
  };

  const render = (
    id: string,
    parentKey: string | null,
    path: string,
    depth: number,
    parentId: string | null = null,
  ) => {
    const node = tree.nodes[id];
    if (!node) return null;
    // Номер на этом пути: под каким родителем строка стоит — тот номер и показываем (R-2.9).
    const number =
      node.numbers?.find((entry) => entry.parentId === parentId)?.number ??
      (parentId ? undefined : node.numbers?.[0]?.number);
    const kids = tree.children[id] ?? [];
    const open = !collapsed.has(path);
    const repeat = firstSeen.get(id) !== path;
    const type = types.data?.items.find((item) => item.id === node.typeId);
    const isDrop = drop && node.key && drop.key === node.key && drop.parentKey === parentKey;
    return (
      <li key={path}>
        <div
          className={`tree-row ${isDrop ? `tree-row--drop-${drop.where}` : ""} ${node.available ? "" : "tree-row--hidden"}`}
          draggable={Boolean(node.key) && !node.titleOnly}
          onDragOver={(event) => {
            if (!drag || !node.key || node.titleOnly) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            const where = event.clientY - box.top < box.height / 3 ? "before" : "inside";
            if (!isDrop || drop?.where !== where) setDrop({ key: node.key, parentKey, where });
          }}
          onDragLeave={() => setDrop(null)}
          onDragStart={(event) => {
            if (!node.key) return;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", node.key);
            setDrag({ key: node.key, parentKey });
          }}
          onDragEnd={() => {
            setDrag(null);
            setDrop(null);
          }}
          onDrop={(event) => onDrop(event, node, parentKey)}
          style={{ "--tree-depth": depth } as CSSProperties}
        >
          {kids.length ? (
            <button
              aria-expanded={open}
              aria-label={
                open ? t("tree.collapse", { key: node.key ?? "" }) : t("tree.expand", { key: node.key ?? "" })
              }
              className="ui-icon-button"
              onClick={() => {
                const next = new Set(collapsed);
                if (open) next.add(path);
                else next.delete(path);
                setCollapsed(next);
              }}
              type="button"
            >
              {open ? <StudioIcon name="CaretDown" size={16} /> : <StudioIcon name="CaretRight" size={16} />}
            </button>
          ) : (
            <span className="tree-row__spacer" />
          )}
          {node.available && node.key ? (
            <>
              {!node.titleOnly ? (
                <input
                  aria-label={t("tree.select", { key: node.key })}
                  checked={packageSelection.selected(node.key)}
                  onChange={(event) => {
                    const next = new Map(selected);
                    if (event.target.checked) next.set(node.key as string, parentKey);
                    else next.delete(node.key as string);
                    setSelected(next);
                    packageSelection.toggle(node.key as string);
                  }}
                  type="checkbox"
                />
              ) : (
                <span className="tree-row__spacer" />
              )}
              <DotsSixVertical aria-hidden="true" className="tree-row__grip" size={14} />
              {number ? (
                <span className="flow-number" title={t("flow.hint")}>
                  {number}
                </span>
              ) : null}
              {type ? <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} /> : null}
              <Link to={`/tickets/${node.key}`}>{node.key}</Link>
              <span className="tree-row__title">{node.title}</span>
              {node.titleOnly ? (
                <Badge>
                  <LockSimple aria-hidden="true" size={12} /> {t("relations.titleOnly")}
                </Badge>
              ) : (
                <span className="ui-field__hint">{node.statusName}</span>
              )}
              {node.progress ? <span className="ui-field__hint">{node.progress.percent}%</span> : null}
              {node.coverage ? (
                <span className="ui-field__hint" title={t("tickets.coverage")}>
                  <Target aria-hidden="true" size={12} /> {node.coverage}
                </span>
              ) : null}
              {repeat ? <Badge variant="info">{t("tree.sameTicket")}</Badge> : null}
              {!node.titleOnly && allowed.length > 0 ? (
                <Button
                  aria-expanded={adding === path}
                  aria-label={t("tree.addChild", { key: node.key })}
                  className="tree-row__add"
                  onClick={() => setAdding(adding === path ? null : path)}
                  variant="ghost"
                >
                  <Plus aria-hidden="true" size={14} />
                </Button>
              ) : null}
            </>
          ) : (
            <span className="tree-row__title">
              <LockSimple aria-hidden="true" size={14} /> {t("relations.unavailable")}
            </span>
          )}
        </div>
        {allowed.length > 0 && adding === path && node.key && node.typeId && node.spaceId ? (
          <QuickLinkCreate
            allowed={allowed}
            onClose={() => setAdding(null)}
            onDone={() => setAdding(null)}
            relation="child"
            ticket={{ key: node.key, spaceId: node.spaceId, typeId: node.typeId }}
          />
        ) : null}
        {open && kids.length && !repeat ? (
          <ul className="tree-list">
            {kids.map((child) => render(child, node.key ?? null, `${path}/${child}`, depth + 1, id))}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className="form-stack tree-view">
      <p className="ui-field__hint">{t("tree.dragHint")}</p>
      <Notice
        error={error ? errorText(error) : null}
        onDismiss={() => {
          move.reset();
          wrap.reset();
        }}
      />
      <PackageSelectionBar
        selection={packageSelection}
        pageKeys={Object.values(tree.nodes)
          .filter((node) => node.available && !node.titleOnly && node.key)
          .map((node) => node.key!)}
        queryAvailable={query !== undefined}
      />
      <BulkActions
        keys={selectedKeys}
        query={query}
        selectionOverride={packageSelection.selection}
        parent
        onClear={() => {
          setSelected(new Map());
          packageSelection.clear();
        }}
      />
      {selectedKeys.length && occurrenceKnown ? (
        <div className="tree-toolbar" role="region" aria-label={t("tree.selection")}>
          <form
            className="inline-form"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (!wrapTitle.trim() || parents.size > 1 || !selection.can("move") || !selection.can("create")) return;
              wrap.mutate(
                {
                  keys: selectedKeys,
                  fromParentKey: commonParent,
                  title: wrapTitle.trim(),
                  typeId: wrapType || (types.data?.items.find((type) => type.key === "epic")?.id ?? ""),
                },
                {
                  onSuccess: () => {
                    setWrapTitle("");
                    setSelected(new Map());
                    packageSelection.clear();
                  },
                },
              );
            }}
          >
            <Input
              label={t("tree.wrap")}
              maxLength={500}
              onChange={(e) => setWrapTitle(e.target.value)}
              placeholder={t("relations.quickTitle")}
              value={wrapTitle}
            />
            <TicketTypeSelect
              label={t("tickets.type")}
              types={types.data?.items ?? []}
              value={wrapType || (types.data?.items.find((type) => type.key === "epic")?.id ?? "")}
              onChange={setWrapType}
            />
            <Button
              disabled={parents.size > 1 || !selection.can("move") || !selection.can("create")}
              loading={wrap.isPending}
              type="submit"
              variant="secondary"
            >
              {t("tree.wrapButton")}
            </Button>
          </form>
          <form
            className="inline-form"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (parents.size > 1 || !selection.can("move")) return;
              move.mutate(
                {
                  keys: selectedKeys,
                  fromParentKey: commonParent,
                  toParentKey: target.trim() ? target.trim().toUpperCase() : null,
                },
                {
                  onSuccess: () => {
                    setTarget("");
                    setSelected(new Map());
                    packageSelection.clear();
                  },
                },
              );
            }}
          >
            <Input
              hint={t("tree.moveHint")}
              label={t("tree.moveTo")}
              maxLength={40}
              onChange={(e) => setTarget(e.target.value)}
              value={target}
            />
            <Button
              disabled={parents.size > 1 || !selection.can("move")}
              loading={move.isPending}
              type="submit"
              variant="secondary"
            >
              {t("tree.moveButton")}
            </Button>
          </form>
        </div>
      ) : null}
      {tree.roots.length ? (
        <ul aria-label={t("tree.label")} className="tree-list tree-list--root">
          {tree.roots.map((id) => render(id, null, id, 0))}
        </ul>
      ) : (
        <p className="ui-field__hint">{t("tree.empty")}</p>
      )}
    </div>
  );
}
