import { Component, ErrorInfo, ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches render-time exceptions anywhere below it.
 *
 * Without a boundary, React 18 unmounts the entire root on a render throw, so
 * a single bad value blanks the page with no way back except a manual reload.
 * That was reachable in practice: a 400 response put validation-error objects
 * where a string was expected and took the whole app down.
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ignis] Render error:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="error-boundary" role="alert">
        <h1 className="error-boundary-title">Mission control crashed.</h1>
        <p className="error-boundary-detail">{error.message}</p>
        <button className="error-boundary-retry" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    );
  }
}
