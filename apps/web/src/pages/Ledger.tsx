import { lazy, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { LedgerBoundary } from "../components/live/LedgerBoundary";
import { LiveLedger } from "../components/live/LiveLedger";
import { Skeleton } from "../components/ui";
import { useWorkspace } from "../workspace/api";
import { DRAFT_KEY } from "../workspace/ledger";
import { workspaceController } from "../workspace/useWorkspace";

// In development, `?preview=fake` shows this page on a fake wallet and a fake chain, to look at
// its states (components/live/PreviewLedger.tsx). A build has no such mode: the import below is
// behind `import.meta.env.DEV`, so neither that file nor the test support it uses is bundled.
const PreviewLedger = import.meta.env.DEV ? lazy(() => import("../components/live/PreviewLedger")) : null;

function RealLedger() {
  const workspace = useWorkspace();
  return <LiveLedger workspace={workspace} />;
}

/** Forgets the ledger and its saved draft, by every way there is: the page that would do it could not be drawn. */
function forgetLedger() {
  try {
    workspaceController().getSnapshot().actions.reset();
  } catch {
    /* the workspace itself is what failed: the saved draft is removed below */
  }
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* storage is blocked: there is nothing saved to remove */
  }
}

/** Your ledger: the live workspace on QIE mainnet. */
export default function Ledger() {
  const [params] = useSearchParams();
  if (PreviewLedger && params.get("preview") === "fake") {
    return (
      <Suspense fallback={<Skeleton className="h-64 rounded-3xl" />}>
        <PreviewLedger query={params.toString()} />
      </Suspense>
    );
  }
  return (
    <LedgerBoundary onReset={forgetLedger}>
      <RealLedger />
    </LedgerBoundary>
  );
}
