import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { CARD, Icon, Micro, PRIMARY, SECONDARY } from "../ui";

interface Props {
  children: ReactNode;
  /** Forgets the ledger and whatever this browser saved for it. Called only when the person asks. */
  onReset(): void;
}

interface State {
  failed: boolean;
  sure: boolean;
  /** remounts the page after a reset, so that it starts from nothing */
  round: number;
}

/**
 * Around the ledger page. If something this browser saved for the ledger is in a shape the page
 * cannot draw, the page would otherwise go blank with no way out. Here it says so in a sentence
 * and offers the one thing that helps: reset this ledger. Nothing is removed until that is pressed.
 */
export class LedgerBoundary extends Component<Props, State> {
  override state: State = { failed: false, sure: false, round: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true, sure: false };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // for whoever opens the console: the page itself only says what the person can do
    console.error("The ledger page could not be drawn.", error, info.componentStack);
  }

  private reset = () => {
    try {
      this.props.onReset();
    } catch {
      /* the reset itself failed: the page is tried again anyway, and says so again if it still cannot be drawn */
    }
    this.setState((s) => ({ failed: false, sure: false, round: s.round + 1 }));
  };

  override render() {
    const { failed, sure, round } = this.state;
    if (!failed) return <Fragment key={round}>{this.props.children}</Fragment>;
    return (
      <section role="alert" aria-labelledby="ledger-crashed-title" data-testid="ledger-crashed" className={`${CARD} mx-auto grid w-full max-w-2xl grid-cols-1 gap-5 p-6 sm:p-8`}>
        <Micro marker>Your ledger</Micro>
        <div className="grid grid-cols-1 gap-3">
          <h1 id="ledger-crashed-title" className="flex items-start gap-3 text-[1.6rem] leading-[1.1] font-semibold tracking-[-0.03em] text-bone">
            <Icon name="alert" size={22} className="mt-1 text-hint" />
            This ledger could not be shown.
          </h1>
          <p className="text-[15px] leading-relaxed text-muted">
            Something this browser saved for it is not in a shape this page can read. Nothing was sent, and nothing on chain is affected: what was anchored stays anchored, and what was paid stays paid.
          </p>
        </div>
        {sure ? (
          <div className="grid grid-cols-1 gap-3 border-t border-line pt-5">
            <p className="text-[14.5px] leading-relaxed text-bone">Forget this ledger and its saved draft in this browser? Invoices can be imported again, and transfers read again by their hash.</p>
            <div className="flex flex-wrap gap-2.5">
              <button type="button" className={PRIMARY} onClick={this.reset} data-testid="crashed-reset-confirm">
                Forget it
              </button>
              <button type="button" className={SECONDARY} onClick={() => this.setState({ sure: false })}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2.5 border-t border-line pt-5">
            <button type="button" className={PRIMARY} onClick={() => this.setState({ sure: true })} data-testid="crashed-reset">
              Reset this ledger
            </button>
            <button type="button" className={SECONDARY} onClick={() => window.location.reload()}>
              Reload the page
            </button>
          </div>
        )}
      </section>
    );
  }
}
