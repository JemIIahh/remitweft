import { Link } from "react-router-dom";
import { StillWeave } from "../components/StillWeave";
import { EmptyState, PRIMARY_SM, SECONDARY_SM } from "../components/ui";

export default function NotFound() {
  return (
    <div className="grid grid-cols-1 gap-6 py-10" data-testid="not-found">
      <EmptyState
        title="No page is woven here."
        art={<StillWeave name="empty" className="absolute inset-y-0 right-0 -z-10 hidden w-72 opacity-70 sm:block" />}
        action={
          <>
            <Link to="/app/demo" className={PRIMARY_SM}>
              Open the demo
            </Link>
            <Link to="/" className={SECONDARY_SM}>
              Home
            </Link>
          </>
        }
      >
        The address may be mistyped, or the page may have moved.
      </EmptyState>
    </div>
  );
}
