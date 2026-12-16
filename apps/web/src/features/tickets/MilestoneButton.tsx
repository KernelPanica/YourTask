import { PushPin, PushPinSlash } from "@phosphor-icons/react";
import { useMilestoneAction, useMilestones } from "../../api/milestones";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useMilestoneError } from "../spaces/MilestonesPanel";

export function MilestoneButton({ spaceId, ticketKey, done }: { spaceId: string; ticketKey: string; done: boolean }) {
  const { t } = useI18n();
  const milestones = useMilestones(spaceId, ticketKey);
  const action = useMilestoneAction(spaceId);
  const errorText = useMilestoneError();
  const pinned = milestones.data?.items.some((item) => item.ticketKey === ticketKey) ?? false;
  if (!done && !pinned) return null;
  return (
    <div className="milestone-action">
      <Button
        disabled={!milestones.data?.canManage || milestones.isFetching}
        loading={action.isPending}
        onClick={() => action.mutate({ ticketKey, remove: pinned })}
        title={!milestones.data?.canManage ? t("milestones.permission") : undefined}
        variant="secondary"
      >
        {pinned ? <PushPinSlash aria-hidden="true" size={16} /> : <PushPin aria-hidden="true" size={16} />}
        {t(pinned ? "milestones.unpin" : "milestones.pin")}
      </Button>
      {milestones.data && !milestones.data.canManage ? (
        <span className="ui-field__hint">{t("milestones.permission")}</span>
      ) : null}
      {milestones.isError ? (
        <span className="ui-field__error" role="alert">
          {errorText(milestones.error)}
        </span>
      ) : null}
      {action.isError ? (
        <span className="ui-field__error" role="alert">
          {errorText(action.error)}
        </span>
      ) : null}
      {action.isSuccess ? (
        <span role="status">{t(action.variables.remove ? "milestones.removed" : "milestones.pinned")}</span>
      ) : null}
    </div>
  );
}
