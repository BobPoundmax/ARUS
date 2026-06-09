import { useTranslation } from "react-i18next";
import type { MintActivity } from "./activityTypes";
import { mintStepCount, mintStepIndex } from "./activityTypes";

type ActivityStripProps = {
  activity: MintActivity | null;
};

function stepLabelKey(step: MintActivity["step"]): string {
  switch (step) {
    case "planning":
      return "activity.step.planning";
    case "swapping":
      return "activity.step.swapping";
    case "minting":
      return "activity.step.minting";
    case "importing":
      return "activity.step.importing";
    case "saving":
      return "activity.step.saving";
    case "error":
      return "activity.step.error";
    default:
      return "activity.step.done";
  }
}

export function ActivityStrip({ activity }: ActivityStripProps) {
  const { t } = useTranslation();

  if (!activity || activity.step === "done") return null;

  const total = mintStepCount(activity.hasSwap);
  const current = Math.min(mintStepIndex(activity.step, activity.hasSwap), total);
  const stepText = t(stepLabelKey(activity.step));

  return (
    <div className="arus-activity-strip" role="status">
      <span className="arus-activity-strip-title">{t("activity.strip.creating")}</span>
      <span className="arus-activity-strip-sep">·</span>
      <span className="arus-activity-strip-step">{stepText}</span>
      <span className="arus-activity-strip-progress">
        {current}/{total}
      </span>
      {activity.step === "error" && activity.error ? (
        <span className="arus-activity-strip-error">{activity.error}</span>
      ) : null}
    </div>
  );
}
