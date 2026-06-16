import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  clearMintActivitySession,
  isMintInFlightForChain,
  listInFlightMintActivities,
  sessionEntryToActivity,
  writeMintActivitySession,
} from "./activitySession";
import { runMintCreatePipeline } from "./mintPipeline";
import { formatMintPipelineError } from "./formatMintError";
import { agentDebugLog } from "../agentDebugLog";
import type { MintActivity, MintCreateParams, MintPipelineStep, Toast } from "./activityTypes";

const TOAST_TTL_MS = 7_000;
const ERROR_STRIP_TTL_MS = 12_000;

type ActivityContextValue = {
  activeMint: MintActivity | null;
  isMintInFlight: (chainId?: number) => boolean;
  startMintCreate: (params: MintCreateParams) => Promise<boolean>;
  toasts: Toast[];
  dismissToast: (id: string) => void;
};

const ActivityContext = createContext<ActivityContextValue | null>(null);

export function useActivity(): ActivityContextValue {
  const ctx = useContext(ActivityContext);
  if (!ctx) {
    throw new Error("useActivity must be used within ActivityProvider");
  }
  return ctx;
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [activeMint, setActiveMint] = useState<MintActivity | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pipelineRunningRef = useRef(false);
  const pendingParamsRef = useRef<MintCreateParams | null>(null);

  const pushToast = useCallback((toast: Omit<Toast, "id" | "createdAt">) => {
    const entry: Toast = { ...toast, id: newId("toast"), createdAt: Date.now() };
    setToasts((prev) => [...prev, entry]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== entry.id));
    }, TOAST_TTL_MS);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const updateActivity = useCallback((patch: Partial<MintActivity> & { id: string }) => {
    setActiveMint((prev) => {
      if (!prev || prev.id !== patch.id) return prev;
      const next = { ...prev, ...patch };
      writeMintActivitySession(next);
      return next;
    });
  }, []);

  const finishActivity = useCallback(
    (id: string, step: "done" | "error", error?: string) => {
      agentDebugLog({
        hypothesisId: "H3",
        location: "ActivityProvider.tsx:finishActivity",
        message: "activity strip finished",
        data: { activityId: id, step, error: error ?? null },
      });
      setActiveMint((prev) => {
        if (!prev || prev.id !== id) return prev;
        const next = { ...prev, step, error };
        writeMintActivitySession(next);
        if (step === "error") {
          window.setTimeout(() => {
            setActiveMint((current) => {
              if (!current || current.id !== id) return current;
              clearMintActivitySession(id);
              return null;
            });
          }, ERROR_STRIP_TTL_MS);
          return next;
        }
        window.setTimeout(() => clearMintActivitySession(id), 500);
        return null;
      });
    },
    [],
  );

  const runPipeline = useCallback(
    async (params: MintCreateParams, activityId: string) => {
      const onStep = (step: MintPipelineStep) => {
        updateActivity({ id: activityId, step });
      };

      try {
        const result = await runMintCreatePipeline(params, {
          onStep,
          onSwapComplete: () => {
            pushToast({ kind: "success", message: t("activity.toast.swapDone") });
          },
          onMintComplete: () => {
            pushToast({ kind: "info", message: t("activity.toast.mintDone") });
          },
        });

        if (!result.position) {
          finishActivity(activityId, "error", t("positions.new.importPositionFailed"));
          pushToast({
            kind: "error",
            message: t("activity.toast.importFailed"),
          });
          return false;
        }

        updateActivity({
          id: activityId,
          positionId: result.position.id,
          nftTokenId: result.position.nftTokenId,
          lastMintTxHash: result.lastMintTxHash,
          step: "done",
        });

        if (result.reinvestError) {
          pushToast({
            kind: "error",
            message: `${t("activity.toast.positionCreated")} — ${result.reinvestError}`,
            linkTo: `/positions/${result.position.id}`,
            linkLabel: t("activity.toast.openPosition"),
          });
        } else {
          pushToast({
            kind: "success",
            message: t("activity.toast.positionCreated"),
            linkTo: `/positions/${result.position.id}`,
            linkLabel: t("activity.toast.openPosition"),
          });
        }

        finishActivity(activityId, "done");
        return true;
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        const msg = formatMintPipelineError(raw, t);
        agentDebugLog({
          hypothesisId: "H1,H2,H3",
          location: "ActivityProvider.tsx:runPipeline",
          message: "pipeline caught error",
          data: { activityId, error: raw },
          runId: "post-fix",
        });
        finishActivity(activityId, "error", msg);
        pushToast({ kind: "error", message: msg });
        return false;
      }
    },
    [finishActivity, pushToast, t, updateActivity],
  );

  const startMintCreate = useCallback(
    async (params: MintCreateParams): Promise<boolean> => {
      if (pipelineRunningRef.current || isMintInFlightForChain(params.chainId)) {
        return false;
      }

      pipelineRunningRef.current = true;
      pendingParamsRef.current = params;

      const activityId = newId("mint");
      const activity: MintActivity = {
        id: activityId,
        chainId: params.chainId,
        step: "planning",
        labelA: params.labelA,
        labelB: params.labelB,
        startedAt: Date.now(),
        hasSwap: params.swapPlan !== null,
      };
      setActiveMint(activity);
      writeMintActivitySession(activity);

      try {
        return await runPipeline(params, activityId);
      } finally {
        pipelineRunningRef.current = false;
        pendingParamsRef.current = null;
      }
    },
    [runPipeline],
  );

  useEffect(() => {
    const inFlight = listInFlightMintActivities();
    if (inFlight.length === 0) return;
    const latest = sessionEntryToActivity(inFlight[0]!);
    setActiveMint(latest);
  }, []);

  const isMintInFlight = useCallback(
    (chainId?: number) => {
      if (activeMint && activeMint.step !== "done" && activeMint.step !== "error") {
        if (chainId === undefined || activeMint.chainId === chainId) return true;
      }
      if (chainId !== undefined) return isMintInFlightForChain(chainId);
      return listInFlightMintActivities().length > 0;
    },
    [activeMint],
  );

  const value = useMemo(
    () => ({
      activeMint,
      isMintInFlight,
      startMintCreate,
      toasts,
      dismissToast,
    }),
    [activeMint, dismissToast, isMintInFlight, startMintCreate, toasts],
  );

  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}
