import { lazy, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { LiveLedger } from "../components/live/LiveLedger";
import { Skeleton } from "../components/ui";
import { useWorkspace } from "../workspace/api";

// In development, `?preview=fake` shows this page on a fake wallet and a fake chain, to look at
// its states (components/live/PreviewLedger.tsx). A build has no such mode: the import below is
// behind `import.meta.env.DEV`, so neither that file nor the test support it uses is bundled.
const PreviewLedger = import.meta.env.DEV ? lazy(() => import("../components/live/PreviewLedger")) : null;

function RealLedger() {
  const workspace = useWorkspace();
  return <LiveLedger workspace={workspace} />;
}

/** Your ledger: the live workspace on QIE mainnet. */
export default function Ledger() {
  const [params] = useSearchParams();
  if (PreviewLedger && params.get("preview") === "fake") {
    return (
      <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}>
        <PreviewLedger query={params.toString()} />
      </Suspense>
    );
  }
  return <RealLedger />;
}
